import { cardKey } from "@/features/wallet/card";
import type { GiftCards } from "@/features/wallet/ports";
import type { PnsKeys } from "@/lib/pns";
import { createGiftCardStore } from "@/platform/giftCards";
import { activeHistory } from "./nostr";

/* A gift's card: encrypted with a key made from its seed, uploaded to Blossom under the active
   account's history key. Reading a card needs no account at all (the link has the seed). */

const browser = typeof window !== "undefined";
const settings: Pick<Storage, "getItem"> = browser
  ? window.localStorage
  : { getItem: () => null };

const WAIT_KEYS_MS = 20_000;

function waitForKeys(signal?: AbortSignal): Promise<PnsKeys> {
  const history = activeHistory.get();
  if (!history) return Promise.reject(new Error("Sign in to send a gift card."));
  const ready = history.writingKeys();
  if (ready) return Promise.resolve(ready);
  return new Promise<PnsKeys>((resolve, reject) => {
    let off = () => {};
    const finish = (error?: Error, keys?: PnsKeys) => {
      clearTimeout(timer);
      off();
      signal?.removeEventListener("abort", cancel);
      if (keys) resolve(keys);
      else reject(error ?? new Error("Your account's keys are not ready yet."));
    };
    const cancel = () =>
      finish(new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(
      () =>
        finish(
          new Error(
            "Your account's keys are not ready yet. Try again in a moment."
          )
        ),
      WAIT_KEYS_MS
    );
    if (signal?.aborted) return cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    off = history.subscribe(() => {
      const keys = history.writingKeys();
      if (keys) finish(undefined, keys);
    });
    // changed between the read above and the subscription
    const late = history.writingKeys();
    if (late) finish(undefined, late);
  });
}

const store = createGiftCardStore({ authKey: waitForKeys, settings });

export const giftCards: GiftCards = {
  upload: (dataUrl, seed, signal) => store.put(dataUrl, cardKey(seed), signal),
  download: (card, seed, signal) =>
    store.get(card, cardKey(seed), signal),
};
