# MintGuard Listings Desk

**Telegraph Hackathon Season II — Track: Apps & Agents — Mission 01 (Exchange: the autonomous listings desk).**

A listing decision, bought and signed. Paste a contract address; the desk runs MintGuard's deterministic checks for free, buys intelligence from Telegraph miners over the x402 payment rail (Base Sepolia, test USDC), and composes a signed listing risk memo with a cost line and a full audit trail (`receipt_hash` + `signal_hash` per call).

- **Live:** https://mintguard-listings-desk.vercel.app (deployed 15 Nov 2026; `/api/health` verified green, wallet configured)
- **Repo:** TBD (new public repo — creation is blocked by PAT scope; see [Status](#status))
- **Demo wallet:** testnet EOA `0xC2CcD790fDF5800E3285D9D7871fd999dDdF262a` (Base Sepolia only)
- **Cost:** $0 real money. Test USDC only — $0.01 per Telegraph call, typically 3 calls per memo ($0.03), capped at 6 calls ($0.06) and $1.00/day.

## How it works

1. **Deterministic backbone (free, runs first).** Source verification (Sourcify), proxy detection (EIP-1967), owner powers, pause state, total supply, and GoPlus token security (mainnet chains) — reused verbatim from the MintGuard vetting core. If this phase fails, no Telegraph call is bought.
2. **Purchased intelligence (parallel, $0.01 each).** Six Telegraph intents are attempted; each intent's live schema is fetched from the devnode and its parameters are filled from the contract context. Intents whose schemas need something the desk does not have are **skipped with the reason shown** — never faked:
   | Intent | What happens | Why |
   |---|---|---|
   | `SMART_CONTRACT_AUDIT_GENERAL` | Bought (free-form `query`, no input schema) | Audit question about the contract |
   | `CODE_REVIEW_GENERAL` | Bought when the source is verified (param `code` = link to the verified source) | Schema explicitly allows "a link to the change" |
   | `WASH_TRADING_DETECTION_GENERAL` | Bought (param `subject` = contract address) | Schema: "Token, pair, pool or address" |
   | `ONCHAIN_METRIC_VERIFY_GENERAL` | Skipped | Only serves ethereum/polygon/arbitrum **mainnets** — a reading for a testnet contract would come from the wrong chain |
   | `SANCTIONS_SCREENING_MATCH_GENERAL` | Skipped | Needs a person/entity **name**; the desk has only an address |
   | `SOCIAL_BOT_DETECTION_GENERAL` | Skipped | Needs a social **account/handle**; the desk has only an address |
3. **Listing score + signed memo.** Deterministic signals + conservative Telegraph interpretations (only unambiguous structured triggers deduct; raw/degraded miner output is evidence only, never scored). Verdicts: **LIST** (≥80), **LIST WITH CAUTION** (50–79), **REJECT** (<50 or a hard block). The memo is hashed (keccak256 of canonical JSON) and signed with EIP-191 `personal_sign` by the demo wallet; anyone can recompute the hash from the memo JSON and recover the signer.
4. **Audit trail.** Every purchased call records `receipt_hash`, `signal_hash`, miner name, latency, and cost. Verify any call: `GET https://devnode.telegraphprotocol.com/engine/v1/signal/{signal_hash}`.

### Scoring rules (conservative by design)

- Hard blocks (REJECT, score capped at 19): no code at the address, unverified source, paused contract, honeypot, buy/sell tax > 10%, a blocking Telegraph assessment (sanctions match).
- Deductions only from unambiguous structured triggers: wash-trading verdict (−40), likely wash trading (−25), code review "Request changes" (−25), social bot verdict (−15/−10).
- A listing needs no mint function — unlike the MintGuard mint scorer, "no mint function" is **neutral** here, not a deduction.
- Miner output is shown verbatim. Raw/unshaped results and failed field shaping are flagged DEGRADED and never hidden or scored.

## Run it locally

```bash
cd listings-desk
npm install
cp .env.example .env   # set TESTNET_PRIVATE_KEY (a TESTNET key only, never a mainnet key)
npm run dev            # serves public/ + /api via a local static server is NOT enough —
                       # use `vercel dev` for the full app, or run the API with:
npx tsx scripts/check.ts 0x036CbD53842c5426634e7929541eC2318f3dCF7e base-sepolia
```

`scripts/check.ts` runs the deterministic phase only — no Telegraph calls, no spend. It prints the listing score and verdict for one contract.

Full local run (API + UI):

```bash
npx vercel dev --listen 3000
# open http://localhost:3000, paste a contract, run the check
```

Environment variables:

| Variable | Required | Purpose |
|---|---|---|
| `TESTNET_PRIVATE_KEY` | Yes (for paid calls) | Testnet EOA key that signs x402 authorizations + memo signatures. Never a mainnet key. Never committed. |
| `TELEGRAPH_DAILY_CAP_USD` | No (default `1.00`) | Daily test-USDC spend cap for paid asks. |

## Deploy

```bash
npx vercel --prod   # or: vercel_api.py deploy <dir> --name mintguard-listings-desk --prod
# then set TESTNET_PRIVATE_KEY on the project (Vercel dashboard → Settings → Environment Variables)
curl https://<deployment>/api/health
```

## Architecture

```
public/index.html            One-page UI (Tailwind + Lucide, English-only, "How to use" dialog)
api/check.ts                 POST {address, chain?} → memo JSON (rate limit 5/hr/IP, daily cap guard)
api/health.ts                Liveness + config presence (never secret values)
lib/vetting/                 MintGuard deterministic core (reused verbatim — see below)
lib/vetting/adapters/        Chain adapters: bsc, arbitrum-sepolia, sepolia (new), base-sepolia (new)
lib/vetting/listing-input.ts Gathers listing input (no mint scorer)
lib/memo/listing.ts          Pure listing scorer (hard blocks, deductions, verdict)
lib/memo/compose.ts          Memo assembly, canonical hash, EIP-191 sign/verify
lib/telegraph/client.ts      x402 paid client (SDK reads the live 402 challenge; payTo never hardcoded)
lib/telegraph/intents.ts     Intent registry + schema-driven param filling + honest skips
lib/telegraph/signal.ts      Signal lookup + independent signal-hash re-derivation
lib/telegraph/interpret.ts   Conservative interpreter (verified field rules only)
lib/telegraph/caps.ts        Per-memo + daily spend caps
scripts/check.ts             Deterministic-only local check (no spend)
tests/                       vitest suites (memo scoring, intents, compose)
```

### Reused prior work (disclosure, per Rules §1)

The deterministic vetting core in `lib/vetting/` is reused **verbatim** from the author's own prior work: **MintGuard**, built for the NEAR Hackathon 2026 (MIT-licensed, github.com/Feymarl/MintGuard). The Telegraph adapter, listing scorer, memo composer, and this UI are new work built for the H2 event period (15 Nov – 1 Dec 2026). NEAR signing/MPC and the reputation ledger were intentionally left behind. The one change to the copied core: `verdict.ts` imports `getAdapter` from `./adapters/registry.js` instead of `./adapters/bsc.js`.

### Chains

| Chain | Key | Adapter | GoPlus |
|---|---|---|---|
| Base Sepolia | `base-sepolia` (84532) | new | not supported (testnet) |
| Ethereum Sepolia | `sepolia` (11155111) | new | not supported (testnet) |
| BSC | `bsc` (56) | verbatim | yes |
| Arbitrum Sepolia | `arbitrum-sepolia` (421614) | verbatim | not supported (testnet) |

x402 payments always settle on **Base Sepolia** (Circle test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`), regardless of the vetted contract's chain.

## Evidence

Live-call evidence (receipts, signal hashes, verified memos) is captured under `EVIDENCE/` as the demo runs. Every claim in the demo video traces to a real `receipt_hash`/`signal_hash` from the H2 event period.

## Status

- [x] Scaffold, deterministic backbone, listing scorer, memo composer, x402 client, intent registry
- [x] UI + screenshot QA at 390px and 1280px
- [x] Intent schemas pinned from the live devnode (15 Nov 2026); interpreter rules from verified fields only
- [x] First live paid calls + signal-hash verification: 2 full memos (Circle USDC Base Sepolia → CAUTION 75; Telegraph Diamond Sepolia → CAUTION 60) + 1 probe ask, 7 paid calls, $0.07 test USDC total, balance reconciled on-chain. Both memos' first signal hashes independently re-derived and node-verified (`EVIDENCE/`).
- [x] Vercel deployment + `TESTNET_PRIVATE_KEY` env (sensitive, all targets) + `/api/health` verified live
- [ ] End-to-end POST on the deployed URL from a live browser (VM egress hangs on `*.vercel.app` POSTs — the identical handler passed locally twice; needs one real-browser click-through)
- [ ] **BLOCKED:** new public repo creation — the GitHub PAT is scoped to 5 existing repos and cannot create one. Code is ready to push the moment a repo exists.
- [ ] Demo video (2–5 min), submission pack, growth posts

## Security notes

- Testnet only. The demo wallet holds test assets only; the key is read from an environment variable and never logged, printed, or committed.
- Miner output is untrusted text: the UI escapes all of it before rendering; the interpreter scores only verified structured fields.
- Rate limiting (5 checks/hour/IP) and spend caps ($0.06/memo, $1.00/day) bound abuse of the demo endpoint.
