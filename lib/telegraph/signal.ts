// Telegraph Listings Desk — signal verification (H2).
// Every paid call is recorded as a signal. GET /engine/v1/signal/{hash}
// returns the signal, the result behind it, and the payload the hash
// was computed over. The hash is keccak256 of `payload` written as
// compact JSON with keys sorted, wallet_address lowercased, and < > &
// escaped as \u003c \u003e \u0026 (Go-style HTML escaping — the docs'
// jq/sed recipe, https://anjoman.ai/docs/using/x402-inference
// "Verifying a call").
//
// Two levels of verification:
//  1. verifySignal(hash): ask the node; returns the recorded signal.
//  2. deriveSignalHash(payload): re-derive locally; equality with the
//     claimed hash proves the record without trusting the node.
// The docs note verification.verified is false for some failed
// requests, and those do not re-derive — the verifier reports that
// honestly instead of forcing a match.

import { keccak256, toHex } from "viem";
import { ENGINE_BASE } from "./client.js";

export interface SignalLookup {
  signal?: unknown;
  result?: unknown;
  payload?: Record<string, unknown>;
  verification?: { verified?: boolean; [k: string]: unknown };
  [k: string]: unknown;
}

export async function fetchSignal(signalHash: string): Promise<SignalLookup> {
  const res = await fetch(`${ENGINE_BASE}/v1/signal/${signalHash}`, {
    headers: { "User-Agent": "MintGuard-Listings-Desk/0.1" },
  });
  if (!res.ok) {
    throw new Error(`Signal lookup failed: HTTP ${res.status}`);
  }
  return (await res.json()) as SignalLookup;
}

/** Recursively sort object keys (jq -S semantics), arrays untouched. */
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Compact JSON with Go-style HTML escaping of <, > and &. */
export function canonicalSignalJson(payload: Record<string, unknown>): string {
  const lowered: Record<string, unknown> = { ...payload };
  if (typeof lowered.wallet_address === "string") {
    lowered.wallet_address = lowered.wallet_address.toLowerCase();
  }
  return JSON.stringify(sortKeysDeep(lowered))
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

/** Re-derive a signal hash from the payload the node returned. */
export function deriveSignalHash(payload: Record<string, unknown>): `0x${string}` {
  return keccak256(toHex(canonicalSignalJson(payload)));
}

export interface SignalVerification {
  hash: string;
  nodeVerified: boolean | null;
  rederivedHash: string | null;
  matches: boolean | null;
  lookup: SignalLookup;
}

/** Full verification: node lookup + independent re-derivation. */
export async function verifySignal(signalHash: string): Promise<SignalVerification> {
  const lookup = await fetchSignal(signalHash);
  const nodeVerified =
    typeof lookup.verification?.verified === "boolean" ? lookup.verification.verified : null;
  let rederivedHash: string | null = null;
  let matches: boolean | null = null;
  if (lookup.payload && typeof lookup.payload === "object") {
    rederivedHash = deriveSignalHash(lookup.payload as Record<string, unknown>);
    matches = rederivedHash.toLowerCase() === signalHash.toLowerCase();
  }
  return { hash: signalHash, nodeVerified, rederivedHash, matches, lookup };
}
