"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useCatalogModels, useCatalogService } from "@/features/catalog/view";
import { getStorageItem, setStorageItem } from "@/utils/storageUtils";
import { Icon } from "../icons";
import { useUi } from "../ui";
import { useModelPick } from "../pick";
import { MOST_MODELS } from "@/features/chat/view";
import { useChatModel } from "../useChatModel";
import Details from "./Details";
import type { Catalog } from "./useCatalog";
import { SORTS, answers, paints, type Row, type Scope, type SortKey } from "./catalog";
import { NO_FILTERS, nounFor, type Filters } from "./helpers";
import { useSections } from "./useSections";
import { useListGlide } from "./useListGlide";
import { useMakerRail } from "./useMakerRail";
import { useChoose } from "./useChoose";
import { usePlacement, type Spot } from "./usePlacement";
import { useOpenClose } from "./useOpenClose";
import { useKeys } from "./useKeys";
import { useDetail } from "./useDetail";
import { useSortMenu } from "./useSortMenu";
import { useFacts } from "./useFacts";
import Search from "./Search";
import MakerRail from "./MakerRail";
import Tools from "./Tools";
import SortMenu from "./SortMenu";
import List from "./List";
import Asked, { askAll } from "./Asked";

const ROWS_STEP = 60;
const SCOPE = "modelSelectorScope";
const FILTERS = "modelSelectorFilters";
const ONLY = "modelSelectorOnly";
const readSort = (): SortKey => {
  const v = getStorageItem<string>("modelSelectorSort", "latest");
  return SORTS.some((s) => s.key === v) ? (v as SortKey) : "latest";
};

