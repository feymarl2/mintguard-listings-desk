import { describe, expect, it } from "vitest";
import { buildAskBody, UnfillableParamError, type IntentSchema } from "../lib/telegraph/intents.js";
import { interpretIntent } from "../lib/telegraph/interpret.js";
import { composeMemo, signMemo, verifyMemoSignature } from "../lib/memo/compose.js";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const CTX = {
  address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  chainKey: "base-sepolia",
  chainId: 84532,
};

describe("buildAskBody", () => {
  it("fills address + chain params from the schema", () => {
    const schema: IntentSchema = {
      intent_id: "SMART_CONTRACT_AUDIT_GENERAL",
      request: {
        params: [
          { name: "contract_address", type: "string", required: true },
          { name: "chain_id", type: "integer", required: true },
        ],
      },
    };
    const body = buildAskBody(schema, CTX);
    expect(body).toEqual({
      intent: "SMART_CONTRACT_AUDIT_GENERAL",
      params: { contract_address: CTX.address, chain_id: 84532 },
    });
  });

  it("omits unfillable optional params", () => {
    const schema: IntentSchema = {
      intent_id: "CODE_REVIEW_GENERAL",
      request: {
        params: [
          { name: "contract_address", type: "string", required: true },
          { name: "review_depth", type: "string", required: false },
        ],
      },
    };
    const body = buildAskBody(schema, CTX);
    expect(body).toEqual({
      intent: "CODE_REVIEW_GENERAL",
      params: { contract_address: CTX.address },
    });
  });

  it("fills the wash-trading subject + block + chain params", () => {
    const schema: IntentSchema = {
      intent_id: "ONCHAIN_METRIC_VERIFY_GENERAL",
      request: {
        params: [
          { name: "address", type: "string", required: true },
          { name: "block", type: "integer", required: true },
          { name: "chain", type: "enum", allowed: ["ethereum", "polygon", "arbitrum"] },
        ],
      },
    };
    // Testnet chain: the enum has no testnet, so the intent must skip
    // with the wrong-chain reason (not a guessed mainnet reading).
    expect(() => buildAskBody(schema, { ...CTX, blockNumber: 12345 })).toThrow(
      /only serves: ethereum, polygon, arbitrum/,
    );
  });

  it("fills subject from the address and code from the source link", () => {
    const wash: IntentSchema = {
      intent_id: "WASH_TRADING_DETECTION_GENERAL",
      request: { params: [{ name: "subject", type: "string", required: true }] },
    };
    expect(buildAskBody(wash, CTX)).toEqual({
      intent: "WASH_TRADING_DETECTION_GENERAL",
      params: { subject: CTX.address },
    });
    const review: IntentSchema = {
      intent_id: "CODE_REVIEW_GENERAL",
      request: { params: [{ name: "code", type: "string", required: true }] },
    };
    expect(buildAskBody(review, { ...CTX, sourceUrl: "https://example.invalid/address/0x1" })).toEqual({
      intent: "CODE_REVIEW_GENERAL",
      params: { code: "https://example.invalid/address/0x1" },
    });
    expect(() => buildAskBody(review, CTX)).toThrow(/not verified/);
  });

  it("skips sanctions (name) and bot detection (account) honestly", () => {
    const sanctions: IntentSchema = {
      intent_id: "SANCTIONS_SCREENING_MATCH_GENERAL",
      request: { params: [{ name: "name", type: "string", required: true }] },
    };
    expect(() => buildAskBody(sanctions, CTX)).toThrow(/person or entity name/);
    const bots: IntentSchema = {
      intent_id: "SOCIAL_BOT_DETECTION_GENERAL",
      request: { params: [{ name: "account", type: "string", required: true }] },
    };
    expect(() => buildAskBody(bots, CTX)).toThrow(/social account or handle/);
  });

  it("falls back to a free-form query when the intent has no schema", () => {
    const schema: IntentSchema = { intent_id: "SOCIAL_BOT_DETECTION_GENERAL" };
    const body = buildAskBody(schema, CTX);
    expect(body).toHaveProperty("intent", "SOCIAL_BOT_DETECTION_GENERAL");
    expect(body).toHaveProperty("query");
    expect((body as { query: string }).query).toContain(CTX.address);
  });
});

describe("interpretIntent", () => {
  it("raw results are evidence-only, never scored", () => {
    const a = interpretIntent("SMART_CONTRACT_AUDIT_GENERAL", {
      result: "some raw text",
      result_shape: "raw",
      shape_error: "parser_off",
    });
    expect(a.deduction).toBe(0);
    expect(a.block).toBe(false);
    expect(a.code).toBe("raw_result");
  });

  it("all-unusable fields degrade without scoring", () => {
    const a = interpretIntent("SMART_CONTRACT_AUDIT_GENERAL", {
      result: { risk: null },
      result_shape: "intent",
      field_status: { risk: "unavailable" },
    });
    expect(a.code).toBe("degraded_fields");
    expect(a.deduction).toBe(0);
  });

  it("applies the verified field rules: wash trading, code review, sanctions, bots", () => {
    const wash = interpretIntent("WASH_TRADING_DETECTION_GENERAL", {
      result: { verdict: "wash_trading", wash_volume_pct: 61.2 },
      result_shape: "intent",
      field_status: { verdict: "ok", wash_volume_pct: "ok" },
    });
    expect(wash.code).toBe("wash_trading");
    expect(wash.deduction).toBe(40);
    expect(wash.block).toBe(false);

    const review = interpretIntent("CODE_REVIEW_GENERAL", {
      result: { verdict: "Request changes", findings: ["a", "b"], summary: "s" },
      result_shape: "intent",
      field_status: { verdict: "ok", findings: "ok", summary: "ok" },
    });
    expect(review.code).toBe("code_review_changes");
    expect(review.deduction).toBe(25);

    const approved = interpretIntent("CODE_REVIEW_GENERAL", {
      result: { verdict: "Approve", findings: [], summary: "s" },
      result_shape: "intent",
      field_status: { verdict: "ok", findings: "ok", summary: "ok" },
    });
    expect(approved.deduction).toBe(0);

    const sanctions = interpretIntent("SANCTIONS_SCREENING_MATCH_GENERAL", {
      result: { matched: true, matches: ["OFAC"], match_score: 0.97 },
      result_shape: "intent",
      field_status: { matched: "ok", matches: "ok", match_score: "ok" },
    });
    expect(sanctions.block).toBe(true);
    expect(sanctions.deduction).toBe(100);
  });
});

describe("memo compose + sign + verify", () => {
  it("round-trips: signature verifies, tampering fails", async () => {
    const key = generatePrivateKey();
    const signer = privateKeyToAccount(key).address;
    const memo = composeMemo({
      memoId: "test-memo",
      contract: CTX.address,
      chain: "base-sepolia",
      chainId: 84532,
      scored: { signals: [], score: 100, verdict: "LIST" },
      deterministic: {
        verified: true,
        exact_match: true,
        contract_name: "FiatToken",
        is_proxy: false,
        implementation: null,
        owner: null,
        paused: false,
        total_supply: 1000,
      },
      evidence: [],
      signer,
    });
    expect(memo.signature).toBeNull();
    const signed = await signMemo(memo, key);
    expect(signed.signature).toMatch(/^0x[0-9a-f]+$/);
    expect(await verifyMemoSignature(signed)).toBe(true);
    const tampered = { ...signed, score: 0 };
    expect(await verifyMemoSignature(tampered)).toBe(false);
  });
});
