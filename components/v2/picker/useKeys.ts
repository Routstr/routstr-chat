import React, { useRef } from "react";
import { useGiveBack } from "../ui";
import type { Lay } from "./Details";
import type { Row, Scope } from "./catalog";

export function useKeys({
  menu,
  setMenu,
  sortBtn,
  onClose,
  input,
  card,
  view,
  lay,
  push,
  q,
  setQ,
  flat,
  activeIdx,
  on,
  toggleStar,
  toggleAlso,
  railOrder,
  scope,
  pickScope,
  railScroll,
  setActive,
  choose,
  hints,
  setHints,
}: {
  menu: boolean;
  setMenu: (m: boolean) => void;
  sortBtn: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  input: React.RefObject<HTMLInputElement | null>;
  card: React.RefObject<HTMLDivElement | null>;
  view: "list" | "detail";
  lay: Lay;
  push: (v: "list" | "detail") => void;
  q: string;
  setQ: (q: string) => void;
  flat: Row[];
  activeIdx: number;
  /** What the keys act on: the active row, or the model whose details show. */
  on: Row | null;
  toggleStar: (r: Row) => void;
  toggleAlso: (r: Row) => void;
  railOrder: string[];
  scope: Scope;
  pickScope: (id: Scope, el?: HTMLElement | null) => void;
  railScroll: React.RefObject<HTMLDivElement | null>;
  setActive: (i: number, o?: { scroll?: boolean }) => void;
  choose: (r: Row, host?: string | null) => void;
  hints: boolean;
  setHints: (h: boolean) => void;
}) {
  const giveBack = useGiveBack();
  /* ── keys ───────────────────────────────────────────────────────────── */
  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (menu) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMenu(false);
        sortBtn.current?.focus();
        return;
      }
      if (t.closest?.(".mp-menu")) return;
    }
    // an IME is composing: its keys are its own
    if (e.nativeEvent.isComposing) return;
    const inList = t === input.current || t === card.current || !!t.closest?.(".mp-list");
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (view === "detail" && lay === "one") return push("list");
      if (q && t === input.current) return setQ("");
      onClose();
      giveBack();
      return;
    }
    if (e.key === "ArrowLeft" && lay === "one" && view === "detail" && !t.closest?.(".rte")) {
      e.preventDefault();
      return push("list");
    }
    if (e.altKey && e.code === "KeyF") {
      e.preventDefault();
      if (on) toggleStar(on);
      return;
    }
    if (e.altKey && e.code === "KeyA") {
      e.preventDefault();
      if (on) toggleAlso(on);
      return;
    }
    if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const i = railOrder.indexOf(scope);
      const j = (i + (e.key === "ArrowDown" ? 1 : -1) + railOrder.length) % railOrder.length;
      pickScope(railOrder[j], railScroll.current?.querySelector<HTMLElement>(`[data-co="${railOrder[j]}"]`));
      return;
    }
    if (!inList) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive(activeIdx + (e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      setActive(activeIdx + (e.key === "PageDown" ? 8 : -8));
    } else if (e.key === "Enter" && on) {
      e.preventDefault();
      choose(on);
    } else if (
      e.key === "ArrowRight" &&
      lay === "one" &&
      on &&
      (t !== input.current || input.current.selectionStart === input.current.value.length)
    ) {
      e.preventDefault();
      push("detail");
    }
  };

  /* ── pointer over the list ──────────────────────────────────────────── */
  const hoverT = useRef(0);
  const was = useRef({ x: 0, y: 0 });
  // on its way to the details, straight across the rows between
  const leaving = (e: React.PointerEvent) => {
    const { x, y } = was.current;
    was.current = { x: e.clientX, y: e.clientY };
    const d = card.current?.querySelector(".mp-detail")?.getBoundingClientRect();
    if (!d || e.clientX <= x) return false;
    const at = y + ((e.clientY - y) * (d.left - x)) / (e.clientX - x);
    return at > d.top && at < d.bottom;
  };
  const onListMove = (e: React.PointerEvent) => {
    if (hints) setHints(false);
    if (lay === "one" || e.pointerType === "touch") return;
    const off = leaving(e);
    const row = (e.target as HTMLElement).closest<HTMLElement>(".row");
    if (!row) return;
    const i = Number(row.dataset.i);
    window.clearTimeout(hoverT.current);
    if (i === activeIdx) return;
    // rest a moment first, so a fast sweep does not strobe the details, and a hand on its way to
    // a button there finds the model it left
    hoverT.current = window.setTimeout(() => row.matches(":hover") && setActive(i, { scroll: false }), off ? 240 : 34);
  };
  const onListClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const row = t.closest<HTMLElement>(".row");
    if (!row) return;
    const r = flat[Number(row.dataset.i)];
    if (!r) return;
    if (t.closest(".r-star")) return toggleStar(r);
    if (t.closest(".r-also")) return toggleAlso(r);
    if (t.closest(".r-more")) {
      setActive(Number(row.dataset.i), { scroll: false });
      return push("detail");
    }
    choose(r);
  };
  return { onKey, onListMove, onListClick };
}
