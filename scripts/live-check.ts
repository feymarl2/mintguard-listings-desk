// Live end-to-end check: invokes the REAL /api/check handler in-process
// (same code path Vercel runs) with the testnet key read from the local
// key file — never printed, never committed. Writes the signed memo to
// EVIDENCE/<memo_id>.json and independently re-verifies one signal hash.
//
// Usage: npx tsx scripts/live-check.ts <address> [chain]
// Spend: up to 6 x402 asks at $0.01 test USDC each (typically 3).

import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { homedir } from "os";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import handler from "../api/check.js";
import { verifySignal } from "../lib/telegraph/signal.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const address = process.argv[2];
const chain = process.argv[3] ?? "base-sepolia";
if (!address) {
  console.error("Usage: npx tsx scripts/live-check.ts <address> [chain]");
  process.exit(2);
}

// Key: read in-process only. Never log it, never write it anywhere.
const keyPath = join(homedir(), ".testnet-wallet", "private.key");
process.env.TESTNET_PRIVATE_KEY = readFileSync(keyPath, "utf8").trim();

let statusCode = 0;
let payload: unknown;
const res = {
  status(code: number) {
    statusCode = code;
    return this;
  },
  json(body: unknown) {
    payload = body;
  },
};
const req = {
  method: "POST",
  body: { address, chain },
  headers: {},
  socket: { remoteAddress: "127.0.0.1" },
};

await handler(req as never, res as never);

if (statusCode !== 200) {
  console.error(`Handler returned HTTP ${statusCode}:`);
  console.error(JSON.stringify(payload, null, 2));
  process.exit(1);
}

const memo = payload as {
  memo_id: string;
  verdict: string;
  score: number;
  cost_usd: number;
  cost_line: string;
  evidence: Array<{ intent: string; status: string; signal_hash?: string; receipt_hash?: string; cost_usd: number; miner_name?: string }>;
  memo_hash: string;
  signer: string;
  signature: string | null;
};

mkdirSync(join(root, "EVIDENCE"), { recursive: true });
writeFileSync(join(root, "EVIDENCE", `${memo.memo_id}.json`), JSON.stringify(memo, null, 2));
console.log(`memo_id: ${memo.memo_id}`);
console.log(`verdict: ${memo.verdict}  score: ${memo.score}`);
console.log(`cost: $${memo.cost_usd.toFixed(2)} (${memo.evidence.filter((e) => e.cost_usd > 0).length} paid calls)`);
console.log(`signer: ${memo.signer}`);
for (const e of memo.evidence) {
  console.log(`  ${e.intent}: ${e.status} $${e.cost_usd.toFixed(2)}${e.miner_name ? ` miner=${e.miner_name}` : ""}${e.signal_hash ? ` signal=${e.signal_hash.slice(0, 18)}…` : ""}${e.receipt_hash ? ` receipt=${e.receipt_hash.slice(0, 18)}…` : ""}`);
}

// Independent signal verification: re-derive the hash from the node
// record and compare — the desk must not trust its own echo.
const verifiable = memo.evidence.find((e) => e.signal_hash);
if (verifiable?.signal_hash) {
  try {
    const check = await verifySignal(verifiable.signal_hash);
    console.log(`signal verify (${verifiable.intent}): node_verified=${check.nodeVerified} rederived_match=${check.matches} rederived=${check.rederivedHash?.slice(0, 18) ?? "null"}…`);
    if (check.matches === false) process.exitCode = 3;
  } catch (err) {
    console.error(`signal verify FAILED: ${(err as Error).message}`);
    process.exitCode = 3;
  }
} else {
  console.log("signal verify: no signal_hash in any evidence row (all skipped/failed).");
}
