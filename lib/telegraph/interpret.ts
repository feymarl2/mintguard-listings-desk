// Telegraph Listings Desk — intent result interpreter (H2).
// Turns ONE purchased intent response into a TelegraphAssessment the
// listing scorer can trust. Conservative by design:
//
//  - Raw/unshaped results are EVIDENCE ONLY (deduction 0, never block).
//    The docs warn a shaped result is not independent verification;
//    a raw one is even less.
//  - A shaped result whose fields are all missing/rejected/unavailable
//    is DEGRADED evidence (deduction 0).
//  - Deductions come ONLY from per-intent rules over KNOWN structured
//    fields (see RULES, pinned to the response schemas fetched at
//    build time in ../intent-schemas/). No keyword scanning of miner
//    prose — prose is displayed verbatim in the memo, never scored.
//
// RULES is populated from the pinned schemas. An intent with no rule
// contributes evidence with deduction 0: the deterministic checks
// carry the verdict, and the memo shows exactly what was bought.

import type { AskResponse } from "./client.js";
import type { TelegraphAssessment } from "../memo/listing.js";

type RuleFn = (result: Record<string, unknown>) => TelegraphAssessment | null;

function rule(
  intent: string,
  code: string,
  check: RuleFn,
): { intent: string; code: string; check: RuleFn } {
  return { intent, code, check };
}

/**
 * Per-intent structured-field rules, pinned to the live response
 * schemas fetched 15 Nov 2026 (see ../intent-schemas/*.json). Each
 * rule returns an assessment when its trigger field matches, else
 * null. Deductions stay conservative: a shaped miner answer is
 * evidence, not independent verification (per the docs), so only
 * unambiguous triggers deduct, and only SANCTIONS_MATCH blocks.
 *
 * Field map (verified):
 *  - CODE_REVIEW_GENERAL: verdict enum [Approve, Request changes,
 *    Comment]; findings list; summary string.
 *  - WASH_TRADING_DETECTION_GENERAL: verdict enum [wash_trading,
 *    likely_wash_trading, inconclusive, organic]; wash_volume_pct.
 *  - SANCTIONS_SCREENING_MATCH_GENERAL: matched bool; matches list;
 *    match_score number. (Params unfillable from an address today —
 *    rule kept for completeness.)
 *  - SOCIAL_BOT_DETECTION_GENERAL: verdict enum [bot, likely_bot,
 *    inconclusive, likely_human, human]; bot_score. (Params
 *    unfillable today — rule kept for completeness.)
 *  - ONCHAIN_METRIC_VERIFY_GENERAL: balance_gwei / tx_count — pure
 *    verification data, no risk rule by design.
 *  - SMART_CONTRACT_AUDIT_GENERAL: no response format — always raw,
 *    evidence only.
 */
const RULES: Array<{ intent: string; code: string; check: RuleFn }> = [
  rule("CODE_REVIEW_GENERAL", "code_review_changes", (r) => {
    if (r.verdict !== "Request changes") return null;
    const n = Array.isArray(r.findings) ? r.findings.length : 0;
    return {
      intent: "CODE_REVIEW_GENERAL",
      deduction: 25,
      block: false,
      message: `Code review verdict: Request changes (${n} finding${n === 1 ? "" : "s"}).`,
      code: "code_review_changes",
    };
  }),
  rule("WASH_TRADING_DETECTION_GENERAL", "wash_trading", (r) => {
    const pct = typeof r.wash_volume_pct === "number" ? ` Wash volume ${r.wash_volume_pct}%.` : "";
    if (r.verdict === "wash_trading") {
      return {
        intent: "WASH_TRADING_DETECTION_GENERAL",
        deduction: 40,
        block: false,
        message: `Wash-trading verdict: wash_trading.${pct}`,
        code: "wash_trading",
      };
    }
    if (r.verdict === "likely_wash_trading") {
      return {
        intent: "WASH_TRADING_DETECTION_GENERAL",
        deduction: 25,
        block: false,
        message: `Wash-trading verdict: likely_wash_trading.${pct}`,
        code: "likely_wash_trading",
      };
    }
    return null;
  }),
  rule("SANCTIONS_SCREENING_MATCH_GENERAL", "sanctions_match", (r) => {
    if (r.matched !== true) return null;
    const n = Array.isArray(r.matches) ? r.matches.length : 0;
    return {
      intent: "SANCTIONS_SCREENING_MATCH_GENERAL",
      deduction: 100,
      block: true,
      message: `Sanctions screening MATCHED (${n} match${n === 1 ? "" : "es"}). Listing blocked.`,
      code: "sanctions_match",
    };
  }),
  rule("SOCIAL_BOT_DETECTION_GENERAL", "social_bot", (r) => {
    const score = typeof r.bot_score === "number" ? ` Bot score ${r.bot_score}.` : "";
    if (r.verdict === "bot") {
      return {
        intent: "SOCIAL_BOT_DETECTION_GENERAL",
        deduction: 15,
        block: false,
        message: `Social verdict: bot.${score}`,
        code: "social_bot",
      };
    }
    if (r.verdict === "likely_bot") {
      return {
        intent: "SOCIAL_BOT_DETECTION_GENERAL",
        deduction: 10,
        block: false,
        message: `Social verdict: likely_bot.${score}`,
        code: "social_likely_bot",
      };
    }
    return null;
  }),
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** All shaped fields unusable? Then the answer is degraded evidence. */
function allFieldsUnusable(res: AskResponse): boolean {
  const status = res.field_status;
  if (!status) return false;
  const values = Object.values(status);
  return values.length > 0 && values.every((v) => v === "missing" || v === "rejected" || v === "unavailable");
}

export function interpretIntent(intent: string, res: AskResponse): TelegraphAssessment {
  const base = { intent, deduction: 0, block: false };
  if (res.result_shape === "raw") {
    return {
      ...base,
      code: "raw_result",
      message: `Miner returned raw/unshaped output (${res.shape_error ?? "no shape"}). Shown as evidence; not scored.`,
    };
  }
  if (allFieldsUnusable(res)) {
    return {
      ...base,
      code: "degraded_fields",
      message: "All shaped fields are missing/rejected/unavailable. Shown as evidence; not scored.",
    };
  }
  if (isRecord(res.result)) {
    for (const r of RULES) {
      if (r.intent !== intent) continue;
      const hit = r.check(res.result);
      if (hit) return hit;
    }
  }
  return {
    ...base,
    code: "evidence_only",
    message: "Shaped result recorded as evidence; no structured risk trigger matched.",
  };
}
