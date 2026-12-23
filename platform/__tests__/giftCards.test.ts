import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { verifyEvent, type NostrEvent } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { derivePnsKeys, type PnsKeys } from "@/lib/pns";
import { createGiftCardStore } from "../giftCards";

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const A = "https://a.example";
const B = "https://b.example";

function fakeBlossom() {
  const blobs = new Map<string, Uint8Array>();
  const uploads: Array<{ server: string; auth: NostrEvent; body: Uint8Array }> = [];
  const refusing = new Set<string>();
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    if (init.method === "PUT") {
      if (refusing.has(url.origin)) return new Response("no", { status: 401 });
      const body = new Uint8Array(await new Response(init.body).arrayBuffer());
      const header = (init.headers as Record<string, string>).Authorization;
      const hash = bytesToHex(sha256(body));
      blobs.set(`${url.origin}/${hash}`, body);
      uploads.push({
        server: url.origin,
        auth: JSON.parse(atob(header.slice(6))),
        body,
      });
      return Response.json({ sha256: hash, url: `${url.origin}/${hash}` });
    }
    const body = blobs.get(`${url.origin}${url.pathname}`);
    return body ? new Response(body as BodyInit) : new Response("", { status: 404 });
  });
  return { fetch, uploads, refusing, blobs };
}

let blossom: ReturnType<typeof fakeBlossom>;
let keys: PnsKeys;
let key: Uint8Array;
const store = () =>
  createGiftCardStore({
    authKey: async () => keys,
    settings: { getItem: (name) => (name === "blossomServers" ? JSON.stringify([A, B]) : null) },
  });

beforeEach(() => {
  blossom = fakeBlossom();
  vi.stubGlobal("fetch", blossom.fetch);
  keys = derivePnsKeys(randomBytes(32));
  key = new Uint8Array(randomBytes(32));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GiftCardStore", () => {
  it("uploads a card encrypted with its key, signed by the account, and opens it from the link", async () => {
    const made = await store().put(PNG, key);

    expect(made).toEqual({
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      servers: [A, B],
    });
    for (const { auth, body } of blossom.uploads) {
      expect(verifyEvent(auth)).toBe(true);
      expect(auth).toMatchObject({ kind: 24242, pubkey: keys.pnsKeypair.pubKey });
      expect(auth.tags).toContainEqual(["x", made.hash]);
      // the Blossom server holds ciphertext, not the picture's base64
      expect(new TextDecoder().decode(body)).not.toContain("iVBORw0KGgo");
    }
    expect(await store().get(made, key)).toBe(PNG);
    // another key cannot open it
    expect(await store().get(made, new Uint8Array(randomBytes(32)))).toBeUndefined();
  });

  it("tries the next server when the first does not hold the card", async () => {
    const made = await store().put(PNG, key);
    blossom.blobs.delete(`${A}/${made.hash}`);

    expect(await store().get(made, key)).toBe(PNG);
  });

  it("keeps the card when only some Blossom servers take it, and fails when none do", async () => {
    blossom.refusing.add(B);
    expect(await store().put(PNG, key)).toEqual({
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      servers: [A],
    });

    blossom.refusing.add(A);
    await expect(store().put(PNG, key)).rejects.toThrow();
  });
});
