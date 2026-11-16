// Local check: deterministic listing vetting only (no Telegraph calls,
// no spending). Usage: npm run check -- <address> [chain]
// e.g. npm run check -- 0x036CbD53842c5426634e7929541eC2318f3dCF7e base-sepolia

import { getAdapter } from "../lib/vetting/adapters/registry.js";
import { createSourceFetcher } from "../lib/vetting/verdict.js";
import { buildLiveProvider } from "../lib/vetting/rpc.js";
import { gatherListingInput } from "../lib/vetting/listing-input.js";
import { scoreListing } from "../lib/memo/listing.js";

const address = process.argv[2];
const chainKey = process.argv[3] ?? "base-sepolia";
if (!address) {
  console.error("usage: npm run check -- <address> [chain]");
  process.exit(1);
}

const adapter = getAdapter(chainKey);
const provider = await buildLiveProvider(adapter);
const { input } = await gatherListingInput(
  adapter,
  address,
  { fetchSourcify: createSourceFetcher(adapter), buildProvider: () => provider },
);
const scored = scoreListing(input, []);
console.log(JSON.stringify({ chain: adapter.key, chainId: adapter.chainId, input: {
  contract: input.contract,
  verified: input.sourcify.verified,
  exactMatch: input.sourcify.exactMatch,
  contractName: input.sourcify.contractName,
  abiFunctions: input.sourcify.abi.length,
  hasCode: input.chain.hasCode,
  owner: input.chain.owner,
  paused: input.chain.paused,
  totalSupply: input.chain.totalSupply,
  implementationSlot: input.chain.implementationSlot,
  simulation: input.simulation,
  tokenSecurity: input.tokenSecurity,
}, scored }, null, 2));
