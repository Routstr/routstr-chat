import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from "react";
import type { RefundResult } from "@/features/payments/refund";
import type { PerReply, ReplyCosts, ReplyTime } from "./costs";
import { DEFAULT_FILE_SERVERS, type Files, type FileSync } from "./ports";
import type { RequestRun, RunSnapshot } from "./run";
import type { ChatService } from "./service";
export { MOST_MODELS } from "./service";

/** The signed-in account's chat, as the composition root provides it. */
export interface AccountChatView {
  chat: ChatService;
  costs: ReplyCosts;
  times: PerReply<ReplyTime>;
  refund(): Promise<RefundResult[]>;
  /** Publish returned coins before the user leaves this device. */
  publishWallet(): Promise<boolean>;
  /** Sats this account holds at providers, main's old shared credit too. */
  held: {
    subscribe(listener: () => void): () => void;
    get(): number;
    /** What its key at each provider holds, by address with the closing
     *  slash, the same object until that changes; null when the next message
     *  is paid by a remote node. */
    keys(): Readonly<Record<string, number>> | null;
    /** A refund, asked for or automatic, is bringing credit home. */
    returning(): boolean;
  };
  viewing(conversationId: string | null): void;
  /** The account's files: kept here, copied to Blossom. */
  files: Files;
}

export const AccountChatContext = createContext<AccountChatView | null>(null);

/** The active account's chat, or null when nobody is signed in. */
export const useAccountChat = (): AccountChatView | null =>
  useContext(AccountChatContext);

const none = () => () => {};

/** The first run of a conversation's latest turn, re-rendering at most once
 *  per frame. */
export function useRun(conversationId: string | null): RunSnapshot | undefined {
  const chat = useAccountChat()?.chat;
  const subscribe = useCallback(
    (listener: () => void) =>
      chat && conversationId ? chat.watch(conversationId, listener) : () => {},
    [chat, conversationId]
  );
  return useSyncExternalStore(
    subscribe,
    () =>
      conversationId ? chat?.getRuns(conversationId)[0]?.getSnapshot() : undefined,
    () => undefined
  );
}

const NO_RUNS: readonly RequestRun[] = [];

/** The runs of a conversation's latest turn, one for each model asked. */
export function useRuns(conversationId: string | null): readonly RequestRun[] {
  const chat = useAccountChat()?.chat;
  return useSyncExternalStore(
    chat?.subscribe ?? none,
    () => (chat && conversationId ? chat.getRuns(conversationId) : NO_RUNS),
    () => NO_RUNS
  );
}

/** One run as it stands, re-rendering at most once per frame. */
export function useRunOf(run: RequestRun | undefined): RunSnapshot | undefined {
  return useSyncExternalStore(
    run?.subscribe ?? none,
    () => run?.getSnapshot(),
    () => undefined
  );
}

/** A turn of this conversation has not saved its answer yet. */
export function useAsking(conversationId: string | null): boolean {
  const chat = useAccountChat()?.chat;
  return useSyncExternalStore(
    chat?.subscribe ?? none,
    () => Boolean(conversationId && chat?.asking(conversationId)),
    () => false
  );
}

/** The chat whose turn started last, until its answer is saved. */
export function useAnswering(): string | null {
  const chat = useAccountChat()?.chat;
  return useSyncExternalStore(
    chat?.subscribe ?? none,
    () => chat?.answering() ?? null,
    () => null
  );
}

/** A turn of this account has not finished paying yet. */
export function useBusy(): boolean {
  const chat = useAccountChat()?.chat;
  return useSyncExternalStore(
    chat?.subscribe ?? none,
    () => chat?.busy() ?? false,
    () => false
  );
}

/** Sats the active account holds at providers, until a refund brings them home. */
export function useHeldCredit(): number {
  const held = useAccountChat()?.held;
  return useSyncExternalStore(
    held?.subscribe ?? none,
    () => held?.get() ?? 0,
    () => 0
  );
}

/** Credit is on its way home from providers. */
export function useReturning(): boolean {
  const held = useAccountChat()?.held;
  return useSyncExternalStore(
    held?.subscribe ?? none,
    () => held?.returning() ?? false,
    () => false
  );
}

const NO_CREDIT: Readonly<Record<string, number>> = {};

/** What the active account's key at each provider will spend before the
 *  wallet, by address with the closing slash; null when no key is spent. */
export function useKeyCredit(): Readonly<Record<string, number>> | null {
  const held = useAccountChat()?.held;
  return useSyncExternalStore(
    held?.subscribe ?? none,
    () => (held ? held.keys() : NO_CREDIT),
    () => NO_CREDIT
  );
}

/** The account's file store; null while nobody is signed in. */
export const useFiles = (): Files | null => useAccountChat()?.files ?? null;

const SYNC_OFF: FileSync = { on: false, servers: DEFAULT_FILE_SERVERS };
const keepSync = () => {};

/** Whether files are copied to Blossom, and where; off while nobody is
 *  signed in (nothing uploads without the account's keys). */
export function useFileSync(): [FileSync, (change: Partial<FileSync>) => void] {
  const files = useFiles();
  const sync = useSyncExternalStore(
    files?.subscribe ?? none,
    () => files?.sync() ?? SYNC_OFF,
    () => SYNC_OFF
  );
  return [sync, files?.setSync ?? keepSync];
}

const noCosts: Record<string, number> = {};

/** What each reply of the active account cost, by reply event id. */
export function useReplyCosts(): Record<string, number> {
  const costs = useAccountChat()?.costs;
  return useSyncExternalStore(
    costs?.subscribe ?? none,
    () => costs?.getSnapshot() ?? noCosts,
    () => noCosts
  );
}

const noTimes: Record<string, ReplyTime> = {};

/** How each reply of the active account came, by reply event id: only the
 *  ones this browser asked for. */
export function useReplyTimes(): Record<string, ReplyTime> {
  const times = useAccountChat()?.times;
  return useSyncExternalStore(
    times?.subscribe ?? none,
    () => times?.getSnapshot() ?? noTimes,
    () => noTimes
  );
}

export { pricedRequest } from "./priced";
export type { ReplyTime } from "./costs";
export { editedOf, questionOf } from "./question";
export type { ChatModel, FileSync, PictureChoice } from "./ports";
export { DEFAULT_FILE_SERVERS, isPictureType } from "./ports";
export { DECLINED } from "./run";
export type { RequestRun, RunSnapshot } from "./run";
