// Telegraph Listings Desk — listing scorer (NEW code, H2).
// Pure + deterministic: a VettingInput (gathered by the verbatim
// MintGuard engine pieces) + Telegraph assessments in, a listing
// decision out. No network, no signing — unit-testable.
//
// This scorer deliberately DIVERGES from MintGuard's mint scorer
// (core/scoring.ts, kept verbatim but unused here): a listing
// candidate does not need a mint function, a price, or a quota.
// What it needs is diligence: verified source, no honeypot/tax trap,
// no hidden owner powers, no sanctions/wash-trading evidence.
//
// Hard blocks (verdict REJECT, score capped at 19):
//   - no contract code
//   - unverified source
//   - currently paused
//   - honeypot (token security)
//   - buy/sell tax > 10%
//   - a Telegraph assessment marked block (e.g. sanctions match)
// Everything else deducts points; score >= 80 -> LIST,
// 50-79 -> LIST WITH CAUTION, < 50 -> REJECT.

import type { Risk, VettingInput } from "../vetting/core/types.js";

export type ListingVerdict = "LIST" | "CAUTION" | "REJECT";

export interface ListingSignal extends Risk {
  /** Where the signal came from: local deterministic checks, or a
   *  purchased Telegraph intent. */
  source: "deterministic" | "telegraph";
  /** Live Telegraph intent id when source is "telegraph". */
  intent?: string;
}

/**
 * A normalized assessment of ONE purchased Telegraph intent, produced
 * by lib/telegraph/interpret.ts from the miner's raw result using the
 * intent's pinned response schema. The scorer trusts only this shape —
 * never raw miner text — so a malformed answer can degrade, never
 * silently flip, a verdict.
 */
export interface TelegraphAssessment {
  intent: string;
  /** Points to deduct (0 when the intent is clear/neutral). */
  deduction: number;
  /** True when the intent proves a listing-blocking fact. */
  block: boolean;
  /** One-line evidence summary for the memo. */
  message: string;
  code: string;
}

export interface ListingScore {
  signals: ListingSignal[];
  score: number;
  verdict: ListingVerdict;
}

const BLOCK_SCORE_CAP = 19;

function abiFunctionNames(abi: any[]): string[] {
  return (abi ?? [])
    .filter((e) => e?.type === "function" && typeof e.name === "string")
    .map((e) => e.name as string);
}

export function scoreListing(
  input: VettingInput,
  assessments: TelegraphAssessment[],
): ListingScore {
  const signals: ListingSignal[] = [];
  let score = 100;
  let hardBlock = false;

  const deduct = (
    pts: number,
    code: string,
    message: string,
    severity: Risk["severity"],
    source: ListingSignal["source"] = "deterministic",
    intent?: string,
  ) => {
    score -= pts;
    signals.push({ code, message, severity, source, intent });
  };
  const note = (code: string, message: string, severity: Risk["severity"] = "info") =>
    signals.push({ code, message, severity, source: "deterministic" });

  // --- 0. Is it even a contract? -----------------------------------------
  if (!input.chain.hasCode) {
    return {
      signals: [
        { code: "no_code", message: "Address has no contract code.", severity: "block", source: "deterministic" },
      ],
      score: 0,
      verdict: "REJECT",
    };
  }

  // --- 1. Verification ----------------------------------------------------
  if (!input.sourcify.verified) {
    hardBlock = true;
    deduct(100, "unverified", "Contract source is NOT verified on Sourcify or Blockscout — diligence is impossible.", "block");
  } else if (!input.sourcify.exactMatch) {
    deduct(10, "partial_match", "Source verified but only a partial match.", "warn");
  }

  // --- 2. Proxy -----------------------------------------------------------
  if (input.sourcify.isProxy || input.chain.implementationSlot) {
    deduct(
      5,
      "proxy",
      `EIP-1967 proxy — logic lives in implementation ${input.sourcify.implementation ?? input.chain.implementationSlot ?? "unknown"}. Vet the implementation too.`,
      "warn",
    );
  }

  // --- 3. Paused ----------------------------------------------------------
  if (input.chain.paused === true) {
    hardBlock = true;
    deduct(100, "paused", "Contract is currently paused — trading/minting is disabled.", "block");
  }

  // --- 4. ABI owner-power patterns ---------------------------------------
  const names = abiFunctionNames(input.sourcify.abi);
  const hasOwner = input.chain.owner !== null && input.chain.owner !== "0x0000000000000000000000000000000000000000";
  const hasMintFn = names.some((n) => /mint|claim/i.test(n) && !/^(set|get|is|free)/i.test(n));
  if (hasMintFn && hasOwner) {
    deduct(10, "owner_controlled_mint", "ABI exposes a mint/claim function while owner() is set — the owner can mint more supply.", "warn");
  }
  if (names.some((n) => /blacklist/i.test(n))) {
    deduct(10, "blacklist_functions", "ABI exposes blacklist functions — holders can be blocked from transferring.", "warn");
  }
  if (names.some((n) => /set(fee|tax|fees|taxes)/i.test(n))) {
    deduct(10, "mutable_fees", "ABI exposes fee/tax setters — trading costs can change after listing.", "warn");
  }
  if (names.some((n) => /^pause$/i.test(n) || /^unpause$/i.test(n)) && hasOwner) {
    deduct(5, "pausable_by_owner", "Contract is pausable by the owner — trading can be halted unilaterally.", "warn");
  }
  if (!hasOwner && input.sourcify.verified) {
    note("owner_renounced_or_none", "No live owner() — no single address holds owner powers.");
  }

  // --- 5. Mint simulation (optional listing signal) -----------------------
  if (input.simulation.fn && !input.simulation.ok) {
    deduct(
      15,
      "mint_simulation_revert",
      `eth_call simulation of ${input.simulation.fn} reverted: ${input.simulation.error ?? "unknown reason"}. The mint path is gated or closed.`,
      "warn",
    );
  }
  // No mint function at all: neutral for a listing decision (unlike the
  // mint scorer, which rejects NOT_MINT). A plain token lists fine.

  // --- 6. Token security ---------------------------------------------------
  const ts = input.tokenSecurity;
  if (ts) {
    if (ts.isHoneypot === true) {
      hardBlock = true;
      deduct(100, "honeypot", "Token-security provider flags this token as a honeypot.", "block");
    }
    const maxTax = Math.max(ts.buyTax ?? 0, ts.sellTax ?? 0);
    if (maxTax > 10) {
      hardBlock = true;
      deduct(100, "high_tax", `Token tax is ${maxTax}% (> 10%) — likely a fee trap.`, "block");
    } else if (maxTax > 5) {
      deduct(25, "elevated_tax", `Token tax is ${maxTax}% (> 5%).`, "warn");
    }
    if (ts.ownerRenounced === false) {
      deduct(5, "owner_not_renounced", "Token owner is not renounced.", "info");
    }
  }

  // --- 7. Purchased Telegraph intelligence --------------------------------
  for (const a of assessments) {
    if (a.block) hardBlock = true;
    deduct(a.deduction, a.code, a.message, a.block ? "block" : a.deduction > 0 ? "warn" : "info", "telegraph", a.intent);
  }

  // --- Final verdict ------------------------------------------------------
  score = Math.max(0, Math.min(100, score));
  let verdict: ListingVerdict;
  if (hardBlock) {
    verdict = "REJECT";
    score = Math.min(score, BLOCK_SCORE_CAP);
  } else if (score >= 80) {
    verdict = "LIST";
  } else if (score >= 50) {
    verdict = "CAUTION";
  } else {
    verdict = "REJECT";
  }
  return { signals, score, verdict };
}
