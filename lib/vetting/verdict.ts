// MintGuard — Vetting entry point.
// vetContract(address, { chain, walletAddress }) vets one contract through
// the chain adapter (default: BSC) and returns the JSON verdict.
// Read-only: only eth_call / getCode / getStorage / HTTP GET. Never sends
// a transaction.

import type { ChainAdapter, SourcifyResult, VettingVerdict } from "./core/types.js";
import { vetContractWithAdapter } from "./core/engine.js";
import { fetchSourcify } from "./sourcify.js";
import { fetchBlockscout } from "./blockscout.js";
import { buildLiveProvider } from "./rpc.js";
import { getAdapter } from "./adapters/registry.js"; // H2: registry extends the verbatim bsc.ts registry with sepolia + base-sepolia (see adapters/registry.ts).

export interface VetOptions {
  /** Chain key, e.g. "bsc". Default "bsc". */
  chain?: string;
  /** Wallet the mint would be simulated from. Optional. */
  walletAddress?: string;
}

/**
 * Source fetcher for one adapter: Sourcify first; when Sourcify has no
 * record (404 → verified:false) and the adapter carries a
 * blockscoutBaseUrl, ask Blockscout before concluding unverified.
 * Sourcify coverage is partial on some chains (e.g. Robinhood): a
 * contract verified only through Blockscout's own verifier 404s on
 * Sourcify and would otherwise false-BLOCK. A Blockscout error
 * propagates instead of silently returning unverified — failing loudly
 * beats a false BLOCK. The (chainId, address) shape matches
 * EngineDeps.fetchSourcify; chainId is ignored for Blockscout.
 */
export function createSourceFetcher(
  adapter: ChainAdapter,
): (sourcifyChainId: number, address: string) => Promise<SourcifyResult> {
  return async (sourcifyChainId: number, address: string): Promise<SourcifyResult> => {
    let sourcify: SourcifyResult;
    try {
      sourcify = await fetchSourcify(sourcifyChainId, address);
    } catch (err) {
      // Sourcify unreachable: try the Blockscout fallback when configured,
      // otherwise surface the original error.
      if (!adapter.blockscoutBaseUrl) throw err;
      return fetchBlockscout(adapter.blockscoutBaseUrl, address);
    }
    if (sourcify.verified || !adapter.blockscoutBaseUrl) return sourcify;
    return fetchBlockscout(adapter.blockscoutBaseUrl, address);
  };
}

export async function vetContract(
  address: string,
  opts: VetOptions = {},
): Promise<VettingVerdict> {
  const adapter = getAdapter(opts.chain ?? "bsc");
  const provider = await buildLiveProvider(adapter);
  return vetContractWithAdapter(
    adapter,
    address,
    { fetchSourcify: createSourceFetcher(adapter), buildProvider: () => provider },
    opts.walletAddress,
  );
}

export { getAdapter };
