import React, { useCallback } from "react";
import type { Choice, useModelPick } from "../pick";
import { useAgain, useChipRef, type useUi } from "../ui";
import { useOpenChat } from "../openChat";
import { shortModelName } from "../format";
import type { Catalog } from "./useCatalog";
import { LEAVE_MS, NO_FILTERS, SHEET_LEAVE_MS, type Filters } from "./helpers";
import { fmt, parseKey, type Row } from "./catalog";
import { MOST_MODELS } from "@/features/chat/view";

export function useChoose({
  pick,
  asking,
  alsoOf,
  allOn,
  cat,
  ui,
  phone,
  only,
  draft,
  setDraft,
  say,
  onClose,
  favKeys,
  favIds,
  isFavRow,
  setQ,
  setF,
  setOnly,
  input,
  card,
  setView,
  onDetail,
  onList,
}: {
  pick: ReturnType<typeof useModelPick>;
  /** The models asked beside the one in use now. */
  asking: Choice[];
  /** Whether a row is asked beside the one in use; undefined where it cannot be. */
  alsoOf: (r: Row) => boolean | undefined;
  /** Turns back on every provider you turned off. */
  allOn: () => void;
  cat: Catalog;
  ui: ReturnType<typeof useUi>;
  phone: boolean;
  only: string | null;
  draft: { id: string; host: string | null } | null;
  setDraft: (d: { id: string; host: string | null } | null) => void;
  say: (t: string) => void;
  onClose: () => void;
  favKeys: string[];
  favIds: Set<string>;
  isFavRow: (r: Row) => boolean;
  setQ: (q: string) => void;
  setF: (f: Filters) => void;
  setOnly: (o: string | null) => void;
  input: React.RefObject<HTMLInputElement | null>;
  card: React.RefObject<HTMLDivElement | null>;
  setView: (v: "list" | "detail") => void;
  onDetail?: () => void;
  onList?: () => void;
}) {
  const chipRef = useChipRef();
  const { setAnswerAgain } = useAgain();
  const openChat = useOpenChat();
  /* ── actions ────────────────────────────────────────────────────────── */
  // on a phone the keyboard stays down: the chip takes focus instead of the field
  const refocusField = () =>
    requestAnimationFrame(() => (phone ? chipRef.current?.focus({ preventScroll: true }) : document.querySelector<HTMLTextAreaElement>(".island textarea")?.focus()));

  const commit = useCallback(
    (id: string, pin: string | null) => {
      if (pin) pick.pin(id, pin);
      pick.choose(pin ? { id, provider: pin } : { id });
    },
    [pick]
  );

  // the provider a row goes to as picked: the one its details chose, its own, or the one the list keeps to
  const pinOf = useCallback(
    (r: Row) => (draft?.id === r.model.id ? draft.host : r.pin ?? (only && cat.routesOf(r.model.id).some((x) => x.base === only) ? only : null)),
    [draft, only, cat]
  );

  const choose = useCallback(
    (r: Row, host?: string | null) => {
      const pin = host !== undefined ? host : pinOf(r);
      const route = cat.routeFor(r, pin);
      const fits = cat.fits(route);
      // opened to ask an answer again: it is asked with this model once the model is in use
      const again = fits ? ui.again : null;
      // the choice lands once the card has left: the whole app re-renders for a new model, and
      // doing that under the closing card steals its frames. Your message gets the keys back only
      // then, so an Enter in between never sends it on the model you left
      (document.activeElement as HTMLElement | null)?.blur();
      window.setTimeout(() => {
        commit(r.model.id, pin);
        // not if you went to another chat meanwhile: it would wait there and be asked much later
        if (again && again.chat === openChat.current()) setAnswerAgain(again);
        if (fits) refocusField();
      }, phone ? SHEET_LEAVE_MS : LEAVE_MS);
      setDraft(null);
      const name = shortModelName(r.model.name, r.model.id);
      onClose();
      if (!fits) {
        say(`${name} chosen. It needs ${fmt(cat.needFor(route))} sats to start, so add a few first.`);
        ui.setFace("pay");
        return;
      }
      say(again ? `${name} chosen, answering again` : `${name} chosen${pin ? ` on ${route.host}` : ""}, about ${fmt(cat.cost(route.model))} sats a message`);
    },
    [commit, cat, pinOf, say, onClose, draft, ui, phone, openChat, setAnswerAgain]
  );

  const toggleStar = useCallback(
    (r: Row) => {
      const name = shortModelName(r.model.name, r.model.id);
      const was = isFavRow(r);
      if (r.pin || favKeys.includes(r.key)) pick.toggle(r.key);
      else if (favIds.has(r.model.id)) favKeys.filter((k) => parseKey(k).id === r.model.id).forEach(pick.toggle);
      else pick.toggle(r.model.id);
      say(was ? `${name} removed from favorites` : `${name} added to favorites`);
    },
    [pick, favKeys, favIds, isFavRow, say]
  );

  // asked beside the model in use, up to MOST_MODELS in all
  const toggleAlso = useCallback(
    (r: Row) => {
      const name = shortModelName(r.model.name, r.model.id);
      const was = alsoOf(r);
      if (was === undefined) return;
      if (!was && asking.length >= MOST_MODELS - 1) return say(`Up to ${MOST_MODELS} models at once`);
      const pin = pinOf(r);
      pick.alsoAsk(pin ? { id: r.model.id, provider: pin } : { id: r.model.id }, asking);
      say(was ? `${name} no longer asked` : `${name} asked too`);
    },
    [pick, asking, alsoOf, pinOf, say]
  );

  const fund = useCallback(() => {
    onClose();
    ui.setFace("pay");
  }, [onClose, ui]);

  const clearAll = () => {
    setQ("");
    setF(NO_FILTERS);
    setOnly(null);
    input.current?.focus();
  };

  const push = useCallback(
    (v: "list" | "detail") => {
      setView(v);
      if (v === "detail") onDetail?.();
      else onList?.();
      requestAnimationFrame(() => {
        const target = v === "detail" ? card.current?.querySelector<HTMLElement>(".dt-back") : phone ? card.current : input.current;
        target?.focus({ preventScroll: true });
      });
    },
    [onDetail, onList, phone]
  );
  return { commit, choose, toggleStar, toggleAlso, fund, clearAll, allOn, push };
}
