import { randomBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { cardKey } from "../card";

describe("cardKey", () => {
  it("derives the same 32-byte key from a gift seed every time, and a different one for another gift", () => {
    const seed = randomBytes(16);
    const key = cardKey(seed);
    expect(key).toHaveLength(32);
    expect(cardKey(new Uint8Array(seed))).toEqual(key);
    expect(cardKey(randomBytes(16))).not.toEqual(key);
    // the seed itself is not used as the key
    expect(key).not.toEqual(seed);
  });
});
