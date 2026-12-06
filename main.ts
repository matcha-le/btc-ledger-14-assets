// BTC Ledger bot: efficiency-filtered trend following with drawdown guard.
//
// Reads one 15-minute candle per line (ETH, SOL, RAY quoted in BTC, pBTC integer
// strings) and answers exactly one JSON decision per line. It mirrors the
// replay ledger (cash, positions, pending fills) in BigInt so order sizing is
// computed against the same total holdings the engine sees, and it only trades
// when a move is both directional and efficient: EMA8 above EMA64, 32-bar
// momentum at least +0.3%, and a Kaufman efficiency ratio of at least 0.25.
// Positions start at 30% of holdings, scale to 50% after a +0.6% confirmation,
// and exit on a 3% trailing stop, a 3.5% hard stop, or an EMA8/24 trend break.
// An equity drawdown guard flattens everything past a 4% peak-to-trough fall.
// If no trade has filled by step 240 a small 20% probe trade guarantees the
// one-filled-trade eligibility bar. No randomness, no network, no clock reads:
// two runs on the same candles answer identically.

const STEP_MS = 900_000;
const SCALE = 1_000_000_000_000n;
const START_CASH = SCALE;

// Strategy parameters (15-minute bars).
const EMA_FAST = 8;
const EMA_MID = 24;
const EMA_SLOW = 64;
const MOM_BARS = 32;
const MOM_MIN = 0.003;
const ER_MIN = 0.25;
const FIRST_PCT = 30;
const TARGET_WEIGHT = 0.5;
const ADD_STEP = 0.006;
const MAX_ASSETS = 2;
const MAX_EXPOSURE = 1.0;
const TRAIL = 0.03;
const HARD_STOP = 0.035;
const MIN_HOLD = 8;
const COOLDOWN_WIN = 4;
const COOLDOWN_LOSE = 12;
const GUARD_DD = 0.04;
const GUARD_PAUSE = 24;
const LAST_ENTRY_STEP = 272;
const PROBE_STEP = 240;
const PROBE_HOLD = 8;
const LAST_RESORT_STEP = 284;

const HOLD = '{"action":"hold"}';

interface PendingOrder {
  side: 'buy' | 'sell';
  t: number;
  spend: bigint; // buys: pBTC committed
  qty: bigint; // sells: 1e-12 units to sell
  probe: boolean;
}

interface AssetState {
  closes: number[];
  emaFast: number;
  emaMid: number;
  emaSlow: number;
  seen: boolean;
  qty: bigint;
  latestClose: bigint;
  pending: PendingOrder | null;
  entryPx: number;
  lastAddPx: number;
  peakClose: number;
  entryStep: number;
  cost: bigint;
  probe: boolean;
  cooldownUntil: number;
}

const assets = new Map<string, AssetState>();
let cash: bigint = START_CASH;
let firstT = -1;
let equityPeak: bigint = START_CASH;
let guardUntil = -1;
let filledBuys = 0;

function stateFor(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = {
      closes: [], emaFast: 0, emaMid: 0, emaSlow: 0, seen: false,
      qty: 0n, latestClose: 0n, pending: null,
      entryPx: 0, lastAddPx: 0, peakClose: 0, entryStep: 0,
      cost: 0n, probe: false, cooldownUntil: -1,
    };
    assets.set(asset, s);
  }
  return s;
}

function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / SCALE;
}

function totalHoldings(): bigint {
  let e = cash;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.seen) e += valueOf(s.qty, s.latestClose);
  }
  return e;
}

function weightOf(s: AssetState, equity: bigint): number {
  if (s.qty <= 0n || equity <= 0n) return 0;
  return Number(valueOf(s.qty, s.latestClose)) / Number(equity);
}

function pendingBuySpend(): bigint {
  let sum = 0n;
  for (const s of assets.values()) {
    if (s.pending !== null && s.pending.side === 'buy') sum += s.pending.spend;
  }
  return sum;
}

function momentum(s: AssetState): number | null {
  const h = s.closes;
  if (h.length <= MOM_BARS) return null;
  return h[h.length - 1] / h[h.length - 1 - MOM_BARS] - 1;
}

