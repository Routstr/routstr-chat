/** Bytes on public file servers (Blossom), found again by their SHA-256. */
export interface Blobs {
  /** Their hash, once a server keeps them; rejects when none did. */
  put(bytes: Uint8Array): Promise<string>;
  /** Undefined when no server has them, or none answered in time. */
  get(hash: string): Promise<Uint8Array | undefined>;
}
