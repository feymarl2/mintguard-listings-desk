// Telegraph Listings Desk — x402 paid client (H2, Base Sepolia rail).
// Pattern straight from the official docs
// (https://anjoman.ai/docs/using/x402-inference, "Step 3: Complete the
// Payment"): wrapFetchWithPaymentFromConfig + ExactEvmScheme, with
// spendControls.allowedAssets because the Circle test USDC is not a
// built-in token. The SDK reads payTo/amount/asset from the live 402
// challenge — this module NEVER hardcodes a payTo address.
//
// Safety (Rules §5): maxAmountPerPayment caps every payment at $0.10;
// the memo orchestrator caps intents per memo (6) and enforces a daily
// spend cap (see caps.ts). The private key arrives via env only, is
// never logged, and must be the TESTNET EOA — never the baw or phone
// wallet.

import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { privateKeyToAccount } from "viem/accounts";

export const ENGINE_BASE = "https://devnode.telegraphprotocol.com/engine";
export const ASK_URL = `${ENGINE_BASE}/v1/ask`;

/** Base Sepolia (CAIP-2) + Circle test USDC — the primary rail. */
export const BASE_SEPOLIA_NETWORK = "eip155:84532";
export const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
/** $0.10 in 6-decimal units — the per-payment ceiling. */
export const MAX_AMOUNT_PER_PAYMENT = "100000";

export type PaidFetch = typeof fetch;

/**
 * Build a fetch that handles the 402 → sign → retry cycle for the
 * Base Sepolia rail. Throws when no key is configured.
 */
export function createPaidFetch(privateKey: string): PaidFetch {
  const key = privateKey.startsWith("0x") ? privateKey : `0x${privateKey}`;
  const account = privateKeyToAccount(key as `0x${string}`);
  return wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [{ network: BASE_SEPOLIA_NETWORK, client: new ExactEvmScheme(account) }],
    spendControls: {
      allowedAssets: [
        {
          network: BASE_SEPOLIA_NETWORK,
          asset: BASE_SEPOLIA_USDC,
          maxAmountPerPayment: MAX_AMOUNT_PER_PAYMENT,
        },
      ],
    },
  }) as PaidFetch;
}

/** The 402 challenge, decoded from the PAYMENT-REQUIRED header. */
export interface ChallengeAccept {
  scheme: string;
  network: string;
  asset?: string;
  amount?: string;
  payTo?: string;
  maxTimeoutSeconds?: number;
  extra?: Record<string, unknown>;
}

export interface DecodedChallenge {
  x402Version: number;
  error?: string;
  accepts: ChallengeAccept[];
}

/** Decode a 402 PAYMENT-REQUIRED header (base64 JSON). Used by the
 *  diagnostics script and tests — the SDK path does this internally. */
export function decodeChallenge(headerValue: string): DecodedChallenge {
  return JSON.parse(Buffer.from(headerValue, "base64").toString("utf8"));
}

/** A served ask response (subset of the documented shape). */
export interface AskResponse {
  miner_id?: string;
  miner_name?: string;
  endpoint?: string;
  result: unknown;
  result_shape: "intent" | "raw";
  shape_error?: string;
  format_version?: number;
  field_status?: Record<string, string>;
  input?: Record<string, unknown>;
  input_schema_version?: number;
  cost_usd?: number;
  duration_ms?: number;
  timestamp?: string;
  reasoning?: string;
  intent?: string;
  signal_hash?: string;
  warnings?: string[];
}

/** The X-TELEGRAPH-RECEIPT header, decoded (base64 JSON). */
export interface TelegraphReceipt {
  receipt_hash: string;
  rail: string;
  payer: string;
  miner: string;
  intent: string;
  amount_uusdc: string;
  epoch_id: number;
  settlement: string;
  chain: string;
  tx_hash?: string;
  timestamp: number;
}

export function decodeReceipt(headerValue: string): TelegraphReceipt {
  return JSON.parse(Buffer.from(headerValue, "base64").toString("utf8"));
}

export interface AskOutcome {
  ok: boolean;
  status: number;
  body: AskResponse | { error: string; [k: string]: unknown };
  receipt: TelegraphReceipt | null;
  /** Raw PAYMENT-RESPONSE header (settlement proof), when present. */
  paymentResponse: string | null;
}

/**
 * One paid ask. `paidFetch` handles the 402 cycle; this wrapper only
 * parses the outcome + receipt. Pre-payment errors (400/429/503) come
 * back with ok=false and no receipt — nothing was charged.
 */
export async function askTelegraph(
  paidFetch: PaidFetch,
  requestBody: Record<string, unknown>,
  // Default 45s: the Vercel Hobby function budget is 60s total, and
  // the memo must still compose after the slowest ask. A miner slower
  // than this fails its row honestly; the memo survives.
  timeoutMs = 45_000,
): Promise<AskOutcome> {
  const res = await paidFetch(ASK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = (await res.json().catch(() => ({ error: "unparseable body" }))) as AskOutcome["body"];
  const receiptHeader = res.headers.get("x-telegraph-receipt");
  const receipt = receiptHeader ? decodeReceipt(receiptHeader) : null;
  return {
    ok: res.ok,
    status: res.status,
    body,
    receipt,
    paymentResponse: res.headers.get("payment-response"),
  };
}
