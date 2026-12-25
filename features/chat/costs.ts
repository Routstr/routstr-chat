import type { Took } from "./run";

type KeyValueStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * Something kept for each reply of one account, by reply event id, so a
 * screen can show it next to the reply. Only in this browser.
 */
export class PerReply<T> {
  private map: Record<string, T>;
  private listeners = new Set<() => void>();

  constructor(
    private storage: KeyValueStorage,
    private key: string,
    /** How many replies to keep, the newest. */
    private keep = Infinity
  ) {
    this.map = this.read();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): Record<string, T> => this.map;

  set(replyId: string, value: T): void {
    // read again first: another tab may have written since
    const stored = { ...this.read(), [replyId]: value };
    // kept in the order written: the oldest go first
    const ids = Object.keys(stored);
    ids.slice(0, Math.max(0, ids.length - this.keep)).forEach((id) => delete stored[id]);
    this.storage.setItem(this.key, JSON.stringify(stored));
    // a value is written once, so the ones already shown are kept as they
    // are and only this reply redraws
    this.map = Object.fromEntries(
      Object.entries(stored).map(([id, v]) => [id, id === replyId ? v : (this.map[id] ?? v)])
    );
    this.listeners.forEach((listener) => listener());
  }

  private read(): Record<string, T> {
    return JSON.parse(this.storage.getItem(this.key) ?? "{}");
  }
}

/**
 * What each reply cost. The cost comes from the SDK's usage log once the
 * payment has settled. `key` holds main's format, `{ [replyEventId]: sats }`.
 */
export class ReplyCosts extends PerReply<number> {
  constructor(
    storage: KeyValueStorage,
    key: string,
    private lookup: (requestId: string, since?: number) => Promise<number | undefined>
  ) {
    super(storage, key);
  }

  /** `since`: when the request was sent, if longer ago than a minute may be. */
  async record(replyId: string, requestId: string, since?: number): Promise<void> {
    const sats = await this.lookup(requestId, since);
    if (sats !== undefined) this.set(replyId, sats);
  }
}

/** How a reply came: its times, when the node that answered was sent the
 *  request, and the request's key in the SDK usage log. */
export type ReplyTime = Took & { sentAt?: number; requestId?: string };

/** How each reply came. When the request was sent comes from the SDK's
 *  request log: paying and any node that failed first come before it. */
export class ReplyTimes extends PerReply<ReplyTime> {
  constructor(
    storage: KeyValueStorage,
    key: string,
    private sentAt: (requestId: string) => Promise<number | undefined>
  ) {
    // the card is for recent answers: this browser's storage stays small
    super(storage, key, 1000);
  }

  async record(replyId: string, took: Took, requestId?: string): Promise<void> {
    // without it the reply still has its other times
    const sentAt = requestId
      ? await this.sentAt(requestId).catch(() => undefined)
      : undefined;
    this.set(replyId, { ...took, sentAt, requestId });
  }
}
