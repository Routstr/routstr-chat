import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { finalizeEvent, generateSecretKey } from "nostr-tools";
import {
  DEFAULT_FILE_SERVERS,
  isPictureType,
  type Files,
  type FileSync,
  type StoredFile,
} from "@/features/chat/ports";
import type { Blobs } from "@/features/share/ports";
import type { PnsKeys } from "@/lib/pns";
import { decryptBlob, encryptBlob } from "@/utils/blobEncryption";

// main's formats: the device's file database, the ids of copies a screen
// recovered from Blossom, and the device's file sync settings
interface FilesDb extends DBSchema {
  files: {
    key: string;
    // the account that kept it (main's records have none). Its bytes where the
    // browser keeps no File: Safari's private windows (main cannot open those)
    value: { id: string; timestamp: number; owner?: string } & (
      | { file: File }
      | { bytes: Uint8Array<ArrayBuffer>; type: string }
    );
    indexes: { "by-date": number };
  };
}
const RECOVERED = "storage_id_mapping";
const SYNC = "blossomSyncEnabled";
const SERVERS = "blossomServers";

// A message is saved once its files are kept, so a server that never answers
// must not hold it (Stop ends the wait at once). A copy the composer makes in
// the background holds nothing, so it waits as long as the upload takes.
const SAVE_WAIT_MS = 30_000;
const CHECK_WAIT_MS = 10_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LINKED_BYTES = 25 * 1024 * 1024;

const trim = (server: string) => server.replace(/\/$/, "");

/** Blossom's permission (BUD-01) to upload or delete one blob, signed by `signer`. */
function authFor(verb: "upload" | "delete", hash: string, signer: Uint8Array) {
  const now = Math.floor(Date.now() / 1000);
  const auth = finalizeEvent(
    {
      kind: 24242,
      created_at: now,
      tags: [
        ["t", verb],
        ["expiration", String(now + 3600)],
        ["x", hash],
      ],
      content: `Authorize ${verb} for ${hash}`,
    },
    signer
  );
  return `Nostr ${btoa(JSON.stringify(auth))}`;
}

/** Puts a blob on each server, the upload signed with `signer`: its hash, and
 *  the servers that kept it. */
async function send(
  blob: Uint8Array<ArrayBuffer>,
  signer: Uint8Array,
  servers: string[],
  signal: AbortSignal
) {
  const hash = bytesToHex(sha256(blob));
  const auth = authFor("upload", hash, signer);
  const results = await Promise.allSettled(
    servers.map(async (server) => {
      const response = await fetch(`${trim(server)}/upload`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          Authorization: auth,
        },
        body: blob,
        signal,
      });
      if (!response.ok) {
        const reason = response.headers.get("X-Reason") || (await response.text().catch(() => ""));
        throw new Error(`${server} answered ${response.status} ${reason.slice(0, 200)}`);
      }
      return server;
    })
  );
  const refused = results.flatMap((r) => (r.status === "rejected" ? [String(r.reason)] : []));
  if (refused.length) console.warn("A file copy did not reach every Blossom server:", refused);
  return {
    hash,
    servers: results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
  };
}

