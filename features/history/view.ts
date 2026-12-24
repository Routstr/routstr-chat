import { createContext, useContext, useSyncExternalStore } from "react";
import type { Conversation } from "@/types/chat";
import type { PnsKeys } from "@/lib/pns";
import {
  SYNC_KEY,
  flag,
  type HistoryService,
  type HistoryStatus,
} from "./service";
import type { ThreadSlot } from "./thread";
import type { SharedLink } from "./codec";

export type { HistoryService } from "./service";
export { titleOf, type ThreadSlot } from "./thread";
export type { SharedLink } from "./codec";

/** The active account's history; null while no account is signed in.
 *  Filled by the composition root (/lab fills it with its simulated chats). */
export const HistoryContext = createContext<HistoryService | null>(null);

export const useHistory = (): HistoryService | null =>
  useContext(HistoryContext);

const EMPTY: Conversation[] = [];
const idle = () => () => {};

function useHistoryValue<T>(
  read: (history: HistoryService) => T,
  fallback: T
): T {
  const history = useHistory();
  return useSyncExternalStore(
    history?.subscribe ?? idle,
    () => (history ? read(history) : fallback),
    () => fallback
  );
}

/** Every chat, newest first. */
export const useConversations = (): Conversation[] =>
  useHistoryValue((history) => history.getConversations(), EMPTY);

const NO_LINKS: SharedLink[] = [];

/** The chats shared by link and not yet stopped, newest first. */
export const useSharedLinks = (): SharedLink[] =>
  useHistoryValue((history) => history.getShares(), NO_LINKS);

/** True once this device's copy is on screen, or there is none to wait for
 *  (no account signed in). */
export const useHistoryLoaded = (): boolean =>
  useHistoryValue<HistoryStatus | null>((history) => history.getStatus(), null) !== "loading";

export const useThread = (
  conversationId: string | null
): ThreadSlot[] | undefined =>
  useHistoryValue(
    (history) =>
      conversationId ? history.getThread(conversationId) : undefined,
    undefined
  );

/** "Forget chats after 7 days" for the key in use (off, and cannot be set, with none signed in). */
export function useForgetSetting(): [boolean, (on: boolean) => void] {
  const history = useHistory();
  const on = useHistoryValue((h) => h.forgetting(), false);
  return [on, (next) => history?.setForgetting(next)];
}

/** What the person asks every model to follow, on every device of the key
 *  (empty, and cannot be set, with none signed in). */
export function useInstructions(): [string, (text: string) => Promise<void> | undefined] {
  const history = useHistory();
  const text = useHistoryValue((h) => h.instructions(), "");
  return [text, (next) => history?.setInstructions(next)];
}

/** The account's history keys, for encrypted files on Blossom. */
export const useHistoryKeys = (): PnsKeys | undefined =>
  useHistoryValue((history) => history.writingKeys(), undefined);

const syncListeners = new Set<() => void>();
const readSync = () => flag(window.localStorage, SYNC_KEY, true);

export function useSyncSetting(): [boolean, (on: boolean) => void] {
  const history = useHistory();
  const on = useSyncExternalStore(
    (listener) => {
      syncListeners.add(listener);
      return () => syncListeners.delete(listener);
    },
    readSync,
    () => true
  );
  const set = (next: boolean) => {
    window.localStorage.setItem(SYNC_KEY, JSON.stringify(next));
    syncListeners.forEach((listener) => listener());
    if (next) history?.sync().catch(() => {});
  };
  return [on, set];
}
