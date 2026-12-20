/** Bytes on public file servers (Blossom), found again by their SHA-256. */
export interface Blobs {
  /** Their hash, the servers that kept them and the key that put them there;
   *  rejects when none did. */
  put(bytes: Uint8Array): Promise<{ hash: string; servers: string[]; key: Uint8Array }>;
  /** Undefined when no server has them, or none answered in time. */
  get(hash: string): Promise<Uint8Array | undefined>;
  /** Takes them down where `key` put them: the servers that still have them. */
  remove(hash: string, key: Uint8Array, servers: string[]): Promise<string[]>;
}
