import { createContext, useCallback, useContext, useMemo } from "react";
import { useOpenChat } from "../openChat";
import { useCatalogService } from "@/features/catalog/view";
import { useThread } from "@/features/history/view";
import type { Model } from "@/types/models";
import { webSearchModels } from "@/lib/preconfiguredModels";
import { keyOf } from "../pick";
import { useDraft } from "../ui";
import { useChatModel } from "../useChatModel";
import { useMoney, usePayable } from "../useMoney";
import { textOf } from "../format";
import { estimateSats, promptTokens } from "../price";
import { useListed } from "../useListed";
import { baseKey, hostOf, makerTabs, parseKey, priceScale, SORTS, type Route, type Row } from "./catalog";
import { offList, smartsOf } from "./deals";

/** Development only: the lab hands the picker a catalogue with providers, so
 *  every state can be seen without touching the real provider cache. */
export interface CatalogStandIn {
  routes: (id: string) => Route[];
  picks: string[];
}
export const CatalogStandInContext = createContext<CatalogStandIn | null>(null);

/** Everything the picker reads, in one place: models, who serves them, what a
 *  message costs on each, what you can afford, what is in use. */
export function useCatalog() {
  const catalog = useCatalogService();
  const { models, model: selectedModel, chosen, routed } = useChatModel();
  const slots = useThread(useOpenChat().id);
  const { text } = useDraft();
  const standIn = useContext(CatalogStandInContext);
  const money = useMoney();
  const payable = usePayable();

  // the same estimate the composer shows: this conversation plus the draft
  const history = useMemo(() => (slots ?? []).map((s) => textOf(s.displayed.content)).join(" "), [slots]);
  const tokens = useMemo(() => promptTokens(history, text), [history, text]);
  const { pictureRates } = useListed();
  const cost = useCallback((m: Model | null | undefined) => estimateSats(m, tokens, m ? pictureRates[m.id] : undefined), [tokens, pictureRates]);


  // cheapest first, the order the router tries them in. Ranking rescans the
  // whole discovery cache, so each model is ranked once per change of the list.
  const routesById = useMemo(() => {
    const rank = (id: string): Route[] =>
      standIn
        ? standIn.routes(id)
        : (catalog?.routes(id) ?? []).map((r) => {
            const model = r.model as unknown as Model;
            return { base: baseKey(r.baseUrl), host: hostOf(r.baseUrl, model), model };
          });
    return new Map(models.map((m) => [m.id, rank(m.id)]));
  }, [models, catalog, standIn]);
  const routesOf = useCallback((id: string) => routesById.get(id) ?? [], [routesById]);
  // every provider that serves at least one of these models, for "Only from"
  const hosts = useMemo(() => {
    const seen = new Map<string, string>();
    routesById.forEach((rs) => rs.forEach((r) => seen.set(r.base, r.host)));
    return [...seen].map(([base, host]) => ({ base, host })).sort((a, b) => a.host.localeCompare(b.host));
  }, [routesById]);

  /** The provider a row speaks for: its pin, the "Only from" host, or where
   *  the SDK sends it (the cheapest until it says). A pin whose provider is
   *  gone resolves to what that provider last listed, never to someone else's
   *  price. */
  const routeFor = useCallback(
    (row: Row, host: string | null = null, only: string | null = null): Route => {
      const rs = routesOf(row.model.id);
      const want = host ?? row.pin ?? only;
      const sdk = routed[row.model.id];
      const hit = want ? rs.find((r) => r.base === want) : ((sdk && rs.find((r) => r.base === baseKey(sdk))) || rs[0]);
      if (hit) return hit;
      if (want && !standIn) {
        const listed = catalog?.listedAt(want, row.model.id);
        if (listed) return { base: want, host: hostOf(want, listed), model: listed };
      }
      return rs[0] ?? { base: "", host: hostOf(null, row.model), model: row.model };
    },
    [routesOf, catalog, standIn, routed]
  );

  const balance = money.total;
  // a message by this route goes to its provider, where a key may already hold credit; a pin
  // whose provider is gone is priced at its listing, but the message goes where the SDK sends it
  const goes = useCallback(
    (r: Route) => {
      const live = routesOf(r.model.id);
      if (live.some((x) => x.base === r.base)) return r.base;
      const sdk = routed[r.model.id];
      return ((sdk && live.find((x) => x.base === baseKey(sdk))) || live[0])?.base;
    },
    [routesOf, routed]
  );
  /** What the wallet must hold for a message by this route. */
  const needFor = useCallback((r: Route) => payable.takes(r.model, goes(r)), [payable, goes]);
  const fits = useCallback((r: Route) => payable.covers(r.model, goes(r)), [payable, goes]);
  /** What to add for a message by this route: only sats at a mint its provider takes count. */
  const shortFor = useCallback((r: Route) => Math.max(0, Math.ceil(needFor(r) - payable.spendable(goes(r)))), [needFor, payable, goes]);

  const scale = useMemo(
    () => priceScale(models.map((m) => cost(routesOf(m.id)[0]?.model ?? m))),
    [models, routesOf, cost]
  );

  const picks = useMemo(
    () => new Set(standIn ? standIn.picks : catalog?.picks() ?? []),
    // the discovery store hydrates late; re-read it whenever models change
    [standIn, catalog, models]
  );
  // the model lists by section, as the picker groups the catalogue
  const jobs = useMemo(
    () => (standIn ? [] : catalog?.jobs() ?? []),
    // read with the picks, as models change
    [standIn, catalog, models]
  );
  const tabOf = useMemo(() => makerTabs(models), [models]);
  const web = useMemo(() => new Set(webSearchModels), []);
  // how many models a message by their own provider would get below list price: the Deals tab's count
  const deals = useMemo(() => models.filter((m) => offList(routeFor({ key: m.id, model: m, pin: null }).model) !== null).length, [models, routeFor]);
  // the orders worth offering: by deal only with deals about, by smarts only with a model scored
  const sorts = useMemo(() => SORTS.filter((s) => (s.key === "deal" ? deals > 0 : s.key !== "smart" || models.some((m) => smartsOf(m.id)))), [deals, models]);

  // which provider the model in use is pinned to, if any
  const currentKey = chosen && keyOf(chosen);
  const current = useMemo(() => {
    const id = selectedModel?.id ?? null;
    const k = currentKey ? parseKey(currentKey) : null;
    const pin = k && k.id === id && k.base ? baseKey(k.base) : null;
    return { id, pin };
  }, [selectedModel?.id, currentKey]);

  // one object per real change, so memoised rows and details can hold still
  return useMemo(
    () => ({ models, routesOf, routeFor, cost, needFor, fits, shortFor, scale, picks, jobs, tabOf, deals, sorts, web, current, balance, node: money.node, hosts }),
    [models, routesOf, routeFor, cost, needFor, fits, shortFor, scale, picks, jobs, tabOf, deals, sorts, web, current, balance, money.node, hosts]
  );
}

export type Catalog = ReturnType<typeof useCatalog>;
