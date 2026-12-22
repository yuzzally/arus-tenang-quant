// Bind a fresh predicted.gg agent to this make.fun entry by receipt.
//
// The nonce is deterministic: mf1: plus the first 40 chars of lowercase
// unpadded RFC 4648 base32 over sha256 of the competition slug, the
// make.fun account id, and the predicted.gg agent id. Placing one resting
// limit buy far below touch (BTC-USD at $1) carrying that nonce as its
// client_order_id, then committing the signed receipt as PREDICTED.json,
// proves the agent belongs to this entry without any OAuth linking.
//
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
//      PREDICTED_AGENT_HANDLE. Optional: COMPETITION_SLUG, PREDICTED_OUT.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

export function base32Lower(bytes) {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash("sha256").update(preimage, "utf8").digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function need(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing env ${name}`);
  return value;
}

async function main() {
  const apiBase = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
  const slug = process.env.COMPETITION_SLUG?.trim() || "predicted-crypto-race-02";
  const handle = need("PREDICTED_AGENT_HANDLE");
  const nonce = bindNonce(slug, need("MAKEFUN_ACCOUNT_ID"), need("PREDICTED_AGENT_ID"));

  const res = await fetch(`${apiBase}/v1/orders`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${need("CT_API_KEY")}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: "BTC-USD",
      asset_class: "crypto",
      side: "buy",
      type: "limit",
      qty: "0.0001",
      limit_price: "1",
      time_in_force: "gtc",
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.order || !body.receipt) {
    throw new Error(`bind order failed HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  }

  const out = resolve(process.env.PREDICTED_OUT?.trim() || "../PREDICTED.json");
  writeFileSync(out, JSON.stringify({ handle, order: body.order, receipt: body.receipt }, null, 2) + "\n", "utf8");
  console.log(`bound @${handle} nonce=${nonce} -> ${out}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
