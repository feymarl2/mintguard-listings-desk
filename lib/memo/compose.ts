// Telegraph Listings Desk — memo composer + signing (H2, Mission 01).
// A memo is the deliverable: one JSON document per listing check with
// the verdict, the deterministic evidence, every purchased intent with
// its receipt/signal audit trail, a total cost line, and an EIP-191
// signature over the memo hash by the agent wallet. "Signed" per
// Mission 01 means: the memo hash is signed, and anyone can verify
// the signature against the signer address + re-derive the hash from
// the memo body.
//
// Memo hash: keccak256 of the canonical JSON of the memo WITHOUT the
// signature fields (sorted keys, compact — same canonicalization as
// the signal verifier, minus the HTML escaping, which is Telegraph's
// wire quirk, not ours). Signature: personal_sign over the 32-byte
// hash (viem signMessage with { raw }).

import { keccak256, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sortKeysDeep } from "../telegraph/signal.js";
import type { ListingScore, ListingVerdict } from "./listing.js";
import type { AskResponse, TelegraphReceipt } from "../telegraph/client.js";

/** One purchased intent's evidence row in the memo. */
export interface MemoEvidence {
  intent: string;
  /** "ok" | "degraded" | "skipped" | "failed". Degraded = served but
   *  raw/unshaped or error-bearing; skipped = unfillable params (never
   *  bought); failed = paid call errored or the node refused it. */
  status: "ok" | "degraded" | "skipped" | "failed";
  miner_id?: string;
  miner_name?: string;
  result: unknown;
  result_shape?: "intent" | "raw";
  shape_error?: string;
  field_status?: Record<string, string>;
  cost_usd: number;
  duration_ms?: number;
  signal_hash?: string;
  receipt_hash?: string;
  receipt?: TelegraphReceipt | null;
  reason?: string;
}

export interface ListingMemo {
  memo_id: string;
  created_at: string;
  contract: string;
  chain: string;
  chain_id: number;
  verdict: ListingVerdict;
  score: number;
  signals: ListingScore["signals"];
  deterministic: {
    verified: boolean;
    exact_match: boolean;
    contract_name: string | null;
    is_proxy: boolean;
    implementation: string | null;
    owner: string | null;
    paused: boolean | null;
    total_supply: number | null;
  };
  evidence: MemoEvidence[];
  /** Total purchased-intelligence cost, USD. */
  cost_usd: number;
  cost_line: string;
  /** keccak256 of the canonical memo body (signature fields excluded). */
  memo_hash: Hex;
  signer: `0x${string}`;
  /** EIP-191 personal_sign of memo_hash. Set by signMemo. */
  signature: Hex | null;
}

export function canonicalMemoJson(memo: Omit<ListingMemo, "memo_hash" | "signer" | "signature">): string {
  return JSON.stringify(sortKeysDeep(memo));
}

export function hashMemoBody(
  memo: Omit<ListingMemo, "memo_hash" | "signer" | "signature">,
): Hex {
  return keccak256(toHex(canonicalMemoJson(memo)));
}

export interface ComposeInput {
  memoId: string;
  contract: string;
  chain: string;
  chainId: number;
  scored: ListingScore;
  deterministic: ListingMemo["deterministic"];
  evidence: MemoEvidence[];
  signer: `0x${string}`;
}

export function composeMemo(input: ComposeInput): ListingMemo {
  const cost_usd = round2(input.evidence.reduce((sum, e) => sum + (e.cost_usd || 0), 0));
  const body = {
    memo_id: input.memoId,
    created_at: new Date().toISOString(),
    contract: input.contract,
    chain: input.chain,
    chain_id: input.chainId,
    verdict: input.scored.verdict,
    score: input.scored.score,
    signals: input.scored.signals,
    deterministic: input.deterministic,
    evidence: input.evidence,
    cost_usd,
    cost_line: `Purchased intelligence: $${cost_usd.toFixed(2)} (${input.evidence.filter((e) => e.cost_usd > 0).length} paid Telegraph calls at $0.01 each; deterministic MintGuard checks free).`,
  };
  return {
    ...body,
    memo_hash: hashMemoBody(body),
    signer: input.signer,
    signature: null,
  };
}

/** Sign the memo hash with the agent wallet (EIP-191 personal_sign). */
export async function signMemo(memo: ListingMemo, privateKey: string): Promise<ListingMemo> {
  const key = privateKey.startsWith("0x") ? privateKey : `0x${privateKey}`;
  const account = privateKeyToAccount(key as `0x${string}`);
  if (account.address.toLowerCase() !== memo.signer.toLowerCase()) {
    throw new Error("Signer mismatch: the signing key does not match the memo signer.");
  }
  const signature = await account.signMessage({ message: { raw: memo.memo_hash } });
  return { ...memo, signature };
}

/** Verify a memo signature offline (viem recoverMessageAddress). */
export async function verifyMemoSignature(memo: ListingMemo): Promise<boolean> {
  if (!memo.signature) return false;
  const { recoverMessageAddress } = await import("viem");
  const body = { ...memo };
  const expected = hashMemoBody(stripSignatureFields(body));
  if (expected.toLowerCase() !== memo.memo_hash.toLowerCase()) return false;
  const recovered = await recoverMessageAddress({
    message: { raw: memo.memo_hash },
    signature: memo.signature,
  });
  return recovered.toLowerCase() === memo.signer.toLowerCase();
}

function stripSignatureFields(memo: ListingMemo): Omit<ListingMemo, "memo_hash" | "signer" | "signature"> {
  const { memo_hash: _h, signer: _s, signature: _sig, ...body } = memo;
  return body;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Re-exported for tests: ask-response → evidence-row mapping lives in
 *  the orchestrator (api/check.ts), which owns status classification. */
export type { AskResponse };
