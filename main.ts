// Arus Tenang Quant - sandbox entrypoint for predicted-crypto-race-02.
// The scored artifact is the bind receipt: copy PREDICTED.json byte-for-byte
// to /output so make.fun can verify the predicted.gg agent binding.
// Deterministic: no clock, no network, no randomness, no secrets.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// In the grader the repo is mounted at /bot; locally PREDICTED.json sits
// beside this file. Try the mount first, then the script directory, then cwd.
const candidates = ["/bot/PREDICTED.json", join(here, "PREDICTED.json"), "PREDICTED.json"];

function findReceipt(): string {
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  throw new Error("PREDICTED.json not found in /bot, script dir, or cwd");
}

function main(): void {
  const source = findReceipt();
  // Validate it parses and carries the bind nonce before copying, so a
  // corrupt receipt fails loudly instead of scoring as a silent zero.
  const parsed = JSON.parse(readFileSync(source, "utf8")) as {
    handle?: string;
    order?: { client_order_id?: string };
    receipt?: { signature?: string };
  };
  const nonce = parsed.order?.client_order_id ?? "";
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) {
    throw new Error(`bind nonce missing or malformed: ${nonce}`);
  }
  if (!parsed.handle) throw new Error("PREDICTED.json handle is empty");
  if (!parsed.receipt?.signature) throw new Error("receipt signature missing");

  // Grader mounts /output; a local run writes ./output beside main.ts so the
  // copy can be diffed against the committed receipt before submitting.
  const outDir = existsSync("/output") ? "/output" : join(here, "output");
  mkdirSync(outDir, { recursive: true });
  copyFileSync(source, join(outDir, "PREDICTED.json"));
  console.log(`bind receipt for @${parsed.handle} copied to ${outDir}/PREDICTED.json`);
}

main();
