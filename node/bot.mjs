// Arus Tenang Quant - live paper-trading bot for predicted-crypto-race-02.
//
// Strategy in one line: volatility-gated staged entries into a BTC/ETH/SOL
// basket under a hard 15% gross cap, because MPPM at gamma=10 punishes
// variance far harder than it rewards raw return.
//
// Rules the code enforces, not just promises:
//   - Gross exposure (sum of |position value|) never exceeds 15% of equity.
//   - Entries are staged: at most one 1.25%-of-equity tranche per symbol
//     per pass, so a single bad print cannot fill the whole book.
//   - Volatility gate: if the external feed shows a symbol moved more than
//     2.5% in the last hour, that symbol is skipped this pass (no chasing).
//   - Trend gate: only add long exposure when the symbol's fast EMA sits
//     above its slow EMA on the external feed; otherwise stay flat.
//   - Per-symbol stop: a position down 1.5% from its average entry is
//     flattened immediately, no averaging down into a loser.
//   - Portfolio stop: if equity is down 1% from the session start, flatten
//     everything and stop opening new risk for the rest of the race.
//   - Every order is tagged mf1.<commit8>.<n> with a persisted counter.
//
// Environment:
//   CT_API_KEY     predicted.gg agent key (never committed)
//   RACE_COMMIT8   first 8 hex chars of the submitted commit SHA
//   PREDICTED_API_URL  optional API base override
//   BOT_STATE      optional state file path (default ./bot-state.json)
//   BOT_MODE       "once" (default) runs one pass; "loop" repeats hourly
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const API = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const KEY = process.env.CT_API_KEY;
const COMMIT8 = process.env.RACE_COMMIT8;
const STATE_PATH = process.env.BOT_STATE || "./bot-state.json";

export const GROSS_CAP = 0.15; // hard cap: gross exposure / equity
export const TRANCHE = 0.0125; // max new notional per symbol per pass
export const VOL_GATE_1H = 0.025; // skip symbol if |1h move| above this
export const STOP_PER_SYMBOL = 0.015; // flatten a symbol down this much
export const STOP_PORTFOLIO = 0.01; // flatten all if equity down this much
export const SYMBOLS = ["BTC-USD", "ETH-USD", "SOL-USD"];
const FEED = { "BTC-USD": "BTC-USD", "ETH-USD": "ETH-USD", "SOL-USD": "SOL-USD" };

if (!KEY) throw new Error("CT_API_KEY is required");
if (!/^[0-9a-f]{8}$/.test(COMMIT8 || "")) {
  throw new Error("RACE_COMMIT8 must be the first 8 hex chars of the submitted commit");
}

function loadState() {
  if (existsSync(STATE_PATH)) {
    try {
      const s = JSON.parse(readFileSync(STATE_PATH, "utf8"));
      if (Number.isInteger(s.seq) && s.seq >= 0) return s;
    } catch { /* fall through to fresh state */ }
  }
  return { seq: 0, startEquity: null, halted: false, log: [] };
}

function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n", "utf8");
}

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${KEY}`,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

// External reference prices: predicted.gg serves no quotes by design, so the
// bot reads Coinbase public spot candles for trend and volatility only.
// Order sizing always uses the venue's own account/position reads.
async function referenceSeries(symbol) {
  const product = FEED[symbol];
  const url = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=300`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`feed HTTP ${res.status} for ${symbol}`);
  const rows = await res.json(); // [time, low, high, open, close, volume], newest first
  return rows.slice(0, 72).map((r) => r[4]).reverse(); // oldest -> newest closes
}

export function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

export function assess(closes) {
  const last = closes[closes.length - 1];
  const hourAgo = closes[Math.max(0, closes.length - 13)];
  const move1h = hourAgo > 0 ? last / hourAgo - 1 : 0;
  const fast = ema(closes.slice(-24), 6);
  const slow = ema(closes, 24);
  return { last, move1h, trendUp: fast > slow, calm: Math.abs(move1h) <= VOL_GATE_1H };
}

