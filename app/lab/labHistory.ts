import type { Conversation, Message } from "@/types/chat";
import type { FakeHistory, FakeHistoryHooks } from "@/components/v2/lab/FakeChat";
import type { SyncOutcome } from "@/features/history/service";
import type { NewLink, SharedLink, Stored } from "@/features/history/codec";
import { ROOT_ID } from "@/features/history/codec";
import { buildThread, type StoredMessage, type ThreadSlot } from "@/features/history/thread";

/* Development only. The lab's simulated chats behind the history view, so the
   real screens read them the way they read an account's history. */

const NONE = new Map<number, string>();

class LabHistory {
  private listeners = new Set<() => void>();
  private chats: Conversation[] = [];
  private selected = new Map<string, Map<number, string>>();
  private saved = 0;
  private told = "";
  private views = new Map<string, { messages: Conversation["messages"]; picks: Map<number, string>; slots: ThreadSlot[] }>();
  // links made here, for this page only
  private shares: SharedLink[] = [];

  constructor(private hooks: FakeHistoryHooks) {}

  /** The lab's state changed: screens read it again. */
  update(chats: Conversation[]): void {
    this.chats = chats;
    this.listeners.forEach((listener) => listener());
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  // like an account's history, it stays ready while a sync runs
  getStatus = () => "ready" as const;
  getConversations = () => this.chats;
  getThread = (id: string): ThreadSlot[] | undefined => {
    const chat = this.chats.find((c) => c.id === id);
    if (!chat) return undefined;
    const picks = this.selected.get(id) ?? NONE;
    const cached = this.views.get(id);
    if (cached?.messages === chat.messages && cached.picks === picks) return cached.slots;
    const slots = buildThread(chat.messages as Stored[], picks);
    this.views.set(id, { messages: chat.messages, picks, slots });
    return slots;
  };
  branch = (id: string): StoredMessage[] => (this.getThread(id) ?? []).map((s) => s.displayed);
  // the chat's engine saves here; a new version shows at its place, as in history
  save = async (id: string, message: Message & { _prevId: string }): Promise<StoredMessage> => {
    const at = Date.now();
    const saved = { ...message, _createdAt: at, _eventId: `${message.role}-${at}-${++this.saved}` } as StoredMessage;
    const depth = message._prevId === ROOT_ID ? 0 : this.branch(id).findIndex((m) => m._eventId === message._prevId) + 1;
    const picks = new Map(this.selected.get(id));
    picks.delete(depth);
    this.selected.set(id, picks);
    this.hooks.append(id, saved);
    return saved;
  };
  selectVersion = (id: string, depth: number, key: string) => {
    this.selected.set(id, new Map(this.selected.get(id)).set(depth, key));
    this.listeners.forEach((listener) => listener());
  };
  show = (id: string, key: string) => {
    const depth = this.getThread(id)?.findIndex((slot) => slot.keys.includes(key)) ?? -1;
    if (depth !== -1) this.selectVersion(id, depth, key);
  };
  remove = async (id: string) => this.hooks.remove(id);
  rename = async (id: string, title: string) => this.hooks.rename(id, title);
  pin = async (id: string, pinned: boolean) => this.hooks.pin(id, pinned);
  getShares = () => this.shares;
  keepShare = async (hash: string, link: NewLink | null) => {
    const others = this.shares.filter((s) => s.hash !== hash);
    const at = Math.floor(Date.now() / 1000);
    this.shares = link ? [{ hash, ...link, stopped: false, eventId: `share-${at}`, createdAt: at }, ...others] : others;
    this.listeners.forEach((listener) => listener());
  };
  sync = async (): Promise<SyncOutcome> => {
    await this.hooks.sync();
    return "ok";
  };
  writingKeys = () => undefined;
  instructions = () => this.told;
  setInstructions = async (text: string) => {
    this.told = text.trim();
    this.listeners.forEach((listener) => listener());
  };
}

/** It fills only what screens read of a history service. */
export const labHistory = (hooks: FakeHistoryHooks) =>
  new LabHistory(hooks) as unknown as FakeHistory;