function efficiency(s: AssetState): number | null {
  const h = s.closes;
  if (h.length <= MOM_BARS) return null;
  const n = h.length;
  const net = Math.abs(h[n - 1] - h[n - 1 - MOM_BARS]);
  let path = 0;
  for (let i = n - MOM_BARS; i < n; i++) path += Math.abs(h[i] - h[i - 1]);
  return path > 0 ? net / path : 0;
}

function trendOk(s: AssetState): boolean {
  const m = momentum(s);
  const e = efficiency(s);
  if (m === null || e === null) return false;
  return s.emaFast > s.emaSlow && m >= MOM_MIN && e >= ER_MIN;
}

function settlePending(s: AssetState, t: number, open: bigint, closePx: number, step: number): void {
  const od = s.pending;
  if (od === null) return;
  s.pending = null;
  if (t !== od.t + STEP_MS) return; // no candle at the next step: rejected
  if (od.side === 'buy') {
    const qty = ((od.spend * 9970n) / 10000n) * SCALE / open;
    if (qty <= 0n) return;
    filledBuys++;
    if (s.qty === 0n) {
      s.entryPx = Number(open);
      s.peakClose = closePx;
      s.entryStep = step;
      s.cost = od.spend;
      s.probe = od.probe;
    } else {
      s.cost += od.spend;
    }
    s.lastAddPx = Number(open);
    cash -= od.spend;
    s.qty += qty;
  } else {
    const q = od.qty < s.qty ? od.qty : s.qty;
    if (q <= 0n) return;
    const proceeds = (valueOf(q, open) * 9970n) / 10000n;
    cash += proceeds;
    s.qty -= q;
    if (s.qty === 0n) {
      const win = proceeds * 100n > s.cost * 99n;
      s.cooldownUntil = step + (win ? COOLDOWN_WIN : COOLDOWN_LOSE);
      s.cost = 0n;
      s.probe = false;
    }
  }
}

function buyDecision(s: AssetState, t: number, pct: number, equity: bigint, probe: boolean): string {
  const spend = (equity * BigInt(pct)) / 100n;
  if (spend <= 0n || spend > cash - pendingBuySpend()) return HOLD;
  s.pending = { side: 'buy', t, spend, qty: 0n, probe };
  return `{"action":"buy","pct":${pct}}`;
}

function sellAllDecision(s: AssetState, t: number): string {
  if (s.qty <= 0n) return HOLD;
  s.pending = { side: 'sell', t, spend: 0n, qty: s.qty, probe: false };
  return '{"action":"sell","pct":100}';
}

