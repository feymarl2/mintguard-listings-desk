// Adapter registry for the Telegraph Listings Desk.
// The verbatim MintGuard registry lives in bsc.ts (ADAPTERS + getAdapter
// for bsc, bsc-testnet, arbitrum, arbitrum-sepolia, robinhood,
// robinhood-testnet). This module EXTENDS it with the two H2 chains
// (sepolia, base-sepolia) without editing the copied file — the only
// change to the copied code is verdict.ts importing getAdapter from
// here instead of ./adapters/bsc.js (one line, documented in README).

import type { ChainAdapter } from "../core/types.js";
import { ADAPTERS as BASE_ADAPTERS } from "./bsc.js";
import { sepoliaAdapter } from "./sepolia.js";
import { baseSepoliaAdapter } from "./base-sepolia.js";

export const ADAPTERS: Record<string, ChainAdapter> = {
  ...BASE_ADAPTERS,
  sepolia: sepoliaAdapter,
  "base-sepolia": baseSepoliaAdapter,
};

/** Chains offered in the Listings Desk UI (testnets first). */
export const DESK_CHAINS: ChainAdapter[] = [baseSepoliaAdapter, sepoliaAdapter];

export function getAdapter(chainKey: string): ChainAdapter {
  const adapter = ADAPTERS[chainKey.toLowerCase()];
  if (!adapter) {
    throw new Error(
      `Unknown chain "${chainKey}". Available: ${Object.keys(ADAPTERS).join(", ")}.`,
    );
  }
  return adapter;
}
