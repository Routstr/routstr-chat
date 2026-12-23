"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAnswering, useBusy } from "@/features/chat/view";
import { useConversations, useHistory, useHistoryLoaded } from "@/features/history/view";
import { useObservableState } from "applesauce-react/hooks";
import { useAccountManager, useSession } from "@/features/session/view";
import { Icon } from "../icons";
import { useUi } from "../ui";
import { useOpenChat } from "../openChat";
import { groupByDay } from "../format";
import { useCountUp, useMoney } from "../useMoney";
import { useBalanceHeld } from "../gift/hold";
import { useSwitchAccount } from "../useSwitchAccount";
import Wallet from "../wallet/Wallet";
import { RoomsButton, RoomsMenu } from "./RoomMenu";
import { AccountMenu, nameOf } from "./AccountMenu";
import { BalanceButton } from "./BalanceButton";
import { Me } from "./Me";
import { ChatList } from "./ChatList";
import { Head } from "./Head";
import { cx, phoneNow } from "./helpers";
import { useArrivals } from "./useArrivals";
import { useBalance } from "./useBalance";
import { useDevice } from "./useDevice";
import { useDrawerFocus } from "./useDrawerFocus";
import { useFold } from "./useFold";
import { useGlide } from "./useGlide";
import { useGutter } from "./useGutter";
import { useListActions } from "./useListActions";
import { useLongTitles } from "./useLongTitles";
import { useRailHover } from "./railHover";
import { useRailKeys } from "./useRailKeys";
import { useRailTip } from "./useRailTip";
import { useSwipeRow } from "./useSwipeRow";
import { useTitleRoll } from "./useTitleRoll";
import { useTurn } from "./useTurn";
import { useUndoDelete } from "./useUndoDelete";
import { useUnread } from "./useUnread";

/* The rail card, chats side. It folds to a spine (the mark, New chat, search,
   the balance, the room and settings stay on it) while the reading panel grows
   into the room it gave up; nothing in the thread re-lays out. A deleted chat
   becomes a line you can take back for five seconds, where your eye already
   is. A cut title shows the rest of itself after a still moment. */

const goOf = (list: HTMLElement | null, id: string) => list?.querySelector<HTMLElement>(`.sb-row[data-id="${CSS.escape(id)}"] .sb-go`);

