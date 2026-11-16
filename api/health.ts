// Telegraph Listings Desk — GET /api/health
// Liveness + configuration presence. Never exposes secrets: only
// whether the demo wallet key is configured, never its value.

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { DESK_INTENTS } from "../lib/telegraph/intents.js";
import { spentTodayUsd, dailyCapUsd } from "../lib/telegraph/caps.js";
import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC } from "../lib/telegraph/client.js";

export default function handler(_req: VercelRequest, res: VercelResponse): void {
  res.status(200).json({
    ok: true,
    service: "mintguard-listings-desk",
    track: "Telegraph Hackathon Season II — Apps & Agents, Mission 01",
    rail: { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC, price_per_call_usd: 0.01 },
    intents: [...DESK_INTENTS],
    wallet_configured: Boolean(process.env.TESTNET_PRIVATE_KEY),
    spent_today_usd: spentTodayUsd(),
    daily_cap_usd: dailyCapUsd(),
  });
}