async function placeOrder(state, order) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const accepted = await api("/v1/orders", {
    method: "POST",
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: "crypto", time_in_force: "gtc", ...order }),
  });
  const line = `${new Date().toISOString()} ${clientOrderId} ${order.side} ${order.symbol} qty=${order.qty ?? "-"} notional=${order.notional ?? "-"}`;
  state.log.push(line);
  console.log(line);
  saveState(state);
  return accepted;
}

function positionValue(pos, refPrice) {
  const qty = Number(pos.qty ?? pos.quantity ?? 0);
  const mark = Number(pos.mark_price ?? pos.current_price ?? refPrice ?? 0);
  return { qty, value: Math.abs(qty * mark), avg: Number(pos.avg_entry_price ?? pos.average_price ?? 0), mark };
}

export async function runPass() {
  const state = loadState();
  const account = await api("/v1/account");
  const equity = Number(account.equity ?? account.total_equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error(`unreadable equity in account payload: ${JSON.stringify(account).slice(0, 200)}`);
  if (state.startEquity === null) state.startEquity = equity;

  const positionsPayload = await api("/v1/positions");
  const positions = Array.isArray(positionsPayload) ? positionsPayload : positionsPayload.positions || [];
  const bySymbol = new Map(positions.map((p) => [p.symbol, p]));

  const refs = {};
  for (const symbol of SYMBOLS) refs[symbol] = assess(await referenceSeries(symbol));

  let gross = 0;
  for (const symbol of SYMBOLS) {
    const pos = bySymbol.get(symbol);
    if (pos) gross += positionValue(pos, refs[symbol].last).value;
  }
  console.log(`equity=${equity.toFixed(2)} gross=${gross.toFixed(2)} (${((gross / equity) * 100).toFixed(2)}% of cap ${(GROSS_CAP * 100).toFixed(0)}%)`);

  // Portfolio stop first: protect the variance budget above all else.
  if (equity <= state.startEquity * (1 - STOP_PORTFOLIO)) state.halted = true;
  if (state.halted) {
    for (const symbol of SYMBOLS) {
      const pos = bySymbol.get(symbol);
      if (!pos) continue;
      const { qty } = positionValue(pos, refs[symbol].last);
      if (qty > 0) await placeOrder(state, { symbol, side: "sell", type: "market", qty: String(qty) });
      if (qty < 0) await placeOrder(state, { symbol, side: "buy", type: "market", qty: String(-qty) });
    }
    saveState(state);
    console.log("portfolio stop: flattened, no new risk this race");
    return state;
  }

  // Per-symbol stops: cut a loser, never average down.
  for (const symbol of SYMBOLS) {
    const pos = bySymbol.get(symbol);
    if (!pos) continue;
    const { qty, avg, mark } = positionValue(pos, refs[symbol].last);
    if (qty > 0 && avg > 0 && mark <= avg * (1 - STOP_PER_SYMBOL)) {
      await placeOrder(state, { symbol, side: "sell", type: "market", qty: String(qty) });
      gross -= Math.abs(qty * mark);
      bySymbol.delete(symbol);
      console.log(`stop-loss flatten ${symbol} avg=${avg} mark=${mark}`);
    }
  }

  // Staged entries: one small tranche per calm, up-trending symbol, and
  // only while the hard gross cap still has room for the whole tranche.
  for (const symbol of SYMBOLS) {
    const ref = refs[symbol];
    const trancheUsd = equity * TRANCHE;
    if (!ref.calm) { console.log(`skip ${symbol}: 1h move ${(ref.move1h * 100).toFixed(2)}% over vol gate`); continue; }
    if (!ref.trendUp) { console.log(`skip ${symbol}: fast EMA below slow EMA`); continue; }
    if (gross + trancheUsd > equity * GROSS_CAP) { console.log(`skip ${symbol}: gross cap reached`); continue; }
    await placeOrder(state, { symbol, side: "buy", type: "market", notional: trancheUsd.toFixed(2) });
    gross += trancheUsd;
  }

  saveState(state);
  return state;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.env.BOT_MODE || "once";
  const go = () => runPass().catch((err) => { console.error(err.message); process.exitCode = 1; });
  go();
  if (mode === "loop") setInterval(go, 60 * 60 * 1000);
}