export default function Picker({
  cat,
  at,
  open,
  phone,
  onClose,
  onGone,
  onDetail,
  onList,
}: {
  cat: Catalog;
  /** where the card stands as it opens (none in a sheet) */
  at: Spot | null;
  open: boolean;
  phone: boolean;
  onClose: () => void;
  onGone: () => void;
  onDetail?: () => void;
  onList?: () => void;
}) {
  const pick = useModelPick();
  const catalog = useCatalogService();
  const { loading: modelsLoading } = useCatalogModels();
  const providersOn = useCallback(() => catalog?.allProvidersOn(), [catalog]);
  const ui = useUi();

  const card = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const glide = useRef<HTMLDivElement>(null);
  const railScroll = useRef<HTMLDivElement>(null);
  const railGlide = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const sortBtn = useRef<HTMLButtonElement>(null);
  const menuEl = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLParagraphElement>(null);

  const [q, setQ] = useState("");
  // the tab you picked last, kept for the next open
  const [scope, setScope] = useState<Scope>(() => getStorageItem<string>(SCOPE, "all"));
  // a tab picked while searching shows that tab: the search goes
  const chooseScope = useCallback((s: Scope) => {
    setScope(s);
    setStorageItem(SCOPE, s);
    setQ("");
  }, []);
  const [sort, setSort] = useState<SortKey>(readSort);
  const [dir, setDir] = useState<1 | -1>(() => (getStorageItem<string>("modelSelectorSortDirection", "desc") === "asc" ? -1 : 1));
  // Deals keep an order of their own, biggest deal first, and leave the sort of every other list alone
  const [dealSort, setDealSort] = useState<SortKey>("deal");
  const [dealDir, setDealDir] = useState<1 | -1>(1);
  const inDeals = scope === "deals";
  // a saved order this catalogue cannot offer (by deal with no deals about) reads as the usual one
  const offered = (k: SortKey) => cat.sorts.some((s) => s.key === k);
  const listSort = inDeals ? (offered(dealSort) ? dealSort : "deal") : offered(sort) ? sort : "latest";
  const listDir = inDeals ? dealDir : dir;
  // the filters you set, kept for the next open like the tab and the sort
  const [onlyPick, setOnly] = useState<string | null>(() => getStorageItem<string | null>(ONLY, null));
  // a provider that serves none of these now shows every provider, until it is back
  const only = onlyPick && (modelsLoading || cat.hosts.some((h) => h.base === onlyPick)) ? onlyPick : null;
  const [f, setF] = useState<Filters>(() => ({ ...NO_FILTERS, ...getStorageItem<Partial<Filters>>(FILTERS, {}) }));
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "detail">("list");
  const [draft, setDraft] = useState<{ id: string; host: string | null } | null>(null);
  const [menu, setMenu] = useState(false);
  const { box, veilTop, veilOff, lay } = usePlacement({ at, phone, setView });

  useEffect(() => {
    setStorageItem("modelSelectorSort", sort);
    setStorageItem("modelSelectorSortDirection", dir < 0 ? "asc" : "desc");
    setStorageItem(FILTERS, f);
    setStorageItem(ONLY, onlyPick);
  }, [sort, dir, f, onlyPick]);

  const say = useCallback((t: string) => {
    const s = status.current;
    if (!s) return;
    s.textContent = "";
    requestAnimationFrame(() => (s.textContent = t));
  }, []);

  const { favKeys, favIds, liveFavs, favScope, makerLabel, routeOf, searching, filtering, sections, flat, idxOf, isCurrent, isFavRow } = useSections({ configured: pick.configured, cat, q, f, only, sort: listSort, dir: listDir, scope });
  // a long list is drawn a step at a time, as it nears its end: never every row it has (hundreds of
  // models are tens of thousands of elements, too heavy for a phone)
  const [cap, setCap] = useState(ROWS_STEP);
  const { activeIdx, detailKey, setActive, goTo } = useListGlide({ flat, idxOf, filtering, isCurrent, activeKey, setActiveKey, q, scope, f, only, sort: listSort, dir: listDir, cat, makerLabel, say, listEl, glide, lay, rows: cap });
  // the active row is always drawn, a step past it: the model in use as the list opens, a row the keys reach
  if (activeIdx + ROWS_STEP / 2 > cap) setCap(activeIdx + ROWS_STEP);
  const { strip, railItems, railOrder, edges, stripEdges, pickScope, railKey } = useMakerRail({ lay, cat, liveFavs, favScope, makerLabel, scope, searching, setScope: chooseScope, setActiveKey, railScroll, railGlide });
  // a tab this list no longer has (its last deal gone, no favorites, a maker nobody serves now): All
  if (!modelsLoading && !railOrder.includes(scope)) setScope("all");
  // a model is asked beside the one in use only where both answer in words, and never to ask an answer again
  const leadAnswers = !ui.again && cat.models.some((m) => m.id === cat.current.id && answers(m) && !paints(m));
  const { model: lead, others } = useChatModel();
  // by the id the list has them under now
  const asking = useMemo(() => others.map((o) => ({ ...o.choice, id: o.model.id })), [others]);
  const alsoOf = useCallback(
    (r: Row) => {
      if (!leadAnswers || !answers(r.model) || paints(r.model)) return undefined;
      return r.model.id === cat.current.id ? asking.length > 0 || undefined : asking.some((c) => c.id === r.model.id);
    },
    [leadAnswers, cat.current.id, asking]
  );
  // all of them once several are, the one in use first
  const asked = useMemo<Row[]>(
    () => (leadAnswers && lead && others.length ? [lead, ...others.map((o) => o.model)].map((m) => ({ key: m.id, model: m, pin: null })) : []),
    [leadAnswers, lead, others]
  );
  const { commit, choose, toggleStar, toggleAlso, fund, clearAll, allOn, push } = useChoose({
    pick, asking, alsoOf, allOn: providersOn, cat, ui, phone, only, draft, setDraft, say, onClose, favKeys, favIds, isFavRow, setQ, setF, setOnly, input, card, setView, onDetail, onList,
  });

  /* ── open, place, close ─────────────────────────────────────────────── */
  const { shown, entering, hints, setHints, leaveCard } = useOpenClose({ open, phone, card, input, onGone, onClose, setMenu });
  const { dRow, dHost, onBack, onStar, onAlso, onUse, onRoute } = useDetail({ detailKey, idxOf, flat, activeIdx, cat, asking, draft, setDraft, only, push, toggleStar, toggleAlso, choose, commit, say });
  const { onKey, onListMove, onListClick } = useKeys({
    menu, setMenu, sortBtn, onClose, input, card, view, lay, push, q, setQ, flat, activeIdx, on: flat[activeIdx] ?? (lay !== "one" || view === "detail" ? dRow : null), toggleStar, toggleAlso, railOrder, scope, pickScope, railScroll, setActive, choose, hints, setHints,
  });
  const { menuH, menuMore, setMenuMore, menuKey, pickSort } = useSortMenu({ menu, setMenu, listEl, sortBtn, menuEl, card, sort: listSort, setSort: inDeals ? setDealSort : setSort, setDir: inDeals ? setDealDir : setDir });

  const go = (r: Row) => {
    goTo(r);
    if (lay === "one") push("detail");
  };
  const drop = (r: Row) => {
    toggleAlso(r);
    // the details go on to one still asked, so Enter never chooses the one taken out
    const next = asked.find((x) => x.key !== r.key);
    if (next && dRow?.model.id === r.model.id) goTo(next, { scroll: false });
    if (document.activeElement !== input.current) (phone ? card : input).current?.focus({ preventScroll: true });
  };

  /* ── words ──────────────────────────────────────────────────────────── */
  const total = flat.length;
  // Favorites counts what is still starred, the same number the rail shows
  const favN = scope === "favorites" && !searching ? flat.filter(isFavRow).length : total;
  const noun = nounFor(favN, searching, scope, makerLabel);
  const onlyHost = only ? cat.hosts.find((h) => h.base === only)?.host ?? only : null;
  // nothing to show here yet, while a provider may still bring it
  const loading = modelsLoading && !total;
  const bal = (
    <>
      <Icon name="wallet" size={14} />
      {cat.node ? <span>Paid by your node</span> : <span className="bal-t"><span>{Math.floor(cat.balance).toLocaleString("en-US")}</span> sats</span>}
    </>
  );

  const facts = useFacts(cat, routeOf, only, listSort);
  const more = useCallback(() => setCap((c) => (c < total ? c + ROWS_STEP : c)), [total]);

  const hidden = lay === "one" && view === "detail";
  const cardAttrs = {
    "data-lay": lay,
    "data-open": shown ? "" : undefined,
    "data-entering": entering ? "" : undefined,
    "data-q": q ? "" : undefined,
    "data-strip": strip ? "" : undefined,
    "data-menu": menu ? "" : undefined,
    "data-none": !total && !loading && !dRow ? "" : undefined,
    "data-loading": loading ? "" : undefined,
    "data-hints": hints ? "" : undefined,
    "data-view": view,
    "data-sheet": phone ? "" : undefined,
  };

  const panelEl = typeof document !== "undefined" ? document.querySelector<HTMLElement>("[data-furniture='panel']") : null;

  const body = (
    <>
      <Search phone={phone} hidden={hidden} input={input} total={total} activeIdx={activeIdx} q={q} setQ={setQ} setActiveKey={setActiveKey} again={!!ui.again} onFocus={onDetail} onBlur={onList} />

      <MakerRail hidden={hidden} railScroll={railScroll} railGlide={railGlide} strip={strip} edges={edges} stripEdges={stripEdges} railKey={railKey} loading={loading} railItems={railItems} scope={scope} searching={searching} pickScope={pickScope} />

      <Tools tools={tools} f={f} setF={setF} inert={hidden} />

      <div className="mp-head" inert={hidden}>
        {total > 0 || loading ? (
          <p className="mp-scope">
            {loading ? "Loading models" : (<><span className="sc-n">{favN}</span> {noun}{onlyHost ? ` on ${onlyHost}` : ""}</>)}
          </p>
        ) : null}
        <SortMenu menu={menu} setMenu={setMenu} sortBtn={sortBtn} menuEl={menuEl} menuH={menuH} menuMore={menuMore} setMenuMore={setMenuMore} menuKey={menuKey} pickSort={pickSort} sort={listSort} dir={listDir} cat={cat} only={only} setOnly={setOnly} />
        {(f.fits || f.priv || f.images || !!only) && total > 0 && (
          <button className="sc-x" type="button" onClick={clearAll}>Clear</button>
        )}
        <span className="mp-hbal">{bal}</span>
      </div>

      <List
        listEl={listEl} glide={glide} hidden={hidden} total={total} loading={loading} sections={sections} cap={cap} more={more} facts={facts}
        isFavRow={isFavRow} isCurrent={isCurrent} alsoOf={alsoOf} full={asking.length >= MOST_MODELS - 1} activeIdx={activeIdx} phone={phone} q={q} scope={scope} f={f} only={only}
        cat={cat} clearAll={clearAll} fund={fund} allOn={allOn} onListMove={onListMove} onListClick={onListClick}
      />

      <footer className="mp-foot" data-asked={asked.length ? "" : undefined} inert={hidden}>
        {asked.length ? (
          <>
            <Asked rows={asked} onGo={go} onDrop={drop} />
            {lay === "one" && <button className="dt-use" type="button" onClick={() => choose(asked[0])}>{askAll(asked.length)}</button>}
          </>
        ) : (
          <>
            <span className="mp-bal">{bal}</span>
            <span className="mp-note">
              <span className="keys" aria-hidden="true">↑ ↓ to move, Enter to use, Esc to close</span>
            </span>
          </>
        )}
      </footer>

      <Details
        cat={cat}
        row={dRow}
        host={dHost}
        inUse={!!dRow && dRow.model.id === cat.current.id}
        fav={!!dRow && isFavRow(dRow)}
        also={dRow ? alsoOf(dRow) : undefined}
        asked={ui.again ? 1 : asking.length + 1}
        lay={lay}
        loading={loading}
        onStar={onStar}
        onAlso={onAlso}
        onRoute={onRoute}
        onUse={onUse}
        onFund={onUse}
        onBack={onBack}
        say={say}
      />
    </>
  );

  return (
    <>
      {!phone && !veilOff && panelEl && createPortal(
        <div className="mp-veil" data-open={shown ? "" : undefined} style={{ top: veilTop }} aria-hidden="true" />,
        panelEl
      )}
      <div
        ref={card}
        className="mp"
        role={phone ? undefined : "dialog"}
        aria-label={phone ? undefined : "Choose a model"}
        tabIndex={-1}
        style={phone ? undefined : box}
        onKeyDown={onKey}
        {...cardAttrs}
      >
        {/* Tab past either end leaves the card for the chip that opened it */}
        {!phone && <span className="sr" tabIndex={0} onFocus={leaveCard} />}
        {body}
        {!phone && <span className="sr" tabIndex={0} onFocus={leaveCard} />}
        <p className="sr" role="status" aria-live="polite" ref={status} />
      </div>
    </>
  );
}
