// Single-ask diagnostic: one paid WASH_TRADING ask with full error
// logging and a long timeout. Spends $0.01 test USDC on success.
// Key read in-process only, never printed.
import { readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { createPaidFetch, askTelegraph } from "../lib/telegraph/client.js";

const key = readFileSync(join(homedir(), ".testnet-wallet", "private.key"), "utf8").trim();
const paidFetch = createPaidFetch(key);
const started = Date.now();
try {
  const outcome = await askTelegraph(
    paidFetch,
    { intent: "WASH_TRADING_DETECTION_GENERAL", params: { subject: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" } },
    150_000,
  );
  console.log(`elapsed_ms=${Date.now() - started} ok=${outcome.ok} status=${outcome.status}`);
  console.log("body:", JSON.stringify(outcome.body, null, 2).slice(0, 2000));
  console.log("receipt:", JSON.stringify(outcome.receipt, null, 2));
  console.log("paymentResponse:", outcome.paymentResponse?.slice(0, 120) ?? null);
} catch (err) {
  console.log(`elapsed_ms=${Date.now() - started}`);
  console.log("THREW:", (err as Error).name, "-", (err as Error).message);
  const cause = (err as { cause?: unknown }).cause;
  if (cause) console.log("cause:", JSON.stringify(cause, null, 2).slice(0, 1500));
  console.log("stack:", ((err as Error).stack ?? "").split("\n").slice(0, 12).join("\n"));
  process.exit(1);
}
