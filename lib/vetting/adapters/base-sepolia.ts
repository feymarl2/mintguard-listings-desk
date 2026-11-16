// MintGuard — Base Sepolia adapter (chainId 84532).
// Telegraph Listings Desk addition (H2, Nov 2026): the PRIMARY payment
// rail (Base Sepolia x402, Circle test USDC) lives here, and the demo
// wallet holds Base Sepolia ETH + USDC. Same shape as the other
// adapters; zero core changes.
//
// GoPlus token_security does NOT cover testnets — handled by OMISSION
// (see sepolia.ts). Sourcify supports chain 84532. Blockscout fallback
// configured. RPC endpoints: Base's official endpoint first, then
// public fallbacks.

import type { ChainAdapter } from "../core/types.js";

export const baseSepoliaAdapter: ChainAdapter = {
  key: "base-sepolia",
  name: "Base Sepolia",
  chainId: 84532,
  rpcUrls: [
    "https://sepolia.base.org",
    "https://base-sepolia-rpc.publicnode.com",
    "https://base-sepolia.drpc.org",
  ],
  sourcifyChainId: 84532,
  blockscoutBaseUrl: "https://base-sepolia.blockscout.com/api/v2",
  // goplusChainId intentionally omitted: GoPlus does not support testnets.
};

export const BASE_SEPOLIA_KEY = "base-sepolia";
