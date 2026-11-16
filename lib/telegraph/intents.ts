// Telegraph Listings Desk — intent catalogue + param builder (H2).
// Live intent IDs carry a `_GENERAL` suffix (verified against the node
// 15 Nov 2026). Schemas are fetched from the node at runtime and
// cached in-process; the repo also pins copies under
// ../intent-schemas/ (fetched at build time) so a reviewer can audit
// the exact shapes the code was written against.
//
// Param filling is schema-driven and conservative: required params
// are filled ONLY from known alias groups (address / chain). An
// unknown required param is a hard SKIP for that intent with a named
// reason — the code never guesses a value, because a wrong param
// fails validation (unpaid, but wasted) or, worse, buys an answer to
// the wrong question.

import { ENGINE_BASE } from "./client.js";

/** The six listing-desk intents, in memo order. */
export const DESK_INTENTS = [
  "SMART_CONTRACT_AUDIT_GENERAL",
  "ONCHAIN_METRIC_VERIFY_GENERAL",
  "SANCTIONS_SCREENING_MATCH_GENERAL",
  "WASH_TRADING_DETECTION_GENERAL",
  "SOCIAL_BOT_DETECTION_GENERAL",
  "CODE_REVIEW_GENERAL",
] as const;

export type DeskIntent = (typeof DESK_INTENTS)[number];

export interface IntentParam {
  name: string;
  type: "string" | "integer" | "number" | "bool" | "enum" | "date" | "datetime" | string;
  required?: boolean;
  description?: string;
  allowed?: string[];
  min?: number;
  max?: number;
  pattern?: string;
  default?: unknown;
  examples?: unknown[];
}

export interface IntentResponseField {
  name: string;
  type: string;
  description?: string;
  unit?: string;
  allowed?: string[];
  scored?: boolean;
}

export interface IntentSchema {
  intent_id: string;
  intent_name?: string;
  class?: string;
  request?: {
    schema_version?: number;
    served_by?: string;
    params?: IntentParam[];
  };
  response?: {
    format_version?: number;
    fields?: IntentResponseField[];
  };
  miners?: unknown[];
  miner_count?: number;
  onchain?: unknown;
}

const schemaCache = new Map<string, IntentSchema>();

export async function fetchIntentSchema(intentId: string): Promise<IntentSchema> {
  const cached = schemaCache.get(intentId);
  if (cached) return cached;
  const res = await fetch(`${ENGINE_BASE}/v1/intents/${intentId}`, {
    headers: { "User-Agent": "MintGuard-Listings-Desk/0.1" },
  });
  if (!res.ok) {
    throw new Error(`Intent schema fetch failed for ${intentId}: HTTP ${res.status}`);
  }
  const schema = (await res.json()) as IntentSchema;
  schemaCache.set(intentId, schema);
  return schema;
}

export interface AskContext {
  /** Checksummed contract address. */
  address: string;
  /** Chain key, e.g. "base-sepolia". */
  chainKey: string;
  /** Numeric chain id, e.g. 84532. */
  chainId: number;
  /** Current block number, for intents that read state at a block. */
  blockNumber?: number;
  /**
   * Link to the contract's verified source (Blockscout explorer page,
   * else the Sourcify record). Only set when the source IS verified —
   * CODE_REVIEW_GENERAL takes "the code, or a link to the change", and
   * a link is the honest form (source bodies exceed the 2000-char
   * param limit). Unset when unverified: the intent is skipped.
   */
  sourceUrl?: string;
}

const ADDRESS_PARAM_NAMES = new Set([
  "contract_address",
  "contract",
  "address",
  "token_address",
  "token",
  "subject_address",
  "target_address",
  // WASH_TRADING_DETECTION_GENERAL: "Token, pair, pool or address".
  "subject",
]);

const CHAIN_PARAM_NAMES = new Set([
  "chain",
  "chain_id",
  "chainid",
  "network",
  "blockchain",
  "chain_name",
]);

const BLOCK_PARAM_NAMES = new Set(["block", "block_number", "blocknumber"]);

/** CODE_REVIEW_GENERAL's `code` param: "The code to review, or a link
 *  to the change". Filled from ctx.sourceUrl only. */
const CODE_PARAM_NAMES = new Set(["code", "source_code", "source"]);

/**
 * Why an intent is unfillable, in reviewer-readable words. Keyed by
 * intent + param. These are HONEST skips, recorded in the memo —
 * the alternative (inventing a name, a handle, or a mainnet reading
 * for a testnet contract) would buy a meaningless answer.
 */
const SKIP_REASONS: Record<string, Record<string, string>> = {
  SANCTIONS_SCREENING_MATCH_GENERAL: {
    name: "requires a person or entity name; the desk vets contract addresses and has no name to screen, so nothing was bought.",
  },
  SOCIAL_BOT_DETECTION_GENERAL: {
    account: "requires a social account or handle; the desk has only the contract address, so nothing was bought.",
  },
  CODE_REVIEW_GENERAL: {
    code: "requires the code or a link to it; this contract's source is not verified, so there is nothing honest to review.",
  },
};

export function skipReason(intent: string, param: string): string | null {
  return SKIP_REASONS[intent]?.[param] ?? null;
}

export type AskBody =
  | { intent: string; params: Record<string, unknown> }
  | { intent: string; query: string };

