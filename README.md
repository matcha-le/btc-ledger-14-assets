[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/matcha-le/btc-ledger-14-assets/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/matcha-le/btc-ledger-14-assets/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# ledger14-entry — BTC Ledger trend bot

A Node (standard library only) trading bot for the make.fun BTC Ledger
competition: it trades ETH, SOL and RAY against BTC on 15-minute candles,
starting from 1 BTC of paper money, scored on final BTC × (1 − worst
drawdown). See `STRATEGY.md` for how it decides.

**Practice window:** score **1.0376 BTC** (final 1.0599, worst drawdown
2.10%, 12 trades), vs the kit momentum baseline at 0.6209.

**Layout:**
- `main.ts` — the bot (entrypoint, run as `node main.ts`)
- `STRATEGY.md` — how the bot decides
- `.makefun/owner.json` — claim file (wallet `kp7MYVdobzATwPkvtvbSR6H8zG9ARfkcQdoSzgNsHtW`)

**Run locally against the kit:**
```
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```
