import { afterEach, describe, expect, it, vi } from "vitest";
import { giftIn, giftLink } from "./address";

const setWindow = (origin: string, hash = "") => {
  vi.stubGlobal("window", { location: { origin, hash } });
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("gift links", () => {
  it("keeps a Christmas card's hash and servers in the link's fragment and reads them back", () => {
    setWindow("https://chat.routstr.com");
    const seed = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const hash = "a".repeat(64);
    const link = giftLink({
      seed,
      mint: "https://mint.example/",
      memo: "Merry Christmas — Mira",
      card: { hash, servers: ["https://nostr.download", "https://blossom.ditto.pub"] },
    });
    expect(link.startsWith("https://chat.routstr.com/gift#")).toBe(true);
    // the fragment never goes to a server, and the card's pictures are named only by hash
    expect(new URL(link).hash).toContain(`c=${hash}`);

    setWindow("https://chat.routstr.com", new URL(link).hash);
    expect(giftIn()).toEqual({
      id: expect.any(String),
      seed,
      mint: "https://mint.example/",
      memo: "Merry Christmas — Mira",
      card: {
        hash,
        servers: ["https://nostr.download", "https://blossom.ditto.pub"],
      },
    });
  });

  it("leaves out a card hash that is not a sha256", () => {
    setWindow(
      "https://chat.routstr.com",
      "#s=AQIDBAUGBwg&m=mint.example&n=TWVycnk&c=not-a-hash"
    );
    expect(giftIn()).toEqual({
      id: "AQIDBAUGBwg",
      seed: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      mint: "https://mint.example",
      memo: "Merry",
    });
  });
});
