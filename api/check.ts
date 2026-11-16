// Telegraph Listings Desk — POST /api/check
// One listing check = deterministic MintGuard vetting (free backbone,
// runs FIRST so a chain failure spends nothing) + up to 6 parallel
// paid Telegraph asks + a signed memo. Never sends a transaction
// except the x402 payment authorizations for the asks themselves,
// each capped at $0.10 by the SDK and ~$0.01 in practice.
//
// Guards: per-IP rate limit (5 memos/hour), daily spend cap, per-memo
// intent cap. The demo wallet key comes from TESTNET_PRIVATE_KEY
// (server env only). A missing key returns setup steps, never a key.

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { ethers } from "ethers";
import { privateKeyToAccount } from "viem/accounts";
import { randomUUID } from "crypto";
import { getAdapter } from "../lib/vetting/adapters/registry.js";
import { createSourceFetcher } from "../lib/vetting/verdict.js";
import { buildLiveProvider } from "../lib/vetting/rpc.js";
import { gatherListingInput } from "../lib/vetting/listing-input.js";
import { scoreListing, type TelegraphAssessment } from "../lib/memo/listing.js";
import { composeMemo, signMemo, type MemoEvidence } from "../lib/memo/compose.js";
import {
  askTelegraph,
  createPaidFetch,
  type AskResponse,
} from "../lib/telegraph/client.js";
import {
  DESK_INTENTS,
  buildAskBody,
  fetchIntentSchema,
  UnfillableParamError,
  type AskContext,
} from "../lib/telegraph/intents.js";
import { interpretIntent } from "../lib/telegraph/interpret.js";
import {
  fitsDailyCap,
  recordSpend,
  spentTodayUsd,
  dailyCapUsd,
  MAX_INTENTS_PER_MEMO,
} from "../lib/telegraph/caps.js";

export const config = { maxDuration: 60 };

// --- Rate limiting (in-memory, per instance; demo-grade) ------------------
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = 5;
const hits = new Map<string, { count: number; windowStart: number }>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    hits.set(ip, { count: 1, windowStart: now });
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_MAX;
}

function clientIp(req: VercelRequest): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string") return forwarded.split(",")[0].trim();
  return req.socket?.remoteAddress ?? "unknown";
}

