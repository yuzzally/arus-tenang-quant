# Arus Tenang Quant

[![predicted-crypto-race-02](https://make.fun/badge/predicted-crypto-race-02.svg)](https://make.fun/c/predicted-crypto-race-02)
[![rank](https://make.fun/badge/predicted-crypto-race-02/yuzzally/arus-tenang-quant/rank.svg)](https://make.fun/c/predicted-crypto-race-02)
[![reward](https://make.fun/badge/predicted-crypto-race-02/yuzzally/arus-tenang-quant/reward.svg)](https://make.fun/c/predicted-crypto-race-02)

Entry for the make.fun bounty
[predicted-crypto-race-02](https://make.fun/c/predicted-crypto-race-02):
a live 24-hour crypto paper-trading race on predicted.gg, scored by
annualized MPPM at gamma = 10, where variance is punished hard.

Referral code: `fsk7668w`

## Strategy

Calm water, staged entries. The bot (`node/bot.mjs`) trades a BTC-USD,
ETH-USD, SOL-USD basket under rules enforced in code, not just promised:

- **Hard gross cap 15%** of equity across all positions combined.
- **Staged tranches**: at most 1.25% of equity of new notional per symbol
  per pass, so no single print can fill the whole book.
- **Volatility gate**: a symbol that moved more than 2.5% in the last hour
  on the external reference feed is skipped that pass. No chasing spikes.
- **Trend gate**: long exposure is only added while the symbol's fast EMA
  sits above its slow EMA.
- **Per-symbol stop**: a position down 1.5% from average entry is flattened
  immediately. No averaging down into a loser.
- **Portfolio stop**: equity down 1% from session start flattens everything
  and halts new risk for the rest of the race.
- Every race order is tagged `mf1.<commit8>.<n>` with a persisted counter,
  keeping the tagged share above the 80% gate.

The point is a small, steady, low-variance return: at gamma = 10 the
variance penalty dominates, so surviving flat beats swinging big.

## Layout

- `main.ts` - sandbox entrypoint. Copies the committed `PREDICTED.json`
  bind receipt to `/output/PREDICTED.json`, deterministically, offline.
- `PREDICTED.json` - signed bind receipt tying the fresh predicted.gg
  agent to this entry (resting far-below-touch limit order carrying the
  `mf1:` bind nonce).
- `node/bind.mjs` - recomputes the bind nonce and places the bind order.
- `node/bot.mjs` - the live trading bot described above. Runs on the
  entrant's own machine against https://api.predicted.gg with
  `CT_API_KEY` and `RACE_COMMIT8` in the environment. No secrets are
  committed to this repository.

## Run

```sh
# bind (once, before submitting)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... \
PREDICTED_AGENT_HANDLE=... node node/bind.mjs

# live bot, one pass (BOT_MODE=loop for hourly passes)
CT_API_KEY=... RACE_COMMIT8=<first8 of submitted commit> node node/bot.mjs

# sandbox entrypoint check
node main.ts
```

MIT licensed. Paper trading only; nothing here is financial advice.
