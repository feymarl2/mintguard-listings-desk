// Telegraph Listings Desk — deterministic input gatherer.
// Reuses the verbatim MintGuard engine pieces (Sourcify fetch,
// readChainSnapshot, token security, mint simulation) but does NOT run
// the mint-focused scorer: a listing candidate is not required to be a
// mint contract. The gathered VettingInput feeds the listing scorer
// (lib/memo/listing.ts) instead. Read-only: eth_call / getCode /
// getStorage / HTTP GET. Never sends a transaction.

import { ethers } from "ethers";
import type {
  ChainAdapter,
  ChainReadSnapshot,
  SourcifyResult,
  TokenSecurity,
  VettingInput,
} from "./core/types.js";
import { readChainSnapshot } from "./core/engine.js";
import { simulateMintAt } from "./core/simulate.js";
import { EIP1967_IMPLEMENTATION_SLOT } from "./core/selectors.js";

export interface ListingDeps {
  fetchSourcify: (sourcifyChainId: number, address: string) => Promise<SourcifyResult>;
  buildProvider: (adapter: ChainAdapter) => ethers.Provider;
}

export async function gatherListingInput(
  adapter: ChainAdapter,
  contract: string,
  deps: ListingDeps,
): Promise<{ input: VettingInput; adapter: ChainAdapter }> {
  const address = ethers.getAddress(contract);
  const provider = deps.buildProvider(adapter);

  const sourcify = await deps.fetchSourcify(adapter.sourcifyChainId, address);
  // Proxy detection: Sourcify/Blockscout flag, else the EIP-1967 slot.
  if (!sourcify.isProxy) {
    const probe = await provider
      .getStorage(address, EIP1967_IMPLEMENTATION_SLOT)
      .catch(() => ethers.ZeroHash);
    if (probe && probe !== ethers.ZeroHash) {
      sourcify.isProxy = true;
      sourcify.implementation = ethers.getAddress("0x" + probe.slice(-40));
    }
  }

  const chain: ChainReadSnapshot = await readChainSnapshot(provider, address);

  let tokenSecurity: TokenSecurity | null = null;
  if (adapter.getTokenSecurity) {
    tokenSecurity = await adapter.getTokenSecurity(address).catch(() => null);
  }

  // Mint simulation is an OPTIONAL listing signal: it only runs when the
  // ABI exposes a mint/claim candidate, and a missing candidate is
  // neutral (not a rejection) for a listing decision.
  const simulation = await simulateMintAt(provider, address, sourcify.abi);

  const input: VettingInput = { contract: address, sourcify, chain, tokenSecurity, simulation };
  return { input, adapter };
}
