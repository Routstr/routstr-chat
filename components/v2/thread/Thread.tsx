"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useOpenChat } from "../openChat";
import { useCatalogModels } from "@/features/catalog/view";
import { DECLINED, useAccountChat, useAsking, useReplyCosts, useReplyTimes, useRuns } from "@/features/chat/view";
import { useHistory, useThread, type ThreadSlot } from "@/features/history/view";
import { useTurnActions } from "../useActions";
import { useAgain } from "../ui";
import { hitIn } from "./hit";
import { useChatModel } from "../useChatModel";
import { notesOf, useNotes } from "./useNotes";
import { shortModelName } from "../format";
import { paints } from "../picker/catalog";
import { Icon } from "../icons";
import { rootToken, tokenMs } from "../motion";
import { Answer } from "./answer/Answer";
import type { Go } from "./atoms/helpers";
import { Mine } from "./mine/Mine";
import { Tips } from "./Tips";
import Live from "./Live";
import { columnsOf, Together, type Column } from "./Together";
import Trouble from "./Trouble";
import { textOf } from "./content";

const NO_SLOTS: ThreadSlot[] = [];

/* ══ the thread ════════════════════════════════════════════════════════════ */
export default function Thread({ loadingFromUrl }: { loadingFromUrl: boolean }) {
  const { id: activeConversationId, target, reached } = useOpenChat();
  const { model: selectedModel, others, chosen, choose } = useChatModel();
  // every listed model, so a past reply from one the chat no longer offers keeps its name
  const { models } = useCatalogModels();
  // the versions picked live in history, so the model is sent the branch shown here
  const history = useHistory();
  const slots = useThread(activeConversationId) ?? NO_SLOTS;
  // the same branch with what each reply cost, then what the last requests left to say
  const costs = useReplyCosts();
  const times = useReplyTimes();
  const messages = useMemo(
    () => slots.map(({ displayed: m }) => (costs[m._eventId] === undefined ? m : { ...m, satsSpent: costs[m._eventId] })),
    [slots, costs]
  );
  const { notes, left } = useNotes(
    activeConversationId,
    slots.findLast((s) => s.displayed.role === "user")?.displayed._eventId,
    slots.at(-1)?.displayed._eventId
  );
  const modelOf = useCallback(
    (id?: string) => (id ? models.find((x) => x.id === id) ?? (selectedModel?.id === id ? selectedModel : undefined) : undefined),
    [models, selectedModel]
  );
  const modelName = useCallback((id?: string) => (id ? shortModelName(modelOf(id)?.name, id).toLowerCase() : "assistant"), [modelOf]);
  const fullName = useCallback((id?: string) => (id ? shortModelName(modelOf(id)?.name, id) : "assistant"), [modelOf]);
  const painted = useCallback((id?: string) => {
    const m = modelOf(id);
    return !!m && paints(m);
  }, [modelOf]);

  const liveHere = useAsking(activeConversationId);
  // the latest turn's runs: one, or one for each model asked at once
  const runs = useRuns(activeConversationId);
  // the stored answer and the streaming copy can overlap for a frame. Read, not
  // followed: the thread draws again when the stored one lands, and not per word
  const chat = useAccountChat()?.chat;
  const streamingText = (liveHere && activeConversationId && chat?.getRuns(activeConversationId)[0]?.getSnapshot().text) || "";
  // words history could not take: the run still holds them
  const unkept = !liveHere && left && !left._eventId ? left : null;
  // a stop shows on the answer itself; the note about one that broke off only under that version
  const noted = notes.length > 0 && (!left?._eventId || (left._ended === "cut" && left._eventId === slots.at(-1)?.displayed._eventId));

  // stable handlers, so memoised messages do not re-render on every token
  const slotsRef = useRef(slots);
  useLayoutEffect(() => {
    slotsRef.current = slots;
  });
  // another version is another message, so the turn remounts: the arrow you pressed keeps the keyboard
  const refocus = useRef<{ depth: number; label: string } | null>(null);
  const onVersion = useCallback<Go>(
    (depth, d) => {
      const slot = slotsRef.current[depth];
      if (!slot || !activeConversationId) return;
      const next = Math.min(slot.keys.length - 1, Math.max(0, slot.displayedIndex + d));
      const a = document.activeElement;
      if (a?.closest(".rd-vers")) refocus.current = { depth, label: a.getAttribute("aria-label") ?? "" };
      history?.selectVersion(activeConversationId, depth, slot.keys[next]);
    },
    [history, activeConversationId]
  );
  const actions = useTurnActions();
  const latest = useRef(actions.retry);
  useLayoutEffect(() => {
    latest.current = actions.retry;
  });
  const onRetry = useCallback((i: number, model?: string) => latest.current(i, model), []);
  const onShow = useCallback(
    (depth: number, key: string) => {
      const a = document.activeElement;
      if (a?.closest(".rd-vers")) refocus.current = { depth, label: a.getAttribute("aria-label") ?? "" };
      if (activeConversationId) history?.selectVersion(activeConversationId, depth, key);
    },
    [history, activeConversationId]
  );
  // one answer of several is the one you want: the chat goes on from it, and from now on its model alone
  // is asked
  const goOn = (depth: number, key: string, model: string) => {
    onShow(depth, key);
    if (!modelOf(model)) return void toast.error("That model is no longer listed.");
    choose(others.find((o) => o.model.id === model)?.choice ?? (chosen?.id === model ? chosen : { id: model }));
    if (window.matchMedia("(hover: hover)").matches) document.querySelector<HTMLTextAreaElement>(".island textarea")?.focus({ preventScroll: true });
  };
  // on a phone, the answer you turned to of each question's several, by its model: until something is asked again
  const [turned, setTurned] = useState<{ runs: typeof runs; to: Record<string, string> }>();
  const turnedTo = (of = "") => (turned?.runs === runs ? turned.to[of] : undefined);
  const turnTo = (of = "") => (model: string) => setTurned({ runs, to: { ...(turned?.runs === runs && turned.to), [of]: model } });
  // another model for an answer: the picker opens for it, and once the model it gives is in use
  // (so the retry below already sends to it) that answer is asked again
  const { ask, answerAgain, setAnswerAgain } = useAgain();
  const onRetryWith = useCallback(
    (i: number) => {
      if (activeConversationId) ask({ chat: activeConversationId, at: i });
    },
    [activeConversationId, ask]
  );
  useEffect(() => {
    if (!answerAgain) return;
    setAnswerAgain(null);
    if (answerAgain.chat === activeConversationId) latest.current(answerAgain.at);
  }, [answerAgain, activeConversationId, setAnswerAgain]);
  // which of your messages is open for editing; opening another chat closes it
  const [editing, setEditing] = useState<number | null>(null);
  const [editingIn, setEditingIn] = useState(activeConversationId);
  if (editingIn !== activeConversationId) {
    setEditingIn(activeConversationId);
    setEditing(null);
  }

  /* ── scrolling: the question rides at the top, the answer grows under it,
        and any scroll by you wins ─────────────────────────────────────────── */
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const r = refocus.current;
    if (!r) return;
    refocus.current = null;
    // a turn's index is its depth
    scroller.current?.querySelector<HTMLElement>(`[data-index="${r.depth}"] .rd-vers [aria-label="${r.label}"]`)?.focus({ preventScroll: true });
  });
  const [reserve, setReserve] = useState(0);
  const follow = useRef(false);
  const userScrolled = useRef(false);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  // "the way back" changes rarely: an update only when it does, never once per frame
  const awayNow = useRef(false);
  const showAway = useCallback((v: boolean) => {
    if (awayNow.current === v) return;
    awayNow.current = v;
    setAway(v);
  }, []);
  // a scroll this thread made itself (following an answer, a phone's ride):
  // the scroll handler leaves it alone, since nothing about the reader changed
  const ours = useRef(false);
  const riding = useRef(false);
  // the browser reports a scroll before the next frame's callbacks: a scroll
  // that moved nothing reports none, so the mark never outlives its frame
  const scrollOurs = useCallback((el: HTMLElement, top: number) => {
    ours.current = true;
    el.scrollTop = top;
    requestAnimationFrame(() => {
      ours.current = false;
    });
  }, []);
  const lastUserKey = useRef<string | null>(null);
  const convRef = useRef<string | null | undefined>(undefined);

  const lastSlot = slots[slots.length - 1];
  const lastUserDepth = slots.findLastIndex((s) => s.displayed.role === "user");
  // the answers to the last question, a new one included
  const answerAt = lastUserDepth + 1;
  const lastUser = slots[lastUserDepth];
  const userKey = lastUser ? `${lastUserDepth}:${lastUser.displayed._createdAt}` : null;

  // a chat opened: straight to its end, no animation
  useLayoutEffect(() => {
    if (convRef.current === activeConversationId && !loadingFromUrl) return;
    convRef.current = activeConversationId;
    lastUserKey.current = userKey;
    setReserve(0);
    showAway(false);
    pinned.current = true;
    const el = scroller.current;
    if (el) scrollOurs(el, el.scrollHeight);
  }, [activeConversationId, loadingFromUrl, slots.length > 0]);

  // a search hit: once its chat shows, the message it was found in comes into
  // view (its version is shown first); one not on this thread leaves the end
  useLayoutEffect(() => {
    if (!target || target.chat !== activeConversationId || !slots.length) return;
    const hit = hitIn(slots, target.message);
    if (hit && "other" in hit && history) return history.selectVersion(target.chat, hit.other, target.message);
    if (hit && "shown" in hit) {
      pinned.current = false;
      scroller.current?.querySelector<HTMLElement>(`[data-index="${hit.shown}"]`)?.scrollIntoView({ block: "center" });
    }
    reached();
  }, [target, activeConversationId, slots]);

  // you sent something: make room under it and bring it to the top
  useLayoutEffect(() => {
    if (!userKey || userKey === lastUserKey.current) return;
    lastUserKey.current = userKey;
    if (!liveHere) return;
    const el = scroller.current;
    const q = el?.querySelector<HTMLElement>(`.rd-me[data-index="${lastUserDepth}"]`);
    if (!el || !q) return;
    const h = q.offsetHeight;
    setReserve(Math.max(0, el.clientHeight - h - 120));
    follow.current = false;
    requestAnimationFrame(() => {
      // a long question settles to its clamp a frame late: size the room
      // from the height it settled at, then scroll once that has committed
      const h2 = q.offsetHeight;
      if (h2 !== h) setReserve(Math.max(0, el.clientHeight - h2 - 120));
      requestAnimationFrame(() => el.scrollTo({ top: q.offsetTop - 28, behavior: "smooth" }));
    });
  }, [userKey, liveHere]);

  // a fold already handed its space back
  const folding = useRef(false);
  // the room left, read by the observer below: a new observer for every
  // change of it would measure the thread again on each frame of an answer
  const reserveNow = useRef(reserve);
  useLayoutEffect(() => {
    reserveNow.current = reserve;
  });
  // the answer outgrew the room we made: follow its tail, until you scroll
  useEffect(() => {
    const el = scroller.current;
    const box = inner.current;
    if (!el || !box) return;
    let lastH = box.offsetHeight;
    const ro = new ResizeObserver(() => {
      const h = box.offsetHeight;
      const grew = h - lastH;
      lastH = h;
      if (!grew) return;
      if (!liveHere) {
        // a picture landed in a chat you are reading at its end: stay at the end
        if (pinned.current && grew > 0) {
          scrollOurs(el, el.scrollHeight);
          showAway(false);
          return;
        }
        const gap = el.scrollHeight - reserveNow.current - (el.scrollTop + el.clientHeight);
        showAway(gap > 240);
        return;
      }
      if (grew < 0) {
        // the fold already paid for this; anything else that folds away
        // hands its space back as reserve, so nothing you are reading moves
        if (!folding.current) setReserve((r) => r - grew);
        return;
      }
      const tailBelow = box.offsetTop + h - (el.scrollTop + el.clientHeight);
      if (reserveNow.current > 0) {
        // eat the reserved space first
        setReserve((r) => Math.max(0, r - grew));
      }
      const toTail = () => {
        // following, the reader is at the tail: nothing to read again
        scrollOurs(el, el.scrollTop + tailBelow + 8);
        pinned.current = true;
        showAway(false);
      };
      if (tailBelow > 0 && follow.current) toTail();
      else if (tailBelow > 0 && tailBelow < 140 && !userScrolled.current) {
        follow.current = true;
        toTail();
      }
      // the answer grows below someone reading further up: the way back appears without a scroll
      else showAway(el.scrollHeight - reserveNow.current - (el.scrollTop + el.clientHeight) > 240);
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, [liveHere]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const release = () => {
      userScrolled.current = true;
      follow.current = false;
    };
    const onScroll = () => {
      // a scroll the thread made itself: where the reader is did not change
      if (ours.current) {
        ours.current = false;
        return;
      }
      // a keyboard ride is running: its transform is not the reader scrolling away (it is worked out
      // again from the settled layout when the ride ends)
      if (riding.current) return;
      const gap = el.scrollHeight - reserveNow.current - (el.scrollTop + el.clientHeight);
      showAway(gap > 240);
      pinned.current = gap < 24;
      if (gap < 24) userScrolled.current = false;
    };
    // reading back without a wheel: the keys that scroll up, or a grab of
    // the scrollbar (a press on the scroller outside its content box)
    const keys = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("textarea, input, [contenteditable]")) return;
      if (["PageUp", "ArrowUp", "Home"].includes(e.key) || (e.key === " " && e.shiftKey)) release();
    };
    const grab = (e: PointerEvent) => {
      if (e.target === el && (e.offsetX > el.clientWidth || e.offsetY > el.clientHeight)) release();
    };
    el.addEventListener("wheel", release, { passive: true });
    el.addEventListener("touchmove", release, { passive: true });
    el.addEventListener("keydown", keys);
    el.addEventListener("pointerdown", grab);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", release);
      el.removeEventListener("touchmove", release);
      el.removeEventListener("keydown", keys);
      el.removeEventListener("pointerdown", grab);
      el.removeEventListener("scroll", onScroll);
    };
  }, [showAway]);


  // the composer grew (a longer draft, attachments): the thread gives up the
  // height from its top, so the words you were reading at the end stay put
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let lastH = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const h = el.clientHeight;
      const phoneRide = (from: number, d: string) => {
        if (!inner.current || !window.matchMedia("(max-width: 760px)").matches || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        const ride = inner.current.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], {
          duration: tokenMs(d),
          easing: rootToken("--e-out") || "ease-out",
        });
        riding.current = true;
        // settled: pinned and away are read again from the real layout
        const settled = () => {
          riding.current = false;
          el.dispatchEvent(new Event("scroll"));
        };
        ride.finished.then(settled, () => (riding.current = false));
      };
      // the keyboard going down: the words ride down with the composer too (an exit, one step faster)
      if (h - lastH >= 40 && pinned.current) phoneRide(-(h - lastH), "--d-mid");
      if (h < lastH && pinned.current) {
        scrollOurs(el, el.scrollHeight - reserveNow.current - h);
        // a phone's keyboard: the words ride up with the composer (its FLIP) instead of leaping ahead
        if (lastH - h >= 40) phoneRide(lastH - h, "--d-move");
      }
      lastH = h;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onFold = useCallback((h: number, ms: number) => {
    if (!h) return;
    folding.current = true;
    setReserve((r) => r + h);
    window.setTimeout(() => {
      requestAnimationFrame(() => {
        folding.current = false;
        // settle once, to exactly what holds the scroll where it is
        const el = scroller.current;
        const box = inner.current;
        if (!el || !box) return;
        setReserve((r) => Math.max(0, Math.round(el.scrollTop + el.clientHeight - (box.offsetTop + box.offsetHeight))));
      });
    }, ms + 40);
  }, []);

  const toEnd = () => {
    const el = scroller.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: el.scrollHeight - reserve - el.clientHeight + 24, behavior: reduce ? "auto" : "smooth" });
    // the button leaves once used: the words take the keys again
    document.querySelector<HTMLTextAreaElement>(".island textarea")?.focus({ preventScroll: true });
  };

  // it belongs to the composer: centred over Send, measured on show and on resize
  const wrap = useRef<HTMLDivElement>(null);
  const [jumpX, setJumpX] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!away) return;
    const place = () => {
      const w = wrap.current?.getBoundingClientRect();
      const go = document.querySelector(".dock .go")?.getBoundingClientRect();
      if (!w || !go) return;
      const size = window.innerWidth <= 760 ? 44 : 36;
      setJumpX(Math.round(go.left + go.width / 2 - w.left - size / 2));
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [away]);

  // a model tried again beside other models' answers answers in its own column
  const tried = runs.length === 1 ? slots.find((s) => s.displayed.role === "assistant" && s.displayed._prevId === runs[0].parentId) : undefined;
  const inColumns = !!tried && !!columnsOf(tried, runs);
  // one model's turn ended in trouble: its card comes into view, unless you moved on meanwhile
  const asked = useRef<{ chat: string | null; top?: number } | null>(null);
  useEffect(() => {
    const el = scroller.current;
    const stayed = tried && tried !== lastSlot ? el?.scrollTop === asked.current?.top : !userScrolled.current;
    if (!liveHere && asked.current?.chat === activeConversationId && runs.length === 1 && stayed)
      el?.querySelector(".rd-sys.is-last")?.scrollIntoView({ block: "nearest" });
    asked.current = liveHere ? { chat: activeConversationId, top: el?.scrollTop } : null;
    userScrolled.current = false;
  }, [liveHere, activeConversationId]);
  // an earlier answer tried again and no new one came: why, under the one that stays
  const missed = tried && tried !== lastSlot && !inColumns && !liveHere ? runs[0].getSnapshot() : undefined;
  const why = missed && !missed.message ? notesOf([missed]) : [];
  const hideStoredTail =
    !inColumns && liveHere && lastSlot?.displayed.role === "assistant" && streamingText && textOf(lastSlot.displayed.content) === streamingText;
  // a question asked of several models: its answers stay in their columns until the last is in,
  // and the columns stay when none of them gave an answer, each with why and another try
  const together = runs.length > 1 && (liveHere || runs[0].parentId === lastSlot?.displayed._eventId);
  const hideAsked = together && liveHere && lastSlot?.displayed.role === "assistant" && lastSlot.displayed._prevId === lastUser?.displayed._eventId;
  const priced = (c: Column): Column => (c.shown && costs[c.shown._eventId] !== undefined ? { ...c, shown: { ...c.shown, satsSpent: costs[c.shown._eventId] } } : c);

  // messages already here when a chat opens arrive still; new ones rise in,
  // once: after its rise a turn is known, so a remount (another version) stays still
  const slotKeys = slots.map((s) => s.displayed._eventId);
  const [known, setKnown] = useState({ conv: activeConversationId, keys: new Set(slotKeys) });
  if (known.conv !== activeConversationId) setKnown({ conv: activeConversationId, keys: new Set(slotKeys) });
  const keyList = slotKeys.join(" ");
  useEffect(() => {
    if (slotKeys.every((k) => known.keys.has(k))) return;
    const t = window.setTimeout(() => setKnown((k) => ({ ...k, keys: new Set([...k.keys, ...slotKeys]) })), tokenMs("--d-move"));
    return () => window.clearTimeout(t);
  }, [keyList, known]);

  // one polite line for screen readers when an answer lands (trouble says
  // itself: it mounts as a status or an alert)
  const [said, setSaid] = useState("");
  const [wasLive, setWasLive] = useState(liveHere);
  if (wasLive !== liveHere) {
    setWasLive(liveHere);
    const last = slots[slots.length - 1]?.displayed;
    const ended = left ?? last;
    if (!liveHere && last?.role === "assistant") setSaid(`${fullName(ended._modelId)} ${ended._ended ? "stopped part way" : "answered"}.`);
  }

  return (
    <div className="thread-wrap" ref={wrap}>
    <Tips scope={wrap} />
    <p className="sr" aria-live="polite">
      {said}
    </p>
    <div className="thread scroll" ref={scroller}>
      <div className="thread-box">
      <div className="thread-in" ref={inner}>
        {loadingFromUrl && slots.length === 0 ? (
          <div className="ghost-lines" aria-label="Opening chat">
            <i /><i /><i />
          </div>
        ) : (
          slots.map((slot, depth) => {
            const msg = messages[depth];
            const isLast = depth === slots.length - 1 && !liveHere;
            if ((hideStoredTail || hideAsked) && depth === slots.length - 1) return null;
            const v = { depth, vAt: slot.displayedIndex + 1, vOf: slot.keys.length };
            const key = slot.displayed._eventId;
            if (msg.role === "user")
              return (
                <Mine key={key} msg={msg} index={depth} {...v} isLast={isLast} busy={liveHere}
                  editing={editing === depth} fresh={!known.keys.has(key)}
                  onVersion={onVersion} onEdit={setEditing} />
              );
            const columns = columnsOf(slot, runs);
            if (columns)
              return (
                <Together key={slot.keys[0]} depth={depth} columns={columns.map(priced)} lit={key} decided={depth < slots.length - 1 || (!others.length && selectedModel?.id === msg._modelId)} first={slot === tried ? runs[0].model : undefined}
                  times={times} seen={turnedTo(slot.displayed._prevId)} onSee={turnTo(slot.displayed._prevId)} live={false} isLast={isLast} busy={liveHere}
                  prompt="" nameOf={modelName} fullOf={fullName} paints={painted} onShow={(k) => onShow(depth, k)} onGoOn={(k, model) => goOn(depth, k, model)} onRetry={onRetry} onRetryWith={onRetryWith} onEdit={setEditing} />
              );
            if (textOf(msg.content).trim() === DECLINED)
              return <Trouble key={key} msgs={[msg]} index={depth} isLast={isLast} label={modelName(msg._modelId)} model={fullName(msg._modelId)} versions={{ at: v.vAt, of: v.vOf, go: (d) => onVersion(depth, d) }} onEdit={setEditing} />;
            return (
              <React.Fragment key={key}>
                <Answer msg={msg} time={times[msg._eventId]} index={depth} {...v} isLast={isLast} busy={liveHere}
                  label={modelName(msg._modelId)} full={fullName(msg._modelId)} painted={painted(msg._modelId)} onVersion={onVersion} onRetry={onRetry} onRetryWith={onRetryWith} />
                {slot === tried && why.length > 0 && (
                  <Trouble msgs={why} index={depth} isLast label={modelName(runs[0].model)} model={fullName(runs[0].model)} onEdit={setEditing} />
                )}
              </React.Fragment>
            );
          })
        )}
        {unkept && !inColumns && (
          <Answer msg={unkept} index={answerAt} depth={answerAt} vAt={1} vOf={1} isLast busy={false}
            label={modelName(unkept._modelId)} full={fullName(unkept._modelId)} painted={painted(unkept._modelId)} onVersion={onVersion} onRetry={onRetry} onRetryWith={onRetryWith} />
        )}
        {!liveHere && noted && !inColumns && (
          <Trouble msgs={notes} index={answerAt} isLast label={modelName(selectedModel?.id)} model={fullName(selectedModel?.id)} kept={left?._ended === "cut"} onEdit={setEditing} />
        )}
        {together ? (
          <Together
            key={userKey ?? "live"}
            depth={answerAt}
            columns={runs.map((run) => ({ model: run.model ?? "", keys: [], at: 0, run })).sort((a, b) => (a.model < b.model ? -1 : 1))}
            times={times}
            first={runs[0].model}
            seen={turnedTo(runs[0].parentId)}
            onSee={turnTo(runs[0].parentId)}
            live={liveHere}
            isLast
            busy={liveHere}
            prompt={lastUser ? textOf(lastUser.displayed.content) : ""}
            nameOf={modelName}
            fullOf={fullName}
            paints={painted}
            onShow={() => {}}
            onGoOn={() => {}}
            onRetry={onRetry}
            onRetryWith={onRetryWith}
            onEdit={setEditing}
          />
        ) : liveHere && !inColumns && (
          <Live
            key={userKey ?? "live"}
            run={runs[0]}
            label={modelName(runs[0]?.model ?? selectedModel?.id)}
            prompt={lastUser ? textOf(lastUser.displayed.content) : ""}
            makesImages={(modelOf(runs[0]?.model ?? selectedModel?.id)?.architecture?.output_modalities ?? []).includes("image")}
            onFold={onFold}
          />
        )}
      </div>
      </div>
      <div className="thread-foot" style={{ "--reserve": `${reserve}px` } as React.CSSProperties} />
    </div>
      <button
        className="rd-latest"
        onClick={toEnd}
        aria-label={liveHere ? "New words below. Go to the latest" : "Go to the latest message"}
        tabIndex={away ? 0 : -1}
        aria-hidden={!away || undefined}
        data-on={away && jumpX !== null ? "" : undefined}
        data-live={away && liveHere ? "" : undefined}
        style={{ left: jumpX ?? 0 }}
      >
        <Icon name="arrowDown" size={17} />
      </button>
    </div>
  );
}
