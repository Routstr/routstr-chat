import type { NostrEvent } from "nostr-tools";
import type { Message } from "@/types/chat";
import { createPnsEvent, decryptPnsEvent, type PnsKeys } from "@/lib/pns";

const KIND_CHAT = 20001;
const KIND_TITLE = 20002;
// a pin is its own event, so a rename on a device that has not seen it never undoes it
// (main reads only 20001 and passes over the rest)
const KIND_PIN = 20003;
const KIND_INSTRUCTIONS = 20004;
const KIND_SHARE = 20005;

/** The parent every first question points at. */
export const ROOT_ID = "0".repeat(64);

/** A message as history keeps it: the id of its kind 1080 and the second it
 *  was written. `_prevId` is missing on messages main migrated from before
 *  sync, which only have their order. */
export type Stored = Message & { _eventId: string; _createdAt: number };

export interface Entry {
  conversationId: string;
  message: Stored;
}

export interface Title {
  conversationId: string;
  title: string;
  eventId: string;
  createdAt: number;
}

export function encodeTitle(
  conversationId: string,
  title: string,
  author: string,
  createdAt: number,
  keys: PnsKeys
): NostrEvent {
  return createPnsEvent(
    {
      kind: KIND_TITLE,
      pubkey: author,
      created_at: createdAt,
      tags: [
        ["d", conversationId],
        ["client", "routstr-chat"],
      ],
      content: title,
    },
    keys
  );
}

export function decodeTitle(event: NostrEvent, keys: PnsKeys): Title | null {
  const inner = decryptPnsEvent(event, keys);
  if (inner?.kind !== KIND_TITLE || typeof inner.content !== "string") return null;
  const conversationId = tagOf(inner, "d");
  if (!conversationId) return null;
  return { conversationId, title: inner.content, eventId: event.id, createdAt: inner.created_at };
}

/** A chat kept at the top of the list, or let go; the newest says which. */
export interface Pin {
  conversationId: string;
  pinned: boolean;
  eventId: string;
  createdAt: number;
}

export function encodePin(
  conversationId: string,
  pinned: boolean,
  author: string,
  createdAt: number,
  keys: PnsKeys
): NostrEvent {
  return createPnsEvent(
    {
      kind: KIND_PIN,
      pubkey: author,
      created_at: createdAt,
      tags: [
        ["d", conversationId],
        ["client", "routstr-chat"],
        ["pinned", pinned ? "1" : "0"],
      ],
      content: "",
    },
    keys
  );
}

export function decodePin(event: NostrEvent, keys: PnsKeys): Pin | null {
  const inner = decryptPnsEvent(event, keys);
  if (inner?.kind !== KIND_PIN) return null;
  const conversationId = tagOf(inner, "d");
  if (!conversationId) return null;
  return { conversationId, pinned: tagOf(inner, "pinned") === "1", eventId: event.id, createdAt: inner.created_at };
}

/** What the person asks every model to follow; the newest is the one in use. */
export interface Instructions {
  text: string;
  eventId: string;
  createdAt: number;
}

export function encodeInstructions(
  text: string,
  author: string,
  createdAt: number,
  keys: PnsKeys
): NostrEvent {
  return createPnsEvent(
    {
      kind: KIND_INSTRUCTIONS,
      pubkey: author,
      created_at: createdAt,
      tags: [["client", "routstr-chat"]],
      content: text,
    },
    keys
  );
}

export function decodeInstructions(event: NostrEvent, keys: PnsKeys): Instructions | null {
  const inner = decryptPnsEvent(event, keys);
  if (inner?.kind !== KIND_INSTRUCTIONS || typeof inner.content !== "string") return null;
  return { text: inner.content, eventId: event.id, createdAt: inner.created_at };
}

/** A chat shared by link, with the key its copy was put up with, so it can be
 *  taken down from any device; the newest says whether it still is. */
export interface SharedLink {
  hash: string;
  link: string;
  title: string;
  deleteKey: string;
  servers: string[];
  stopped: boolean;
  eventId: string;
  createdAt: number;
}

export type NewLink = Pick<SharedLink, "link" | "title" | "deleteKey" | "servers">;

export function encodeShare(
  hash: string,
  link: NewLink | null,
  author: string,
  createdAt: number,
  keys: PnsKeys
): NostrEvent {
  return createPnsEvent(
    {
      kind: KIND_SHARE,
      pubkey: author,
      created_at: createdAt,
      tags: [
        ["d", hash],
        ["client", "routstr-chat"],
      ],
      // a stopped link keeps nothing: its key took the copy down
      content: link ? JSON.stringify({ link: link.link, title: link.title, deleteKey: link.deleteKey, servers: link.servers }) : "",
    },
    keys
  );
}

export function decodeShare(event: NostrEvent, keys: PnsKeys): SharedLink | null {
  const inner = decryptPnsEvent(event, keys);
  if (inner?.kind !== KIND_SHARE) return null;
  const hash = tagOf(inner, "d");
  if (!hash) return null;
  const at = { hash, eventId: event.id, createdAt: inner.created_at };
  if (!inner.content) return { ...at, link: "", title: "", deleteKey: "", servers: [], stopped: true };
  try {
    const { link, title, deleteKey, servers } = JSON.parse(inner.content);
    return { ...at, link, title, deleteKey, servers, stopped: false };
  } catch {
    return null;
  }
}

const tagOf = (inner: { tags?: unknown }, name: string): string | undefined =>
  Array.isArray(inner.tags) ? inner.tags.find((t: unknown) => Array.isArray(t) && t[0] === name)?.[1] : undefined;

/** One message, encrypted the way main writes it, so every client reads it. */
export function encodeMessage(
  conversationId: string,
  message: Message,
  author: string,
  createdAt: number,
  keys: PnsKeys
): NostrEvent {
  const tags = [
    ["d", conversationId],
    ["role", message.role],
    ["client", "routstr-chat"],
  ];
  if (message._prevId) tags.push(["e", message._prevId]);
  if (message.role === "assistant") {
    tags.push(["model", message._modelId || "unknown-model"]);
    if (message._ended) tags.push(["ended", message._ended]);
  }
  return createPnsEvent(
    {
      kind: KIND_CHAT,
      pubkey: author,
      created_at: createdAt,
      tags,
      content:
        typeof message.content === "string"
          ? message.content
          : JSON.stringify(message.content),
    },
    keys
  );
}

/** A kind 1080 back into a message, or null when these keys did not write it. */
export function decodeMessage(event: NostrEvent, keys: PnsKeys): Entry | null {
  const inner = decryptPnsEvent(event, keys);
  if (
    inner?.kind !== KIND_CHAT ||
    !Array.isArray(inner.tags) ||
    typeof inner.content !== "string"
  ) {
    return null;
  }
  const tag = (name: string): string | undefined =>
    inner.tags.find((t: unknown) => Array.isArray(t) && t[0] === name)?.[1];
  const conversationId = tag("d");
  if (!conversationId) return null;
  const ended = tag("ended");
  return {
    conversationId,
    message: {
      role: tag("role") || "user",
      content: parseContent(inner.content),
      _eventId: event.id,
      _prevId: tag("e"),
      _createdAt: inner.created_at,
      _modelId: tag("model"),
      ...((ended === "stopped" || ended === "cut") && { _ended: ended }),
    },
  };
}

// Only an array of content parts is stored as JSON. Anything else that
// happens to parse ('{"a":1}', "null") is what the person typed.
function parseContent(raw: string): Message["content"] {
  try {
    const parsed = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every((part) => typeof part?.type === "string")
    ) {
      return parsed;
    }
  } catch {
    // plain text
  }
  return raw;
}
