import { describe, expect, it } from "vitest";
import { heldSats, keyCredit } from "../held";
import { fakeKeys, tokenOf } from "./fakes";

describe("heldSats", () => {
  it("adds what the keys hold, X-Cashu tokens and refunds not taken in yet, in sats", async () => {
    const { keys } = fakeKeys();
    await keys.ready();
    const storage = keys.storage();
    expect(heldSats(storage)).toBe(0);

    storage.setApiKey("https://a.example/", "k1");
    storage.updateApiKeyBalance("https://a.example/", 120);
    storage.setCachedReceiveTokens([
      { token: "t1", amount: 30, unit: "sat", createdAt: 1 },
      { token: "t2", amount: 5000, unit: "msat", createdAt: 2 },
    ]);

    expect(heldSats(storage)).toBe(155);

    storage.addXcashuToken("https://a.example/", tokenOf(40));
    expect(heldSats(storage)).toBe(195);

    // a key the provider has not reported on yet holds the token it was made from
    const made = tokenOf(7);
    storage.setApiKey("https://b.example/", made);
    expect(heldSats(storage)).toBe(202);

    // the SDK's X-Cashu copy of that token while the key is being stored: counted once
    storage.addXcashuToken("https://b.example/", made);
    expect(heldSats(storage)).toBe(202);
  });

  it("counts a token in recovery once, and stops counting it as soon as it reaches the wallet", async () => {
    const { keys } = fakeKeys();
    await keys.ready();
    const storage = keys.storage();
    const baseUrl = "https://a.example/";
    const token = tokenOf(40);
    storage.setApiKey(baseUrl, token);
    storage.addXcashuToken(baseUrl, token);
    const refund = {
      token, amount: 40, unit: "sat" as const,
      cleanup: [{ mode: "apikeys" as const, baseUrl, token }],
    };
    storage.setCachedReceiveTokens([refund]);
    expect(heldSats(storage)).toBe(40);
    storage.setCachedReceiveTokens([{ ...refund, received: true }]);
    expect(heldSats(storage)).toBe(0);
  });

  it("counts legacy change instead of the original payment awaiting cleanup", async () => {
    const { keys } = fakeKeys();
    await keys.ready();
    const storage = keys.storage();
    const baseUrl = "https://a.example/";
    const token = tokenOf(40);
    storage.addXcashuToken(baseUrl, token);
    storage.setCachedReceiveTokens([{
      token: tokenOf(39), amount: 39, unit: "sat",
      cleanup: [{ mode: "xcashu", baseUrl, token }],
    }]);
    expect(heldSats(storage)).toBe(39);
  });

  it("does not add a settled top-up to the balance it already paid", async () => {
    const { keys } = fakeKeys();
    await keys.ready();
    const storage = keys.storage();
    const url = "https://a.example/";
    storage.setApiKey(url, "k1");
    storage.updateApiKeyBalance(url, 40);
    const token = tokenOf(30);
    storage.addXcashuToken(url, token);
    storage.setXcashuTopUpState!(url, token, "settled_cleanup_pending");
    expect(heldSats(storage)).toBe(40);
  });
});

describe("keyCredit", () => {
  it("is what each provider's key holds, nothing else held counts", async () => {
    const { keys } = fakeKeys();
    await keys.ready();
    const storage = keys.storage();
    expect(keyCredit(storage)).toEqual({});

    storage.setApiKey("https://a.example", "k1");
    storage.updateApiKeyBalance("https://a.example/", 120);
    storage.setApiKey("https://b.example/", tokenOf(7));
    // not spent by the next message: X-Cashu tokens and refunds waiting for the wallet
    storage.addXcashuToken("https://c.example/", tokenOf(40));
    storage.setCachedReceiveTokens([{ token: "t1", amount: 30, unit: "sat", createdAt: 1 }]);

    expect(keyCredit(storage)).toEqual({ "https://a.example/": 120, "https://b.example/": 7 });
    storage.markApiKeyRefundPending!("https://a.example/", "k1");
    expect(keyCredit(storage)).toEqual({ "https://b.example/": 7 });
  });
});
