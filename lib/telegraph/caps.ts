// Telegraph Listings Desk — spending caps (H2, Rules §5 safe handling).
// Three layers:
//  1. Per-payment: the x402 SDK's spendControls (maxAmountPerPayment
//     $0.10) — enforced by the SDK, not by us.
//  2. Per-memo: MAX_INTENTS_PER_MEMO (6) × $0.01 ≈ $0.06 ceiling.
//  3. Daily: DAILY_CAP_USD in test USDC, tracked in-process. Serverless
//     instances are ephemeral, so this is a best-effort guard, not an
//     accounting ledger — the real backstops are layers 1–2 plus the
//     wallet holding only test funds. Documented honestly in README.
//
// Rate limiting (per-IP, in-memory) lives in the API route.

export const MAX_INTENTS_PER_MEMO = 6;
/** Expected $0.01/call; the challenge amount is authoritative and the
 *  SDK refuses anything above maxAmountPerPayment ($0.10). */
export const EXPECTED_COST_PER_CALL_USD = 0.01;
export const DEFAULT_DAILY_CAP_USD = 1.0;

export function dailyCapUsd(): number {
  const raw = process.env.TELEGRAPH_DAILY_CAP_USD;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_DAILY_CAP_USD;
}

interface DaySpend {
  day: string;
  totalUsd: number;
}

let daySpend: DaySpend | null = null;

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Record a settled call cost. Returns the new day total. */
export function recordSpend(costUsd: number): number {
  const day = todayKey();
  if (!daySpend || daySpend.day !== day) daySpend = { day, totalUsd: 0 };
  daySpend.totalUsd += costUsd;
  return daySpend.totalUsd;
}

export function spentTodayUsd(): number {
  const day = todayKey();
  if (!daySpend || daySpend.day !== day) return 0;
  return daySpend.totalUsd;
}

/** True when another memo of `intents` calls fits under the daily cap. */
export function fitsDailyCap(intents: number): boolean {
  return spentTodayUsd() + intents * EXPECTED_COST_PER_CALL_USD <= dailyCapUsd();
}

/** Resettable for tests. */
export function __resetSpendForTests(): void {
  daySpend = null;
}
