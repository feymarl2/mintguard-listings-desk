import { describe, expect, it } from "vitest";
import { scoreListing } from "../lib/memo/listing.js";
import type { VettingInput } from "../lib/vetting/core/types.js";

function baseInput(overrides: Partial<VettingInput> = {}): VettingInput {
  return {
    contract: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    sourcify: { verified: true, exactMatch: true, contractName: "FiatToken", abi: [] },
    chain: {
      hasCode: true,
      totalMinted: null,
      totalSupply: 1000,
      maxSupply: null,
      remaining: null,
      mintPriceWei: null,
      paused: false,
      owner: null,
      implementationSlot: null,
    },
    tokenSecurity: null,
    simulation: { ok: false, error: "no mint/claim function in ABI", fn: null },
    ...overrides,
  };
}

describe("scoreListing", () => {
  it("lists a clean verified contract with no mint function (unlike the mint scorer)", () => {
    const out = scoreListing(baseInput(), []);
    expect(out.verdict).toBe("LIST");
    expect(out.score).toBe(100);
  });

  it("rejects an address with no code", () => {
    const out = scoreListing(baseInput({ chain: { ...baseInput().chain, hasCode: false } }), []);
    expect(out.verdict).toBe("REJECT");
    expect(out.score).toBe(0);
    expect(out.signals[0].code).toBe("no_code");
  });

  it("hard-blocks unverified source", () => {
    const out = scoreListing(
      baseInput({ sourcify: { verified: false, exactMatch: false, contractName: null, abi: [] } }),
      [],
    );
    expect(out.verdict).toBe("REJECT");
    expect(out.score).toBeLessThanOrEqual(19);
  });

  it("deducts for partial match + proxy but still lists", () => {
    const out = scoreListing(
      baseInput({
        sourcify: { verified: true, exactMatch: false, contractName: "Diamond", abi: [], isProxy: true, implementation: null },
      }),
      [],
    );
    expect(out.verdict).toBe("LIST");
    expect(out.score).toBe(85);
  });

  it("hard-blocks a paused contract", () => {
    const out = scoreListing(baseInput({ chain: { ...baseInput().chain, paused: true } }), []);
    expect(out.verdict).toBe("REJECT");
  });

  it("hard-blocks honeypot and >10% tax", () => {
    const honey = scoreListing(
      baseInput({ tokenSecurity: { isHoneypot: true, buyTax: 0, sellTax: 0, ownerRenounced: true } }),
      [],
    );
    expect(honey.verdict).toBe("REJECT");
    const tax = scoreListing(
      baseInput({ tokenSecurity: { isHoneypot: false, buyTax: 12, sellTax: 0, ownerRenounced: true } }),
      [],
    );
    expect(tax.verdict).toBe("REJECT");
  });

  it("flags owner-controlled mint + blacklist + mutable fees from the ABI", () => {
    const abi = [
      { type: "function", name: "mint", inputs: [] },
      { type: "function", name: "setBlacklisted", inputs: [] },
      { type: "function", name: "setFee", inputs: [] },
    ];
    const out = scoreListing(
      baseInput({
        sourcify: { verified: true, exactMatch: true, contractName: "Trap", abi },
        chain: { ...baseInput().chain, owner: "0x0000000000000000000000000000000000000001" },
      }),
      [],
    );
    expect(out.score).toBe(70);
    expect(out.verdict).toBe("CAUTION");
    expect(out.signals.map((s) => s.code)).toContain("owner_controlled_mint");
    expect(out.signals.map((s) => s.code)).toContain("blacklist_functions");
    expect(out.signals.map((s) => s.code)).toContain("mutable_fees");
  });

  it("a blocking Telegraph assessment rejects", () => {
    const out = scoreListing(baseInput(), [
      {
        intent: "SANCTIONS_SCREENING_MATCH_GENERAL",
        deduction: 100,
        block: true,
        message: "Sanctions match.",
        code: "sanctions_match",
      },
    ]);
    expect(out.verdict).toBe("REJECT");
    expect(out.signals.some((s) => s.source === "telegraph")).toBe(true);
  });

  it("a failed mint simulation deducts but does not reject", () => {
    const out = scoreListing(
      baseInput({ simulation: { ok: false, error: "gated", fn: "mint(uint256)" } }),
      [],
    );
    expect(out.score).toBe(85);
    expect(out.verdict).toBe("LIST");
  });
});
