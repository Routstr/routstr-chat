import type { Message as ApiMessage } from "@routstr/sdk";
import type { Message } from "@/types/chat";
import type { RunCallbacks } from "./run";

/** A message as the provider receives it: attachments loaded. */
export type { ApiMessage };

export type StoredMessage = Message & { _eventId: string; _prevId: string };

/** One account's conversations (the history service). */
export interface ChatHistory {
  /** The branch on screen, root first, without system notes. */
  branch(conversationId: string): StoredMessage[];
  /** The same places, each with every version it has. */
  getThread(conversationId: string): { versions: StoredMessage[] }[] | undefined;
  /** What the person asks every model to follow; empty for nothing. */
  instructions(): string;
  /** Resolves only once the message is on disk; it becomes the shown
   *  version at its place. A rejection means nothing was saved. Once
   *  `givenUp` aborts, a save still waiting for the keyring is dropped. */
  save(
    conversationId: string,
    message: Message & { _prevId: string },
    givenUp?: AbortSignal
  ): Promise<StoredMessage>;
  /** Shows a message written here at its place, over the version shown there. */
  show(conversationId: string, eventId: string): void;
}

/** Stored attachments, over the file store. */
export interface Attachments {
  /** A missing attachment is left out, never failed on. Settles soon after
   *  `signal` aborts, so Stop never waits on a slow file server. */
  forRequest(history: Message[], signal: AbortSignal): Promise<ApiMessage[]>;
  /** Stores the files a message carries inline; returns the message to save,
   *  which carries none. `signal` (Stop) ends a slow upload at once. */
  forSave(message: Message, signal: AbortSignal): Promise<Message>;
}

/** Where a message's attachment is kept, as main stores it. */
export interface StoredFile {
  /** Its id in this device's file store. */
  storageId?: string;
  /** Its encrypted copy on Blossom, for the account's other devices. */
  blossomHash?: string;
  blossomServers?: string[];
}

/** Whether files are copied to Blossom, and to which servers. Device-wide,
 *  in main's keys. */
export interface FileSync {
  on: boolean;
  servers: string[];
}

/** The servers files go to until the person picks others: ones that take an
 *  encrypted copy (main's, Primal and nostr.build, take only pictures and
 *  video, so they refuse it with 415). */
export const DEFAULT_FILE_SERVERS = [
  "https://nostr.download",
  "https://blossom.ditto.pub",
];

export const isPictureType = (type: string) =>
  /^image\/(png|jpeg|webp|gif|avif)$/.test(type);

/** The device's file store and the account's Blossom copies. */
export interface FileStore {
  /** The file as a data URL, or undefined when no copy can be reached.
   *  A copy fetched from Blossom is kept here too. Settles soon after
   *  `signal` aborts. */
  load(file: StoredFile, signal: AbortSignal): Promise<string | undefined>;
  /** Keeps a data URL's file here and, while file sync is on, on Blossom
   *  until `signal` aborts. Returns only the copies made; never rejects. */
  store(dataUrl: string, signal: AbortSignal): Promise<StoredFile>;
  /** A picture another host serves at `url`, as a data URL; undefined when
   *  the host will not give it, it is not a picture, or `signal` aborts. */
  fromLink(url: string, signal: AbortSignal): Promise<string | undefined>;
}

/** The file store as screens use it: a file taken into the composer is kept
 *  here at once and copied to Blossom in the background. */
export interface Files extends FileStore {
  /** The file itself, as load finds it, for a screen to show through an
   *  object URL: its bytes are not copied into a data URL and back. */
  open(file: StoredFile, signal: AbortSignal): Promise<Blob | undefined>;
  /** Keeps it on this device only: its id, or undefined when it cannot. */
  keep(dataUrl: string): Promise<string | undefined>;
  /** Copies it to Blossom while file sync is on and the account's history
   *  is open; only the copies made, never rejects. */
  copy(dataUrl: string, signal: AbortSignal): Promise<StoredFile>;
  sync(): FileSync;
  setSync(change: Partial<FileSync>): void;
  /** Calls `listener` when the sync setting changes. */
  subscribe(listener: () => void): () => void;
  /** Main's weekly cleanup, made safe: a week-old file this account kept
   *  that no message uses goes; a week-old file a message uses goes only once
   *  a Blossom server confirms it has the copy; the only copy of a file a
   *  message uses never goes. `used`: every file the account's messages use. */
  cleanup(used: StoredFile[]): Promise<void>;
}

export interface ChatModel {
  id: string;
  /** A provider the person pinned, passed only while it still routes this model. */
  provider?: string;
  /** False when the model reads text only. */
  images?: boolean;
  /** The model's context and longest reply, for the reply cap. */
  room?: { context?: number; maxOut?: number | null; draws?: boolean };
  /** A picture model's request: how many, at what size and quality. */
  picture?: PictureChoice;
}

/** A picture's size and quality, and how many. */
export interface PictureChoice {
  n: number;
  resolution?: string;
  quality?: string;
}

/** One model's request in a turn, answered through its own callbacks. */
export interface PayRequest {
  messages: ApiMessage[];
  model: ChatModel;
  callbacks: RunCallbacks;
  signal: AbortSignal;
}

/** Pays for the requests of one turn together, so their answers come at
 *  once; each promise resolves once the turn's payment is settled. */
export type Pay = (requests: PayRequest[]) => Promise<void>[];