export class UnfillableParamError extends Error {
  constructor(
    public intent: string,
    public param: string,
    public detail?: string,
  ) {
    super(
      `Intent ${intent}: required param "${param}" ${detail ?? "has no known value source"} — intent skipped, nothing bought.`,
    );
    this.name = "UnfillableParamError";
  }
}

/**
 * The chain enum has no value for this contract's chain — fatal even
 * when the param is OPTIONAL, because the schema default (usually a
 * mainnet) would silently redirect the reading to the wrong chain.
 * Omitting the param is not safe here; the intent must skip.
 */
export class WrongChainError extends UnfillableParamError {
  constructor(
    intent: string,
    param: string,
    public allowed: string[],
    public chainKey: string,
  ) {
    super(
      intent,
      param,
      `only serves: ${allowed.join(", ")} — this contract is on ${chainKey}, so a reading would come from the wrong chain`,
    );
    this.name = "WrongChainError";
  }
}

function fillParam(param: IntentParam, ctx: AskContext, intentId: string): unknown {
  const name = param.name.toLowerCase();
  if (ADDRESS_PARAM_NAMES.has(name)) return ctx.address;
  if (BLOCK_PARAM_NAMES.has(name)) {
    if (ctx.blockNumber !== undefined) return ctx.blockNumber;
    throw new UnfillableParamError(intentId, param.name, "needs the current block number, which was not read");
  }
  if (CODE_PARAM_NAMES.has(name)) {
    if (ctx.sourceUrl) return ctx.sourceUrl;
    throw new UnfillableParamError(intentId, param.name, skipReason(intentId, param.name) ?? "has no known value source");
  }
  if (CHAIN_PARAM_NAMES.has(name)) {
    if (param.type === "integer" || param.type === "number") return ctx.chainId;
    if (param.type === "enum" && Array.isArray(param.allowed)) {
      const match = param.allowed.find(
        (v) =>
          v.toLowerCase() === ctx.chainKey.toLowerCase() ||
          v.toLowerCase() === String(ctx.chainId) ||
          v.toLowerCase().replace(/[^a-z0-9]/g, "") === ctx.chainKey.toLowerCase().replace(/[^a-z0-9]/g, ""),
      );
      if (match !== undefined) return match;
      throw new WrongChainError(intentId, param.name, param.allowed, ctx.chainKey);
    }
    return ctx.chainKey;
  }
  if (param.default !== undefined) return param.default;
  const reason = skipReason(intentId, param.name);
  throw new UnfillableParamError(intentId, param.name, reason ?? undefined);
}

/** Free-form query templates for intents with no input schema. */
const QUERY_TEMPLATES: Record<string, (ctx: AskContext) => string> = {
  SMART_CONTRACT_AUDIT_GENERAL: (c) =>
    `Audit the smart contract ${c.address} on ${c.chainKey} (chain id ${c.chainId}) for listing risk: dangerous owner powers, hidden fees, honeypot behavior, and any critical vulnerability.`,
  ONCHAIN_METRIC_VERIFY_GENERAL: (c) =>
    `Verify the on-chain metrics of the contract ${c.address} on ${c.chainKey} (chain id ${c.chainId}): holder concentration, supply, and deployment facts.`,
  SANCTIONS_SCREENING_MATCH_GENERAL: (c) =>
    `Screen the contract ${c.address} on ${c.chainKey} (chain id ${c.chainId}) and its deployer/owner against sanctions lists. Report any match.`,
  WASH_TRADING_DETECTION_GENERAL: (c) =>
    `Detect wash trading in the trading history of the token contract ${c.address} on ${c.chainKey} (chain id ${c.chainId}).`,
  SOCIAL_BOT_DETECTION_GENERAL: (c) =>
    `Assess bot vs human activity in the social presence and community around the project behind contract ${c.address} on ${c.chainKey} (chain id ${c.chainId}).`,
  CODE_REVIEW_GENERAL: (c) =>
    `Review the source code of the smart contract ${c.address} on ${c.chainKey} (chain id ${c.chainId}) for security issues relevant to an exchange listing decision.`,
};

/**
 * Build the ask body for one intent from its live schema.
 * Throws UnfillableParamError (with intent set) when a required param
 * cannot be filled from the ask context — the orchestrator turns that
 * into a SKIPPED evidence row, never a purchase.
 */
export function buildAskBody(schema: IntentSchema, ctx: AskContext): AskBody {
  const params = schema.request?.params;
  if (!params || params.length === 0) {
    const template = QUERY_TEMPLATES[schema.intent_id] ?? ((c: AskContext) =>
      `Assess the contract ${c.address} on ${c.chainKey} (chain id ${c.chainId}) for an exchange listing decision.`);
    return { intent: schema.intent_id, query: template(ctx) };
  }
  const filled: Record<string, unknown> = {};
  for (const param of params) {
    try {
      const value = fillParam(param, ctx, schema.intent_id);
      if (value !== undefined) filled[param.name] = value;
    } catch (err) {
      if (err instanceof UnfillableParamError) {
        if (param.required || err instanceof WrongChainError) {
          throw err;
        }
        // Optional param we cannot fill: omit it (schema defaults apply).
      } else {
        throw err;
      }
    }
  }
  return { intent: schema.intent_id, params: filled };
}
