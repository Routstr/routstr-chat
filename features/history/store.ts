import type { Conversation } from "@/types/chat";
import type { Entry, Instructions, Pin, SharedLink, Stored, Title } from "./codec";
import { buildThread, byTime, titleOf, type ThreadSlot } from "./thread";

interface Record {
  byId: Map<string, Stored>;
  selected: Map<number, string>;
  conversation?: Conversation;
  slots?: ThreadSlot[];
}

/**
 * One account's conversations in memory, built from its decrypted events.
 * Snapshots keep their reference until their own data changes, so they are
 * safe for useSyncExternalStore and a change in one chat re-renders no other.
 */
export class HistoryStore {
  private records = new Map<string, Record>();
  private conversationOf = new Map<string, string>();
  private titles = new Map<string, Map<string, Title>>();
  private pins = new Map<string, Map<string, Pin>>();
  // a title's or a pin's event id → its conversation, for a delete
  private markIn = new Map<string, string>();
  private told: Instructions | undefined;
  private list: Conversation[] | undefined;
  // each link's records by event id; the newest says whether it is still shared
  private shares = new Map<string, Map<string, SharedLink>>();
  private shareList: SharedLink[] | undefined;

  constructor(private onChange: () => void) {}

  /** Events arrive in bursts and in any order: one change per burst. */
  ingest(entries: Entry[], titles: Title[] = [], pins: Pin[] = [], told: Instructions[] = [], shares: SharedLink[] = []): void {
    for (const { conversationId, message } of entries) {
      let record = this.records.get(conversationId);
      if (!record) {
        record = { byId: new Map(), selected: new Map() };
        this.records.set(conversationId, record);
      }
      record.byId.set(message._eventId, message);
      this.conversationOf.set(message._eventId, conversationId);
      this.changed(record);
    }
    const mark = <T extends Title | Pin>(marks: Map<string, Map<string, T>>, m: T) => {
      marks.set(m.conversationId, (marks.get(m.conversationId) ?? new Map<string, T>()).set(m.eventId, m));
      this.markIn.set(m.eventId, m.conversationId);
      const record = this.records.get(m.conversationId);
      if (record) this.changed(record);
    };
    titles.forEach((t) => mark(this.titles, t));
    pins.forEach((p) => mark(this.pins, p));
    const before = this.told;
    for (const t of told) if (newer(t, this.told)) this.told = t;
    shares.forEach((s) => this.shares.set(s.hash, (this.shares.get(s.hash) ?? new Map<string, SharedLink>()).set(s.eventId, s)));
    if (shares.length > 0) this.shareList = undefined;
    if (entries.length > 0 || titles.length > 0 || pins.length > 0 || shares.length > 0 || this.told !== before) this.onChange();
  }

  instructions = (): Instructions | undefined => this.told;

  sharedAt(hash: string): number | undefined {
    return newest(this.shares.get(hash))?.createdAt;
  }

  /** The links still shared, newest first. */
  getShares = (): SharedLink[] => {
    this.shareList ??= [...this.shares.values()]
      .map((records) => newest(records)!)
      .filter((link) => !link.stopped)
      .sort((a, b) => b.createdAt - a.createdAt);
    return this.shareList;
  };

  namedAt(conversationId: string): number | undefined {
    return newest(this.titles.get(conversationId))?.createdAt;
  }

  pinnedAt(conversationId: string): number | undefined {
    return newest(this.pins.get(conversationId))?.createdAt;
  }

  /** Drops events (a delete from this or another device). */
  remove(eventIds: string[]): void {
    let removed = false;
    for (const id of eventIds) {
      const named = this.markIn.get(id);
      if (named) {
        this.titles.get(named)?.delete(id);
        this.pins.get(named)?.delete(id);
        this.markIn.delete(id);
        const record = this.records.get(named);
        if (record) this.changed(record);
        removed = true;
        continue;
      }
      const conversationId = this.conversationOf.get(id);
      const record = conversationId && this.records.get(conversationId);
      if (!record) continue;
      record.byId.delete(id);
      this.conversationOf.delete(id);
      if (record.byId.size === 0) this.records.delete(conversationId);
      else this.changed(record);
      removed = true;
    }
    if (removed) {
      this.list = undefined;
      this.onChange();
    }
  }

  /** The ids of every event of one conversation, for a delete. */
  eventIds(conversationId: string): string[] {
    return [
      ...(this.records.get(conversationId)?.byId.keys() ?? []),
      ...(this.titles.get(conversationId)?.keys() ?? []),
      ...(this.pins.get(conversationId)?.keys() ?? []),
    ];
  }

  selectVersion(conversationId: string, depth: number, key: string): void {
    const record = this.records.get(conversationId);
    if (!record || record.selected.get(depth) === key) return;
    this.pick(record, depth, key);
  }

  /** Shows a message just written here, even where an older version was picked.
   *  Where several models answered, a half answer leaves the chat on another's
   *  whole one; if it was not on one, `buildThread` says, as after a reload. */
  show(conversationId: string, eventId: string): void {
    const slots = this.getThread(conversationId) ?? [];
    const depth = slots.findIndex((slot) => slot.keys.includes(eventId));
    if (depth === -1) return;
    const { keys, versions, displayed } = slots[depth];
    const message = versions[keys.indexOf(eventId)];
    const alone = versions.every((v) => v._modelId === message._modelId);
    if (!message._ended || alone) this.selectVersion(conversationId, depth, eventId);
    else if (displayed._ended || displayed._modelId === message._modelId) this.pick(this.records.get(conversationId)!, depth);
  }

  private pick(record: Record, depth: number, key?: string): void {
    record.selected = new Map(record.selected);
    if (key) record.selected.set(depth, key);
    else record.selected.delete(depth);
    record.slots = undefined;
    this.onChange();
  }

  /** Every conversation, newest first. */
  getConversations = (): Conversation[] => {
    this.list ??= [...this.records]
      .map(([id, record]) => ({ id, record, updatedAt: latest(record) }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ id, record }) => this.conversation(id, record));
    return this.list;
  };

  getThread = (conversationId: string): ThreadSlot[] | undefined => {
    const record = this.records.get(conversationId);
    if (!record) return undefined;
    record.slots ??= buildThread([...record.byId.values()], record.selected);
    return record.slots;
  };

  private conversation(id: string, record: Record): Conversation {
    if (!record.conversation) {
      const messages = byTime(
        [...record.byId.values()].filter((m) => m.role !== "system")
      );
      const name = newest(this.titles.get(id))?.title;
      const chat = { id, title: name || titleOf(messages[0]), named: !!name, messages };
      record.conversation = newest(this.pins.get(id))?.pinned ? { ...chat, pinned: true } : chat;
    }
    return record.conversation;
  }

  private changed(record: Record): void {
    record.conversation = undefined;
    record.slots = undefined;
    this.list = undefined;
  }
}

type Mark = { createdAt: number; eventId: string };
const newer = (t: Mark, than: Mark | undefined) =>
  !than || t.createdAt > than.createdAt || (t.createdAt === than.createdAt && t.eventId > than.eventId);

const newest = <T extends Mark>(marks: Map<string, T> | undefined): T | undefined => {
  let pick: T | undefined;
  for (const t of marks?.values() ?? []) if (newer(t, pick)) pick = t;
  return pick;
};

const latest = (record: Record): number => {
  let max = 0;
  for (const m of record.byId.values()) max = Math.max(max, m._createdAt);
  return max;
};
