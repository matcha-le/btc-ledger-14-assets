# Strategy — efficiency-filtered trend following with a drawdown guard

The bot trades ETH, SOL and RAY against BTC on 15-minute candles, starting
from 1 BTC of paper money. The score is final BTC × (1 − worst drawdown), so
the strategy is built around two ideas: only be long when a move is genuinely
trending (fees are 0.3% per trade, which punishes churn), and cut exposure
quickly when a trend breaks so the drawdown term stays small.

## Bookkeeping

The bot mirrors the replay ledger exactly: BTC cash, per-asset quantities in
1e-12 units, and pending orders, all in BigInt integer arithmetic with the
same floor rules and 9970/10000 fee factor as the engine. An order decided on
an asset's candle is settled when that asset's next candle arrives exactly one
step later, filled at that candle's open; if the candle is missing the order
is treated as rejected, exactly as the engine does. Order sizes are computed
against this mirrored total holdings, and a buy is never sent when its spend
would exceed cash minus the spend of buys already waiting to fill.

## Entry

For each asset the bot keeps EMA(8), EMA(24) and EMA(64) of closes, the
32-bar momentum (close now vs close 32 bars ago), and a Kaufman efficiency
ratio over the same 32 bars (net move divided by the sum of absolute bar
moves). A flat asset may be bought only when all of these hold:

- EMA(8) is above EMA(64) — the medium trend is up;
- 32-bar momentum is at least +0.3%;
- the efficiency ratio is at least 0.25 — the move travelled in a fairly
  straight line rather than chopping sideways;
- the asset ranks in the top two of the three by 32-bar momentum, fewer than
  two positions are open, and total exposure stays within 100% of holdings;
- the asset is not in cooldown, the drawdown guard is not active, and the
  step is before 272 of 288 (late entries have no time to earn back fees).

The first buy is 30% of total holdings. If the price then rises at least
0.6% above the last fill while EMA(8) stays above EMA(24), the bot tops the
position up toward a 50% weight with one more buy (never below the 20%
minimum order size).

## Exit

A position is sold in full (100%) on the first of:

- trailing stop: close falls 3% below the highest close since entry;
- hard stop: close falls 3.5% below the entry fill price;
- trend break: EMA(8) crosses below EMA(24) after at least 8 bars held;
- drawdown guard: total holdings fall more than 4% below their running peak,
  which flattens every position and pauses new entries for 24 steps.

After an exit the asset cools down for 4 steps if the trade made money
(proceeds above 99% of its cost) and 12 steps if it lost, which keeps the bot
out of immediate re-entries into a failing move.

## Eligibility probe

An entry needs at least one filled trade to be prize-eligible. If no buy has
filled by step 240 — for example in a flat, choppy window where the trend
filter never fires — the bot buys 20% of the asset with the strongest 32-bar
momentum as a probe. The probe exits after 8 bars or on the usual stops, and
converts into a normal position (eligible for the scale-in) if the full trend
conditions turn true while it is held. At step 284 it buys on whatever line
arrives, so a missing candle can never leave the entry tradeless.

## Determinism

No randomness, no network, no clock or environment reads. Indicators use
plain double arithmetic over the candle closes in arrival order, ties in the
momentum ranking break by the fixed universe order ETH, SOL, RAY, and every
input line — including one the bot cannot parse — gets exactly one JSON
answer, so two runs on the same candles are byte-identical.

## Practice result

On the practice window (1–4 Dec 2026, 288 steps) `grade-local` reports:
score 1.0376 BTC, final BTC 1.0599, worst drawdown 2.10%, 12 trades —
against the kit momentum baseline's score of 0.6209 (final 0.7880, drawdown
21.20%, 440 trades). Parameters were chosen on a plateau of the parameter
space and checked on split halves of the practice window plus synthetic
variants (inverted, halved, doubled, drifted and crashing paths), where the
bot stays near or above 0.95 while capturing uptrends.
