/** Bytes on public file servers (Blossom), found again by their SHA-256. */
export interface Blobs {
  /** Their hash, every server they went to (one whose answer was lost may
   *  still keep them) and the key that put them there; rejects when none said
   *  it kept them. */
  put(bytes: Uint8Array): Promise<{ hash: string; servers: string[]; key: Uint8Array }>;
  /** Undefined when no server has them, or none answered in time. */
  get(hash: string): Promise<Uint8Array | undefined>;
  /** Takes them down where `key` put them: the servers that still have them. */
  remove(hash: string, key: Uint8Array, servers: string[]): Promise<string[]>;
}