function toDataUrl(bytes: Uint8Array, type: string): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:${type};base64,${btoa(binary)}`;
}

function fromDataUrl(url: string): {
  bytes: Uint8Array<ArrayBuffer>;
  type: string;
} {
  const [head, data] = url.split(",", 2);
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, type: head.slice(5).replace(/;base64$/, "") };
}

/** A data URL's bytes, or undefined when it cannot be read: a message must
 *  still be saved without that file. */
function readable(dataUrl: string) {
  try {
    return fromDataUrl(dataUrl);
  } catch (error) {
    console.warn("Could not read a file to keep it", error);
    return undefined;
  }
}

/**
 * The one file store: files kept on this device, in main's `routstr-files`
 * database, and their copies on Blossom, encrypted with the account's history
 * key so its other devices can open them.
 */
export function createFileStore(deps: {
  /** The account whose files these are. */
  owner: string;
  /** The account's history keys, the one it writes with first; none while
   *  its history is locked. A copy opens with whichever key made it. */
  keys(): PnsKeys[];
  settings: Pick<Storage, "getItem" | "setItem">;
}): Files {
  let db: Promise<IDBPDatabase<FilesDb>> | undefined;
  const database = () =>
    (db ??= openDB<FilesDb>("routstr-files", 1, {
      upgrade(db) {
        db.createObjectStore("files", { keyPath: "id" }).createIndex(
          "by-date",
          "timestamp"
        );
      },
    }));

  const setting = <T>(key: string, fallback: T): T => {
    try {
      return JSON.parse(deps.settings.getItem(key) ?? "null") ?? fallback;
    } catch {
      return fallback;
    }
  };
  const write = (key: string, value: unknown) => {
    try {
      deps.settings.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn("Could not save a file setting", error);
    }
  };
  const readSync = (): FileSync => ({
    on: setting(SYNC, true),
    servers: setting(SERVERS, DEFAULT_FILE_SERVERS),
  });
  let sync = readSync();
  const listeners = new Set<() => void>();
  // Blossom only while sync is on and the account's history is open
  const syncKeys = () => (setting(SYNC, true) ? deps.keys() : []);

  async function loadHere(storageId: string): Promise<Blob | undefined> {
    const id = setting<Record<string, string>>(RECOVERED, {})[storageId];
    try {
      const record = await (await database()).get("files", id ?? storageId);
      // read here, so a file the browser can no longer read falls back to
      // its Blossom copy
      if (record) {
        return "file" in record
          ? new Blob([await record.file.arrayBuffer()], { type: record.file.type })
          : new Blob([record.bytes], { type: record.type });
      }
    } catch (error) {
      console.warn("Could not read a file kept on this device", error);
    }
  }

  async function loadFromBlossom(
    hash: string,
    servers: string[],
    keys: PnsKeys[],
    signal: AbortSignal
  ) {
    const misses: string[] = [];
    for (const server of servers) {
      try {
        const response = await fetch(`${trim(server)}/${hash}`, { signal });
        if (!response.ok) {
          misses.push(`${server} answered ${response.status}`);
          continue;
        }
        const blob = new Uint8Array(await response.arrayBuffer());
        for (const { pnsKey } of keys) {
          const file = decryptBlob(blob, pnsKey);
          if (file) return file;
        }
        misses.push(`${server} has a copy none of this account's keys open`);
      } catch (error) {
        if (signal.aborted) return undefined;
        misses.push(`${server}: ${error}`);
      }
    }
    console.warn(`Could not fetch file ${hash} from Blossom:`, misses);
  }

  /** A Blossom server still has this copy. */
  async function onBlossom({ blossomHash, blossomServers }: StoredFile) {
    const servers = blossomServers?.length
      ? blossomServers
      : setting(SERVERS, DEFAULT_FILE_SERVERS);
    for (const server of servers) {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), CHECK_WAIT_MS);
      try {
        const response = await fetch(`${trim(server)}/${blossomHash}`, {
          method: "HEAD",
          signal: stop.signal,
        });
        if (response.ok) return true;
      } catch {
        // the next server
      } finally {
        clearTimeout(timer);
      }
    }
    return false;
  }

  async function keepHere(bytes: Uint8Array<ArrayBuffer>, type: string) {
    try {
      const record = { id: crypto.randomUUID(), timestamp: Date.now(), owner: deps.owner };
      const file = new File([bytes], `file.${type.split("/")[1] ?? "bin"}`, {
        type,
      });
      const db = await database();
      await db.put("files", { ...record, file }).catch((error: unknown) => {
        // Safari's private windows refuse a File here, and only that
        if (!/^(UnknownError|DataCloneError)$/.test((error as Error)?.name)) throw error;
        return db.put("files", { ...record, bytes, type });
      });
      return record.id;
    } catch (error) {
      console.warn("Could not keep a file on this device", error);
    }
  }

  async function upload(
    bytes: Uint8Array,
    type: string,
    signal: AbortSignal,
    waitMs?: number
  ): Promise<StoredFile> {
    const [keys] = syncKeys();
    if (!keys) return {};
    // a fresh buffer (concatBytes), never a shared one
    const blob = encryptBlob(
      bytes,
      type,
      keys.pnsKey
    ) as Uint8Array<ArrayBuffer>;
    // Stop or the wait, whichever comes first (AbortSignal.any is too new for
    // the browsers the app builds for)
    const stop = new AbortController();
    const end = () => stop.abort();
    const timer = waitMs === undefined ? undefined : setTimeout(end, waitMs);
    if (signal.aborted) end();
    else signal.addEventListener("abort", end, { once: true });
    const { hash, servers } = await send(
      blob,
      keys.pnsKeypair.privKey,
      setting(SERVERS, DEFAULT_FILE_SERVERS),
      stop.signal
    );
    clearTimeout(timer);
    signal.removeEventListener("abort", end);
    return servers.length ? { blossomHash: hash, blossomServers: servers } : {};
  }

  async function open(
    { storageId, blossomHash, blossomServers }: StoredFile,
    signal: AbortSignal
  ): Promise<Blob | undefined> {
    const here = storageId && (await loadHere(storageId));
    if (here) return here;
    const keys = syncKeys();
    if (!blossomHash || !keys.length) return undefined;
    const servers = blossomServers?.length
      ? blossomServers
      : setting(SERVERS, DEFAULT_FILE_SERVERS);
    const file = await loadFromBlossom(blossomHash, servers, keys, signal);
    if (!file) return undefined;
    // kept here too, found next time under the message's own id
    if (storageId) {
      const bytes = new Uint8Array(file.data) as Uint8Array<ArrayBuffer>;
      void keepHere(bytes, file.mimeType).then((id) => {
        if (id) {
          write(RECOVERED, {
            ...setting<Record<string, string>>(RECOVERED, {}),
            [storageId]: id,
          });
        }
      });
    }
    return new Blob([file.data as Uint8Array<ArrayBuffer>], { type: file.mimeType });
  }

  return {
    open,

    async load(file, signal) {
      const blob = await open(file, signal);
      return blob && toDataUrl(new Uint8Array(await blob.arrayBuffer()), blob.type);
    },

    async store(dataUrl, signal) {
      const file = readable(dataUrl);
      if (!file) return {};
      const [storageId, copies] = await Promise.all([
        keepHere(file.bytes, file.type),
        upload(file.bytes, file.type, signal, SAVE_WAIT_MS),
      ]);
      return storageId ? { storageId, ...copies } : copies;
    },

    async fromLink(url, signal) {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), CHECK_WAIT_MS * 2);
      const quit = () => stop.abort();
      signal.addEventListener("abort", quit, { once: true });
      if (signal.aborted) quit();
      try {
        const response = await fetch(url, { signal: stop.signal, credentials: "omit", referrerPolicy: "no-referrer" });
        const type = response.headers.get("content-type")?.split(";")[0].trim() ?? "";
        if (!response.ok || !isPictureType(type)) return undefined;
        const bytes = new Uint8Array(await response.arrayBuffer());
        return bytes.length <= MAX_LINKED_BYTES ? toDataUrl(bytes, type) : undefined;
      } catch {
        return undefined;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", quit);
      }
    },

    async keep(dataUrl) {
      const file = readable(dataUrl);
      return file && keepHere(file.bytes, file.type);
    },

    async copy(dataUrl, signal) {
      const file = readable(dataUrl);
      return file ? upload(file.bytes, file.type, signal) : {};
    },

    async cleanup(used) {
      const recovered = setting<Record<string, string>>(RECOVERED, {});
      const uses = new Map<string, StoredFile>();
      for (const file of used) {
        if (!file.storageId) continue;
        uses.set(file.storageId, file);
        const copy = recovered[file.storageId];
        if (copy) uses.set(copy, file);
      }
      const db = await database();
      const old = await db.getAllFromIndex(
        "files",
        "by-date",
        IDBKeyRange.upperBound(Date.now() - WEEK_MS)
      );
      // a copy dropped here must be one this account can fetch again
      const canFetch = syncKeys().length > 0;
      for (const record of old) {
        const use = uses.get(record.id);
        const goes = use
          ? canFetch && !!use.blossomHash && (await onBlossom(use))
          : record.owner === deps.owner;
        if (goes) await db.delete("files", record.id);
      }
    },

    sync: () => sync,

    setSync(change) {
      if (change.on !== undefined) write(SYNC, change.on);
      if (change.servers) write(SERVERS, change.servers);
      sync = readSync();
      listeners.forEach((listener) => listener());
    },

    subscribe(listener) {
      listeners.add(listener);
      // changed in another tab
      const heard = (event: StorageEvent) => {
        if (event.key !== SYNC && event.key !== SERVERS) return;
        sync = readSync();
        listener();
      };
      const tab = typeof window === "undefined" ? undefined : window;
      tab?.addEventListener("storage", heard);
      return () => {
        listeners.delete(listener);
        tab?.removeEventListener("storage", heard);
      };
    },
  };
}

