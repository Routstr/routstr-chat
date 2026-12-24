import { gcm } from "@noble/ciphers/aes.js";
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { z } from "zod";
import type { Message } from "@/types/chat";
import type { Blobs } from "./ports";

// What a link shows: who said what, and which model answered. Everything else a
// message holds (its ids, time, cost and files) stays out, and a link read back
// is held to the same shape.
const Words = z.object({
  type: z.literal("text"),
  text: z.string(),
  thinking: z.string().optional(),
  citations: z.string().array().optional(),
  annotations: z
    .object({ type: z.literal("url_citation"), start_index: z.number(), end_index: z.number(), url: z.string(), title: z.string() })
    .array()
    .optional(),
});
const Chat = z.object({
  title: z.string(),
  messages: z
    .object({
      role: z.enum(["user", "assistant"]),
      content: z.union([z.string(), Words.array()]),
      _modelId: z.string().optional(),
    })
    .array(),
});
export type SharedChat = z.infer<typeof Chat>;

const PICTURE = /!\[[^\]]*\]\(data:image\/[^)]*\)/gi;
const unpictured = (text = "") => {
  const left = text.replace(PICTURE, "");
  return left.trim() ? left : "";
};

/** Only the words: files open with the account's keys alone, a picture some
 *  image models write into their words (a data: link) stays out with them, and
 *  the text read out of a PDF (hidden) was never on screen. */
const wordsOf = (content: Message["content"]) =>
  typeof content === "string"
    ? unpictured(content)
    : content.flatMap((part) => {
        const text = part.type === "text" && !part.hidden ? unpictured(part.text) : "";
        return text ? [{ ...part, text }] : [];
      });

/** Whether a link would hold anything: a chat of pictures alone would be empty. */
export const hasWords = (messages: Message[]) => messages.some((m) => wordsOf(m.content).length > 0);

/**
 * A chat shared by link: a copy encrypted with a key made for it (AES-GCM, the
 * nonce first), on public file servers. The link carries where the copy is and
 * that key, so only someone with the link can read it.
 */
export function createShare(blobs: Blobs) {
  return {
    /** The code a link carries, once the copy is on a server, and what can
     *  take that copy down again. */
    async share(title: string, messages: Message[]) {
      const chat = Chat.parse({
        title,
        messages: messages.map((m) => ({ ...m, content: wordsOf(m.content) })).filter((m) => m.content.length > 0),
      });
      const key = randomBytes(16);
      const nonce = randomBytes(12);
      const kept = await blobs.put(concatBytes(nonce, gcm(key, nonce).encrypt(utf8ToBytes(JSON.stringify(chat)))));
      return { hash: kept.hash, code: kept.hash + bytesToHex(key), servers: kept.servers, deleteKey: bytesToHex(kept.key) };
    },

    /** Takes a shared chat's copy down: the servers that still have it. */
    stop(link: { hash: string; deleteKey: string; servers: string[] }): Promise<string[]> {
      return blobs.remove(link.hash, hexToBytes(link.deleteKey), link.servers);
    },

    /** The chat a code names; rejects when it cannot be read. */
    async open(code: string): Promise<SharedChat> {
      if (!/^[0-9a-f]{96}$/.test(code)) throw new Error("This shared chat's link is cut short.");
      const blob = await blobs.get(code.slice(0, 64));
      if (!blob) throw new Error("No file server has this shared chat.");
      const words = gcm(hexToBytes(code.slice(64)), blob.subarray(0, 12)).decrypt(blob.subarray(12));
      return Chat.parse(JSON.parse(new TextDecoder().decode(words)));
    },
  };
}

export type Share = ReturnType<typeof createShare>;

/** The code in a page's address (`#share=…`), or null; one cut short still
 *  opens the shared view, which says so. */
export const codeIn = (hash: string): string | null => /^#share=(.+)$/.exec(hash)?.[1] ?? null;

/** The link to a shared chat on this page. */
export const linkTo = (page: string, code: string) => `${page}#share=${code}`;
