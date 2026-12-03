import React, { useMemo } from "react";
import type { Catalog } from "./useCatalog";
import { ctxK, draws, isPrivate, nameSaysPrivate, sees, type Row, type SortKey } from "./catalog";
import { offList, pct, smarts, smartsOf } from "./deals";

interface Facts {
  price: number;
  short: boolean;
  sub: React.ReactNode[];
}

/** `fn`, keeping each answer by its row's key. */
function byRow(fn: (r: Row) => Facts): (r: Row) => Facts {
  const known = new Map<string, Facts>();
  return (r) => {
    let facts = known.get(r.key);
    if (!facts) known.set(r.key, (facts = fn(r)));
    return facts;
  };
}

/** What a row says, worked out as it is first drawn and kept while what it
 *  says holds: a search or an arrow key draws rows again, it does not work
 *  them out again. */
export function useFacts(cat: Catalog, routeOf: (r: Row) => ReturnType<Catalog["routeFor"]>, only: string | null, sort: SortKey) {
  return useMemo(() => {
    const subOf = (r: Row, rt: ReturnType<Catalog["routeFor"]>): React.ReactNode[] => {
      const m = r.model;
      const bits: React.ReactNode[] = [];
      const host = r.pin;
      // the deal where this row's message goes, the price it shows
      const off = offList(rt.model);
      if (off) bits.push(<span className="r-deal">{pct(off)} below list</span>);
      if (host) bits.push(<>on <span className="h">{cat.routeFor(r, host).host}</span></>);
      // a list ordered by how clever its models are says so on each row
      const s = sort === "smart" || sort === "deal" ? smartsOf(m.id) : undefined;
      if (s) bits.push(smarts(s));
      if (isPrivate(m) && !nameSaysPrivate(m)) bits.push("private");
      if (draws(m)) bits.push("makes images");
      else if (cat.web.has(m.id)) bits.push("searches the web");
      else if (sees(m) && bits.length < 1) bits.push("sees images");
      const ctx = Number(m.context_length ?? 0);
      if (bits.length < 2 && ctx >= 200000) bits.push(`${ctxK(ctx)} context`);
      const n = cat.routesOf(m.id).length;
      if (!host && !only && bits.length < 2 && n > 1) bits.push(`${n} providers`);
      return bits.slice(0, 2);
    };
    return byRow((r) => {
      const rt = routeOf(r);
      return { price: cat.cost(rt.model), short: !cat.fits(rt), sub: subOf(r, rt) };
    });
  }, [cat, routeOf, only, sort]);
}
