"use client";

import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useConversations, useHistoryLoaded } from "@/features/history/view";
import { useSession } from "@/features/session/view";
import { codeIn } from "@/features/share/view";
import { showQuery } from "./address";

/* Which chat is open in this tab. Each account keeps its own: a switch opens
   that account's last chat here, or a new one. A ?chatId= link wins when the
   page loads, and the address follows the open chat. A shared chat's link
   (#share=) shows that chat over it, until one of your own opens. */

export interface OpenChat {
  /** The open chat; null is a new chat not yet asked. */
  id: string | null;
  /** Opens a chat; with `at`, that message comes into view (a search hit). */
  open: (id: string, at?: string) => void;
  /** The message to bring into view once its chat shows, until `reached`. */
  target: { chat: string; message: string } | null;
  reached: () => void;
  openNew: () => void;
  /** The open chat now, for code that runs after an await. */
  current: () => string | null;
  /** The code of the shared chat on screen, or null. */
  shared: string | null;
}

const OpenChatContext = createContext<OpenChat | null>(null);

export function useOpenChat(): OpenChat {
  const v = useContext(OpenChatContext);
  if (!v) throw new Error("useOpenChat must be used inside OpenChatProvider");
  return v;
}

// this tab's last open chat per account; the page's own link counts only on the first mount
const tab = { lastOpen: new Map<string, string | null>(), linkTaken: false };

export function OpenChatProvider({ initial, children }: { initial?: string | null; children: React.ReactNode }) {
  const params = useSearchParams();
  const linked = params.get("chatId");
  // the same key added twice is two accounts, each with its own chats
  const owner = useSession().accountId ?? "";
  const conversations = useConversations();
  const loaded = useHistoryLoaded();

  const [fromLink] = useState(() => initial === undefined && !tab.linkTaken && !!linked);
  const [id, setId] = useState<string | null>(() => {
    if (initial !== undefined) return initial;
    if (fromLink && linked) return linked;
    return tab.lastOpen.get(owner) ?? null;
  });
  useEffect(() => {
    tab.linkTaken = true;
  }, []);
  // a linked chat this device does not have: the latest one opens instead, once there are chats
  // (a signed-out page, or history still coming in, waits with the link as it is)
  const [checked, setChecked] = useState(!fromLink);
  if (!checked && loaded && conversations.length > 0) {
    setChecked(true);
    if (id && !conversations.some((c) => c.id === id)) setId(conversations[0]?.id ?? null);
  }

  const now = useRef(id);
  useLayoutEffect(() => {
    now.current = id;
  });
  useEffect(() => {
    tab.lastOpen.set(owner, id);
  }, [owner, id]);

  // the address follows: ?chatId= names the open chat, or goes for a new one
  const qs = params.toString();
  useEffect(() => {
    if (initial !== undefined) return;
    const p = new URLSearchParams(qs);
    if ((p.get("chatId") ?? null) === id) return;
    if (id) p.set("chatId", id);
    else p.delete("chatId");
    showQuery(p.toString());
  }, [id, qs, initial]);

  // a shared chat's link, at load or pasted into this tab's address; once it is left, it leaves the address too
  const [shared, setShared] = useState(() => codeIn(window.location.hash));
  useEffect(() => {
    const follow = () => setShared(codeIn(window.location.hash));
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  useEffect(() => {
    if (!shared && codeIn(window.location.hash)) window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }, [shared]);

  const [target, setTarget] = useState<OpenChat["target"]>(null);
  const open = useCallback((next: string, at?: string) => {
    now.current = next;
    setId(next);
    setShared(null);
    setTarget(at ? { chat: next, message: at } : null);
  }, []);
  const reached = useCallback(() => setTarget(null), []);
  const openNew = useCallback(() => {
    now.current = null;
    setId(null);
    setShared(null);
  }, []);
  const current = useCallback(() => now.current, []);
  const value = useMemo(() => ({ id, open, openNew, current, target, reached, shared }), [id, open, openNew, current, target, reached, shared]);
  return <OpenChatContext.Provider value={value}>{children}</OpenChatContext.Provider>;
}
