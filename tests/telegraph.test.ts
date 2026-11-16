import { describe, expect, it } from "vitest";
import { keccak256, toHex } from "viem";
import {
  canonicalSignalJson,
  deriveSignalHash,
  sortKeysDeep,
} from "../lib/telegraph/signal.js";
import { decodeChallenge } from "../lib/telegraph/client.js";

describe("signal hash derivation", () => {
  it("sorts keys recursively and compacts", () => {
    expect(JSON.stringify(sortKeysDeep({ b: 1, a: { d: 4, c: 3 } }))).toBe('{"a":{"c":3,"d":4},"b":1}');
  });

  it("lowercases wallet_address and escapes < > & Go-style", () => {
    const json = canonicalSignalJson({
      wallet_address: "0xABCDEF",
      note: "a<b>c&d",
    });
    expect(json).toBe('{"note":"a\\u003cb\\u003ec\\u0026d","wallet_address":"0xabcdef"}');
  });

  it("deriveSignalHash equals keccak256 of the canonical JSON", () => {
    const payload = { b: 2, a: 1, wallet_address: "0xABC" };
    expect(deriveSignalHash(payload)).toBe(keccak256(toHex(canonicalSignalJson(payload))));
  });
});

describe("402 challenge decoding", () => {
  it("decodes the docs' challenge shape", () => {
    const challenge = {
      x402Version: 2,
      error: "Payment required",
      accepts: [
        {
          scheme: "exact",
          network: "eip155:84532",
          asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
          amount: "10000",
          payTo: "0xC0A3FB6d3F1f4B54617d29ffbdA4663Af5F96e2e",
          maxTimeoutSeconds: 60,
          extra: { name: "USDC", version: "2" },
        },
      ],
    };
    const decoded = decodeChallenge(Buffer.from(JSON.stringify(challenge)).toString("base64"));
    expect(decoded.x402Version).toBe(2);
    expect(decoded.accepts[0].network).toBe("eip155:84532");
    expect(decoded.accepts[0].amount).toBe("10000");
  });
});