function decide(line: string): string {
  let msg: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    msg = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (msg === null || typeof msg !== 'object') return HOLD;
  const { asset, t, open, close } = msg;
  if (typeof asset !== 'string' || !Number.isSafeInteger(t)) return HOLD;
  if (typeof open !== 'string' || typeof close !== 'string') return HOLD;
  if (!/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)) return HOLD;
  const openPx = BigInt(open);
  const closePxBig = BigInt(close);
  if (openPx <= 0n || closePxBig <= 0n) return HOLD;
  const closePx = Number(closePxBig);
  const tt = t as number;
  if (firstT < 0) firstT = tt;
  const step = Math.round((tt - firstT) / STEP_MS);

  const s = stateFor(asset);
  settlePending(s, tt, openPx, closePx, step);

  s.latestClose = closePxBig;
  s.closes.push(closePx);
  if (s.closes.length > 400) s.closes.splice(0, s.closes.length - 400);
  if (!s.seen) {
    s.emaFast = closePx; s.emaMid = closePx; s.emaSlow = closePx; s.seen = true;
  } else {
    s.emaFast += (2 / (EMA_FAST + 1)) * (closePx - s.emaFast);
    s.emaMid += (2 / (EMA_MID + 1)) * (closePx - s.emaMid);
    s.emaSlow += (2 / (EMA_SLOW + 1)) * (closePx - s.emaSlow);
  }

  const equity = totalHoldings();
  if (equity > equityPeak) equityPeak = equity;
  let guardActive = step <= guardUntil;
  if (!guardActive && equityPeak > 0n && equity * 10000n < equityPeak * BigInt(Math.round((1 - GUARD_DD) * 10000))) {
    guardUntil = step + GUARD_PAUSE;
    guardActive = true;
  }

  if (s.qty > 0n) {
    if (closePx > s.peakClose) s.peakClose = closePx;
    const heldBars = step - s.entryStep;
    if (s.probe && trendOk(s)) s.probe = false;
    let exitNow = false;
    if (closePx < s.peakClose * (1 - TRAIL)) exitNow = true;
    if (closePx < s.entryPx * (1 - HARD_STOP)) exitNow = true;
    if (heldBars >= MIN_HOLD && s.emaFast < s.emaMid) exitNow = true;
    if (s.probe && heldBars >= PROBE_HOLD) exitNow = true;
    if (guardActive) exitNow = true;
    if (exitNow) return sellAllDecision(s, tt);
    // Scale in toward the target weight after a confirming rise.
    if (!s.probe && !guardActive && step < LAST_ENTRY_STEP) {
      const w = weightOf(s, equity);
      if (w < TARGET_WEIGHT - 0.04 && closePx > s.lastAddPx * (1 + ADD_STEP) && s.emaFast > s.emaMid) {
        let totalW = 0;
        for (const o of assets.values()) totalW += weightOf(o, equity);
        const need = Math.min(TARGET_WEIGHT - w, MAX_EXPOSURE - totalW);
        const pct = Math.round(need * 100);
        if (pct >= 20 && pct <= 100) return buyDecision(s, tt, pct, equity, false);
      }
    }
    return HOLD;
  }

  // Flat. Eligibility probe: guarantee at least one filled trade.
  if (filledBuys === 0 && step >= PROBE_STEP) {
    let best: string | null = null;
    let bestMom = -Infinity;
    let allKnown = true;
    for (const [name, o] of assets) {
      const m = momentum(o);
      if (m === null) { allKnown = false; break; }
      if (m > bestMom) { bestMom = m; best = name; }
    }
    if (allKnown && asset === best) {
      return buyDecision(s, tt, 20, equity, true);
    }
    // Last resort: buy on whichever asset's line this is, even if some other
    // asset never printed enough candles to rank.
    if (step >= LAST_RESORT_STEP) {
      return buyDecision(s, tt, 20, equity, true);
    }
    return HOLD;
  }

  if (guardActive || step <= s.cooldownUntil || step >= LAST_ENTRY_STEP) return HOLD;
  if (s.closes.length < EMA_SLOW + 2) return HOLD;
  if (!trendOk(s)) return HOLD;

  let heldCount = 0;
  let totalW = 0;
  const ranked: { name: string; m: number }[] = [];
  for (const [name, o] of assets) {
    if (o.qty > 0n) heldCount++;
    totalW += weightOf(o, equity);
    ranked.push({ name, m: momentum(o) ?? -9 });
  }
  if (heldCount >= MAX_ASSETS) return HOLD;
  // Rank by momentum, ties broken by the universe order ETH, SOL, RAY so the
  // choice never depends on map insertion order.
  const universeOrder = (name: string): number => (name === 'ETH' ? 0 : name === 'SOL' ? 1 : name === 'RAY' ? 2 : 3);
  ranked.sort((a, b) => (b.m - a.m) || (universeOrder(a.name) - universeOrder(b.name)));
  let rank = -1;
  for (let i = 0; i < ranked.length; i++) if (ranked[i].name === asset) rank = i;
  if (rank < 0 || rank >= MAX_ASSETS) return HOLD;
  if (totalW + FIRST_PCT / 100 > MAX_EXPOSURE + 1e-9) return HOLD;
  return buyDecision(s, tt, FIRST_PCT, equity, false);
}

let buffer = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin as AsyncIterable<string>) {
  buffer += chunk;
  let nl = buffer.indexOf('\n');
  while (nl !== -1) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (!process.stdout.write(decide(line) + '\n')) {
      await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
    }
    nl = buffer.indexOf('\n');
  }
}
if (buffer.length > 0) {
  process.stdout.write(decide(buffer) + '\n');
}
