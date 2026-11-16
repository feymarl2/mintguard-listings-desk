// MintGuard — Ethereum Sepolia adapter (chainId 11155111).
// Telegraph Listings Desk addition (H2, Nov 2026): the escrow rail and
// one x402 rail live on Ethereum Sepolia, and listing candidates may be
// deployed here. Same shape as the other adapters; zero core changes.
//
// GoPlus token_security does NOT cover testnets (verified pattern on
// arbitrum-sepolia: chain unsupported). Handled by OMISSION, exactly
// like the other testnet adapters: goplusChainId unset, no
// getTokenSecurity — the engine treats token security as "no signal".
// Sourcify supports chain 11155111. Blockscout fallback configured.

import type { ChainAdapter } from "../core/types.js";

export const sepoliaAdapter: ChainAdapter = {
  key: "sepolia",
  name: "Ethereum Sepolia",
  chainId: 11155111,
  rpcUrls: [
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://rpc.sepolia.org",
    "https://sepolia.drpc.org",
  ],
  sourcifyChainId: 11155111,
  blockscoutBaseUrl: "https://eth-sepolia.blockscout.com/api/v2",
  // goplusChainId intentionally omitted: GoPlus does not support testnets.
};

export const SEPOLIA_KEY = "sepolia";