export default function Rail() {
  const { id: activeConversationId, open: loadConversation, openNew: startNewConversation } = useOpenChat();
  const liveId = useAnswering();
  const busy = useBusy();
  const conversations = useConversations();
  const history = useHistory();
  const conversationsLoaded = useHistoryLoaded();
  const isAuthenticated = useSession().pubkey !== null;
  const ui = useUi();
  const { isSidebarCollapsed, setIsSidebarCollapsed } = ui;
  const money = useMoney();
  // the number the wallet shows large: what this device has and what providers hold
  const shown = useCountUp(money.all, 900, useBalanceHeld());

  const root = useRef<HTMLElement>(null);
  const list = useRef<HTMLElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const clip = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null);
  const say = useCallback((t: string) => {
    const el = live.current;
    if (!el) return;
    el.textContent = "";
    window.setTimeout(() => (el.textContent = t), 30);
  }, []);

  const { phone, mac } = useDevice();
  const K = (k: string, shift = false) => (mac ? `${shift ? "⇧" : ""}⌘${k}` : `Ctrl ${shift ? "Shift " : ""}${k}`);
  const folded = isSidebarCollapsed && !phone;

  const finding = isAuthenticated && !conversationsLoaded;
  const none = !finding && conversations.length === 0;

  const [focusId, setFocusId] = useState<string | null>(null);
  /* ── rooms, accounts ────────────────────────────────────────────────── */
  const [rooms, setRooms] = useState(false);
  const [accounts, setAccounts] = useState(false);
  const closeMenus = useCallback(() => {
    setRooms(false);
    setAccounts(false);
  }, []);
  const { manager } = useAccountManager();
  const me = useObservableState(manager.active$);
  // here, not in the menu: a switch waits for a running reply to end, after the menu has gone
  const switchTo = useSwitchAccount();

  const { tipFor, hideTip, showTip, armTip } = useRailTip({ root, tip, list, folded, K, money });
  const { rollBack, armRoll } = useTitleRoll({ folded, showTip, hideTip });
  const { gone, remove, undo, finalise, ringOf } = useUndoDelete({
    root,
    conversations,
    activeConversationId,
    loadConversation,
    startNewConversation,
    hideTip,
    rollBack,
    say,
    setFocusId,
  });
  const unread = useUnread(liveId, activeConversationId);

  /* ── groups, arrivals ─────────────────────────────────────────────────── */
  const groups = useMemo(() => groupByDay(conversations), [conversations]);
  const { arriving, titled, arrivingList } = useArrivals({ list, finding, conversations, conversationsLoaded, isAuthenticated });
  const long = useLongTitles(list, groups, activeConversationId, phone);

  /* ── the keyboard: the list is one Tab stop ─────────────────────────── */
  const tabId =
    (focusId && conversations.some((c) => c.id === focusId) && gone.get(focusId) !== "gone" && focusId) ||
    activeConversationId ||
    groups[0]?.items[0]?.id ||
    null;

  const { edges, onScroll } = useGlide({ root, list, finding, activeConversationId, hideTip, rows: groups });
  const setFold = useFold({ root, list, shade, folded, isSidebarCollapsed, setIsSidebarCollapsed, hideTip, rollBack, closeMenus, edges, say });
  const turn = useTurn({ root, clip, shade, ui, folded, setFold, hideTip, closeMenus });
  const { delta, zero, waitN, balWait } = useBalance(money, isAuthenticated);
  const giftOff = !balWait && money.wallet <= 0;
  useGutter(list, root);
  useDrawerFocus(root, ui, phone);

  /* ── actions ────────────────────────────────────────────────────────── */
  const open = (id: string) => {
    setFocusId(id);
    loadConversation(id);
    ui.setDrawer(false);
  };
  // a pinned chat stays at the top of the list on every device, and is never forgotten for its age.
  // It moves group, so a new row stands in its place: the keys follow it there
  const refocus = useRef<string | null>(null);
  const pin = (id: string) => {
    const c = conversations.find((x) => x.id === id);
    if (!c) return;
    if (goOf(list.current, id)?.matches(":focus")) refocus.current = id;
    history
      ?.pin(id, !c.pinned)
      .then(() => say(c.pinned ? `${c.title || "Untitled"} unpinned` : `${c.title || "Untitled"} pinned`))
      .catch((error) => console.error("Could not pin the chat:", error))
      .finally(() => (refocus.current = null));
  };
  useLayoutEffect(() => {
    const id = refocus.current;
    const go = id ? goOf(list.current, id) : null;
    if (!go || go.matches(":focus")) return;
    refocus.current = null;
    // only from nowhere: the focus that moved on meanwhile stays where it went
    if (document.activeElement === document.body) {
      go.focus({ preventScroll: true });
      go.scrollIntoView({ block: "nearest" });
    }
  }, [groups]);
  const fresh = () => {
    startNewConversation();
    ui.setDrawer(false);
    ui.setFace("write");
  };

  useRailKeys({ ui, isSidebarCollapsed, setFold, turn, hideTip });
  const { swDown, swMove, swEnd, openRow, closeOpen, justSwiped } = useSwipeRow(ui);
  const { delAt, onListClick, onListKey, onListEnd } = useListActions({ list, remove, pin, undo, open, finalise, setFocusId, openRow, closeOpen, justSwiped });
  const { onRailOver, onRailMove, onRailOut, onListFocus, onListBlur } = useRailHover({ tip, folded, tipFor, armTip, hideTip, armRoll, rollBack, ringOf, delAt });

  const newCurrent = !finding && !activeConversationId;
  return (
    <aside
      className="rail sb"
      data-furniture="rail"
      aria-label="Chats and wallet"
      role={phone && ui.drawer ? "dialog" : undefined}
      aria-modal={phone && ui.drawer ? true : undefined}
      ref={root}
      data-fold={folded ? "" : undefined}
      inert={phone && !ui.drawer}
      onPointerOver={onRailOver}
      onPointerMove={onRailMove}
      onPointerOut={onRailOut}
      onPointerLeave={() => {
        hideTip();
        rollBack();
      }}
      onPointerDown={() => hideTip(true)}
    >
      <div className="card sb-card">
        <div className="sb-shade" ref={shade} aria-hidden="true" />
        <div className="sb-clip" ref={clip}>
          <div className="sb-clip-in">
            <div className="flip" data-side={ui.side}>
              <div className="face front" inert={ui.side !== "chats"}>
                <div className="sb-in">
                  <Head ui={ui} folded={folded} mac={mac} phone={phone} none={none} newCurrent={newCurrent} K={K} setFold={setFold} fresh={fresh} />
                  <nav
                    className={cx("sb-list", arrivingList && "is-arriving")}
                    aria-label="Chats"
                    ref={list}
                    inert={folded}
                    onScroll={onScroll}
                    onClick={onListClick}
                    onKeyDown={onListKey}
                    onFocus={onListFocus}
                    onBlur={onListBlur}
                    onTransitionEnd={onListEnd}
                    onPointerDown={swDown}
                    onPointerMove={swMove}
                    onPointerUp={swEnd}
                    onPointerCancel={swEnd}
                    onContextMenu={(e) => phoneNow() && (e.target as Element).closest(".sb-go") && e.preventDefault()}
                  >
                    <ChatList
                      finding={finding}
                      none={none}
                      groups={groups}
                      gone={gone}
                      arriving={arriving}
                      titled={titled}
                      arrivingList={arrivingList}
                      activeConversationId={activeConversationId}
                      liveId={liveId}
                      unread={unread}
                      long={long}
                      tabId={tabId}
                    />
                  </nav>
                  <button type="button" className="sb-spine" tabIndex={-1} aria-hidden="true" data-tipk="fold" onClick={() => setFold(false)}>
                    <Icon name="right" size={16} />
                  </button>
                  <footer className="sb-foot">
                    <BalanceButton money={money} shown={shown} zero={zero} balWait={balWait} waitN={waitN} delta={delta} onClick={() => turn("wallet")} />
                    <button
                      type="button"
                      className="sb-gift"
                      data-tipk="gift"
                      aria-label="Send a gift"
                      disabled={giftOff}
                      onClick={() => {
                        window.dispatchEvent(new Event("v2:wallet"));
                        window.dispatchEvent(new CustomEvent("v2:gift", { detail: { card: true } }));
                      }}
                    >
                      <span className="sb-gift-ico">
                        <Icon name="gift" size={24} />
                        <svg className="sb-gift-hat" viewBox="0 0 24 18" aria-hidden="true">
                          <path d="M4 11.8c2.2-4.7 5.6-7.7 9.4-8.6 1.4-.3 2.9-.2 3.5.8.8 1.3-.3 2.7-.8 4.2-.5 1.3-.7 2.7-.4 3.7-4.2-1.1-8-.9-11.7-.1Z" fill="#c93836" />
                          <path d="M2.8 11.2c3.9 1.6 8.8 1.5 13.5-.5l1 2.4c-4.8 2.1-10.3 2-14.7-.4l.2-1.5Z" fill="#fff8ed" />
                          <circle cx="17.4" cy="3.5" r="2.2" fill="#fff8ed" />
                        </svg>
                      </span>
                    </button>
                    <div className="sb-tools">
                      <RoomsButton open={rooms} onToggle={() => setRooms((o) => !o)} />
                      <button
                        type="button"
                        className="ghost sb-gear"
                        data-tipk="gear"
                        aria-haspopup={me ? "menu" : undefined}
                        aria-expanded={me ? accounts : undefined}
                        aria-label={me ? `${nameOf(me)}. Accounts and settings` : "Settings"}
                        onClick={() => (me ? setAccounts((o) => !o) : ui.openSettings())}
                      >
                        <Me />
                        {me && <span className="sb-me-n">{me.metadata?.name || "Account"}</span>}
                      </button>
                    </div>
                  </footer>
                </div>
              </div>
              <div className="face back" inert={ui.side !== "wallet"}>
                <Wallet />
              </div>
            </div>
          </div>
        </div>
      </div>
      {rooms && (
        <RoomsMenu
          onClose={(refocus) => {
            setRooms(false);
            if (refocus) root.current?.querySelector<HTMLElement>(".sb-sw")?.focus({ preventScroll: true });
          }}
        />
      )}
      {accounts && (
        <AccountMenu
          total={balWait || money.node ? null : money.all}
          busy={busy || liveId !== null}
          switchTo={switchTo}
          onClose={(refocus) => {
            setAccounts(false);
            if (refocus) root.current?.querySelector<HTMLElement>(".sb-gear")?.focus({ preventScroll: true });
          }}
        />
      )}
      <div className="sb-tip" ref={tip} aria-hidden="true" />
      <p className="sr" aria-live="polite" ref={live} />
    </aside>
  );
}
