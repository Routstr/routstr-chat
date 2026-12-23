import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { finalizeEvent } from "nostr-tools";
import type { GiftCardRef } from "@/features/wallet/ports";
import type { PnsKeys } from "@/lib/pns";
import { decryptBlob, encryptBlob } from "@/utils/blobEncryption";

/* Gift cards: a picture encrypted with the key derived from the gift's seed and uploaded to
   Blossom. The account's history key signs the upload (Blossom's kind 24242), never encrypts
   the card: the recipient has only the seed in the link. */

const SERVERS = "blossomServers";
const DEFAULT_SERVERS = ["https://nostr.download", "https://blossom.ditto.pub"];
const UPLOAD_WAIT_MS = 30_000;
const DOWNLOAD_WAIT_MS = 20_000;

const trim = (server: string) => server.replace(/\/$/, "");

function toDataUrl(bytes: Uint8Array, type: string): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:${type};base64,${btoa(binary)}`;
}

function fromDataUrl(url: string): { bytes: Uint8Array; type: string } {
  const [head, data, ...rest] = url.split(",");
  if (!/^data:image\/[a-z0-9.+-]+;base64$/i.test(head) || !data || rest.length) {
    throw new Error("The card is not a picture.");
  }
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, type: head.slice(5).replace(/;base64$/, "") };
}

/** A controller that stops at the caller's signal, or after `ms`. */
function stopAfter(signal: AbortSignal | undefined, ms: number) {
  const stop = new AbortController();
  const end = () => stop.abort();
  const timer = setTimeout(end, ms);
  if (signal?.aborted) end();
  else signal?.addEventListener("abort", end, { once: true });
  return {
    signal: stop.signal,
    timedOut: () => !signal?.aborted && stop.signal.aborted,
    done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
    },
  };
}

export interface GiftCardStore {
  put(
    dataUrl: string,
    key: Uint8Array,
    signal?: AbortSignal
  ): Promise<{ hash: string; servers: string[] }>;
  get(
    card: GiftCardRef,
    key: Uint8Array,
    signal?: AbortSignal
  ): Promise<string | undefined>;
}

export function createGiftCardStore(deps: {
  /** The account's history key, to sign the Blossom upload. */
  authKey(signal?: AbortSignal): Promise<PnsKeys>;
  settings: Pick<Storage, "getItem">;
}): GiftCardStore {
  const servers = (): string[] => {
    try {
      const listed: unknown = JSON.parse(deps.settings.getItem(SERVERS) ?? "null");
      if (Array.isArray(listed) && listed.every((s) => typeof s === "string")) {
        const clean = listed.map(trim).filter(Boolean);
        if (clean.length) return clean;
      }
    } catch {
      // the defaults
    }
    return DEFAULT_SERVERS;
  };

  return {
    async put(dataUrl, key, signal) {
      const { bytes, type } = fromDataUrl(dataUrl);
      const keys = await deps.authKey(signal);
      const blob = encryptBlob(bytes, type, key);
      const hash = bytesToHex(sha256(blob));
      const now = Math.floor(Date.now() / 1000);
      const auth = finalizeEvent(
        {
          kind: 24242,
          created_at: now,
          tags: [
            ["t", "upload"],
            ["expiration", String(now + 3600)],
            ["x", hash],
          ],
          content: `Authorize upload for ${hash}`,
        },
        keys.pnsKeypair.privKey
      );
      const wait = stopAfter(signal, UPLOAD_WAIT_MS);
      try {
        const results = await Promise.allSettled(
          servers().map(async (server) => {
            const response = await fetch(`${server}/upload`, {
              method: "PUT",
              headers: {
                "Content-Type": "application/octet-stream",
                Authorization: `Nostr ${btoa(JSON.stringify(auth))}`,
              },
              body: blob as BodyInit,
              signal: wait.signal,
            });
            if (!response.ok) {
              const reason =
                response.headers.get("X-Reason") ||
                (await response.text().catch(() => ""));
              throw new Error(
                `${server} answered ${response.status} ${reason.slice(0, 200)}`
              );
            }
            return server;
          })
        );
        const took = results.flatMap((r) =>
          r.status === "fulfilled" ? [r.value] : []
        );
        if (!took.length) {
          const why = results.find((r) => r.status === "rejected");
          throw new Error(
            wait.timedOut()
              ? "The card upload took too long."
              : why && why.status === "rejected"
                ? String(why.reason)
                : "No Blossom server took the card."
          );
        }
        return { hash, servers: took };
      } finally {
        wait.done();
      }
    },

    async get(card, key, signal) {
      if (!card.hash) return undefined;
      const wait = stopAfter(signal, DOWNLOAD_WAIT_MS);
      try {
        for (const server of card.servers?.length ? card.servers : servers()) {
          try {
            const response = await fetch(`${trim(server)}/${card.hash}`, {
              signal: wait.signal,
            });
            if (!response.ok) continue;
            const blob = new Uint8Array(await response.arrayBuffer());
            const file = decryptBlob(blob, key);
            if (file) return toDataUrl(file.data, file.mimeType);
          } catch {
            // the next server, or the caller's abort
            if (signal?.aborted) return undefined;
          }
        }
        return undefined;
      } finally {
        wait.done();
      }
    },
  };
}