function classifyEvidence(
  intent: string,
  outcome: Awaited<ReturnType<typeof askTelegraph>>,
): { row: MemoEvidence; assessment: TelegraphAssessment | null } {
  const body = outcome.body as AskResponse & { error?: string };
  if (!outcome.ok || body.error) {
    return {
      row: {
        intent,
        status: "failed",
        result: body,
        cost_usd: 0,
        reason: `Node refused the call (HTTP ${outcome.status}): ${body.error ?? "unknown error"}. Nothing was charged for a pre-payment refusal.`,
      },
      assessment: null,
    };
  }
  const degraded =
    body.result_shape === "raw" ||
    (body.field_status !== undefined &&
      Object.keys(body.field_status).length > 0 &&
      Object.values(body.field_status).every(
        (v) => v === "missing" || v === "rejected" || v === "unavailable",
      ));
  const row: MemoEvidence = {
    intent,
    status: degraded ? "degraded" : "ok",
    miner_id: body.miner_id,
    miner_name: body.miner_name,
    result: body.result,
    result_shape: body.result_shape,
    shape_error: body.shape_error,
    field_status: body.field_status,
    cost_usd: typeof body.cost_usd === "number" ? body.cost_usd : 0,
    duration_ms: body.duration_ms,
    signal_hash: body.signal_hash,
    receipt_hash: outcome.receipt?.receipt_hash,
    receipt: outcome.receipt,
    reason: degraded
      ? body.result_shape === "raw"
        ? `Raw/unshaped miner output (${body.shape_error ?? "no shape"}). Evidence shown verbatim; not scored.`
        : "All shaped fields unusable. Evidence shown verbatim; not scored."
      : undefined,
  };
  return { row, assessment: interpretIntent(intent, body) };
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed. POST { address, chain? }." });
    return;
  }
  const ip = clientIp(req);
  if (rateLimited(ip)) {
    res.status(429).json({ error: "Rate limited: 5 listing checks per hour per client. Try again later." });
    return;
  }

  const { address, chain } = (req.body ?? {}) as { address?: unknown; chain?: unknown };
  if (typeof address !== "string" || !ethers.isAddress(address)) {
    res.status(400).json({ error: "Invalid request: `address` must be a valid EVM address." });
    return;
  }
  const chainKey = typeof chain === "string" && chain ? chain : "base-sepolia";
  let adapter;
  try {
    adapter = getAdapter(chainKey);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  if (!fitsDailyCap(MAX_INTENTS_PER_MEMO)) {
    res.status(429).json({
      error: `Daily demo spend cap reached ($${spentTodayUsd().toFixed(2)} of $${dailyCapUsd().toFixed(2)} test USDC spent today). The desk resets tomorrow.`,
    });
    return;
  }

  const privateKey = process.env.TESTNET_PRIVATE_KEY;
  if (!privateKey) {
    res.status(503).json({
      error: "Demo wallet not configured.",
      setup: [
        "Set TESTNET_PRIVATE_KEY (testnet EOA only, never a mainnet key) on the deployment.",
        "Fund it with Base Sepolia ETH (gas is not needed for x402 authorizations, but the account must exist) and Circle test USDC 0x036CbD53842c5426634e7929541eC2318f3dCF7e (free from the Circle faucet).",
        "Deterministic checks need no key; only the paid Telegraph asks do.",
      ],
    });
    return;
  }

  // 1. Deterministic backbone FIRST — a chain failure spends nothing.
  let input;
  let blockNumber: number | undefined;
  try {
    const provider = await buildLiveProvider(adapter);
    blockNumber = await provider.getBlockNumber().catch(() => undefined);
    ({ input } = await gatherListingInput(
      adapter,
      address,
      { fetchSourcify: createSourceFetcher(adapter), buildProvider: () => provider },
    ));
  } catch (err) {
    res.status(502).json({
      error: `Deterministic checks failed: ${(err as Error).message}. No Telegraph call was bought.`,
    });
    return;
  }

  // Source link for CODE_REVIEW_GENERAL ("the code, or a link to the
  // change") — only when the source IS verified. Blockscout explorer
  // page first, Sourcify record as fallback. Unverified => undefined
  // => the intent is skipped with the reason in the memo.
  const sourceUrl = input.sourcify.verified
    ? adapter.blockscoutBaseUrl
      ? `${adapter.blockscoutBaseUrl.replace(/\/api\/v2\/?$/, "")}/address/${input.contract}`
      : `https://sourcify.dev/server/v2/contract/${adapter.sourcifyChainId}/${input.contract.toLowerCase()}`
    : undefined;

  // 2. Paid Telegraph asks, in parallel. One intent failing must not
  // kill the memo: Promise.allSettled + per-intent rows.
  const signer = privateKeyToAccount(
    (privateKey.startsWith("0x") ? privateKey : `0x${privateKey}`) as `0x${string}`,
  ).address;
  const ctx: AskContext = {
    address: input.contract,
    chainKey: adapter.key,
    chainId: adapter.chainId,
    blockNumber,
    sourceUrl,
  };
  const paidFetch = createPaidFetch(privateKey);

  const evidence: MemoEvidence[] = [];
  const assessments: TelegraphAssessment[] = [];

  const tasks = DESK_INTENTS.map(async (intent) => {
    let schema;
    try {
      schema = await fetchIntentSchema(intent);
    } catch (err) {
      evidence.push({
        intent,
        status: "failed",
        result: null,
        cost_usd: 0,
        reason: `Intent schema unreachable: ${(err as Error).message}. Nothing was bought.`,
      });
      return;
    }
    let askBody;
    try {
      askBody = buildAskBody(schema, ctx);
    } catch (err) {
      if (err instanceof UnfillableParamError) {
        evidence.push({
          intent,
          status: "skipped",
          result: null,
          cost_usd: 0,
          reason: err.message,
        });
        return;
      }
      throw err;
    }
    let outcome;
    try {
      outcome = await askTelegraph(paidFetch, askBody as Record<string, unknown>);
    } catch (err) {
      // A thrown error (timeout, SDK failure, receipt decode) must
      // surface as a FAILED row, never vanish silently.
      evidence.push({
        intent,
        status: "failed",
        result: null,
        cost_usd: 0,
        reason: `Paid call failed before a response: ${(err as Error).message}. The x402 authorization may or may not have settled — check the receipt trail before retrying.`,
      });
      return;
    }
    const { row, assessment } = classifyEvidence(intent, outcome);
    if (row.cost_usd > 0) recordSpend(row.cost_usd);
    evidence.push(row);
    if (assessment) assessments.push(assessment);
  });

  await Promise.allSettled(tasks);
  // Keep memo order stable regardless of completion order.
  evidence.sort((a, b) => DESK_INTENTS.indexOf(a.intent as (typeof DESK_INTENTS)[number]) - DESK_INTENTS.indexOf(b.intent as (typeof DESK_INTENTS)[number]));

  // 3. Score, compose, sign.
  const scored = scoreListing(input, assessments);
  const memo = composeMemo({
    memoId: randomUUID(),
    contract: input.contract,
    chain: adapter.key,
    chainId: adapter.chainId,
    scored,
    deterministic: {
      verified: input.sourcify.verified,
      exact_match: input.sourcify.exactMatch,
      contract_name: input.sourcify.contractName,
      is_proxy: Boolean(input.sourcify.isProxy || input.chain.implementationSlot),
      implementation: input.sourcify.implementation ?? input.chain.implementationSlot ?? null,
      owner: input.chain.owner,
      paused: input.chain.paused,
      total_supply: input.chain.totalSupply,
    },
    evidence,
    signer,
  });
  const signed = await signMemo(memo, privateKey);
  res.status(200).json(signed);
}