/** Blobs on these servers that anyone can fetch by their hash. Each goes up
 *  signed with a key made for it, so it names no account; that key alone can
 *  take it down. */
export function createBlobs(servers: string[]): Blobs {
  return {
    async put(bytes) {
      const key = generateSecretKey();
      const kept = await send(bytes as Uint8Array<ArrayBuffer>, key, servers, AbortSignal.timeout(SAVE_WAIT_MS));
      if (!kept.servers.length) throw new Error("No file server took the copy.");
      return { hash: kept.hash, servers, key };
    },

    async remove(hash, key, from) {
      const auth = authFor("delete", hash, key);
      const left = await Promise.all(
        from.map(async (server) => {
          try {
            await fetch(`${trim(server)}/${hash}`, { method: "DELETE", headers: { Authorization: auth }, signal: AbortSignal.timeout(CHECK_WAIT_MS) });
            // gone only once the server stops serving it: a 404 to the delete
            // is also its answer to a key that never owned it
            const still = await fetch(`${trim(server)}/${hash}`, { method: "HEAD", signal: AbortSignal.timeout(CHECK_WAIT_MS) });
            return still.status === 404 ? [] : [server];
          } catch {
            return [server];
          }
        })
      );
      return left.flat();
    },

    async get(hash) {
      // every server at once: the first copy wins, so a slow one holds nothing back
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), CHECK_WAIT_MS * 2);
      try {
        return await Promise.any(
          servers.map(async (server) => {
            const response = await fetch(`${trim(server)}/${hash}`, { signal: stop.signal });
            if (!response.ok) throw new Error(`${server} answered ${response.status}`);
            return new Uint8Array(await response.arrayBuffer());
          })
        );
      } catch {
        return undefined;
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
    },
  };
}
