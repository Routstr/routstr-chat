"use client";

import { useState } from "react";
import { useCatalogService } from "@/features/catalog/view";
import { Icon } from "../icons";
import { useUi } from "../ui";
import type { Filters } from "./helpers";
import type { Scope } from "./catalog";

export default function Empty({
  scope,
  q,
  f,
  only,
  balance,
  onClear,
  onFund,
  onUseAll,
}: {
  scope: Scope;
  q: string;
  f: Filters;
  only: string | null;
  balance: number;
  onClear: () => void;
  onFund: () => void;
  onUseAll: () => void;
}) {
  const catalog = useCatalogService();
  const ui = useUi();
  const [asking, setAsking] = useState(false);
  const query = q.trim();
  const anyFilter = f.fits || f.priv || f.images || !!only;
  // no search and no filter, yet nothing: no provider answered, or every one is off (by hand, or
  // by a review check that failed)
  if (!query && !anyFilter && scope === "all" && !catalog?.allOff())
    return (
      <div className="mp-empty">
        <Icon name="servers" size={22} />
        <p className="e-t">No provider answered</p>
        <p className="e-s">Check your connection, then try again.</p>
        <div className="e-row">
          <button
            className="soft sm"
            type="button"
            disabled={asking}
            onClick={() => {
              setAsking(true);
              void catalog?.refresh().finally(() => setAsking(false));
            }}
          >
            {asking ? "Asking" : "Try again"}
          </button>
        </div>
      </div>
    );
  if (!query && !anyFilter && scope === "all")
    return (
      <div className="mp-empty">
        <Icon name="servers" size={22} />
        <p className="e-t">No providers to ask</p>
        <p className="e-s">Turn on a provider you trust to see its models.</p>
        <div className="e-row">
          {!!catalog?.getSnapshot().turnedOff.length && (
            <button className="soft sm" type="button" onClick={onUseAll}>Restore approved</button>
          )}
          <button className="prime sm" type="button" onClick={() => ui.openSettings("models")}>Choose providers</button>
        </div>
      </div>
    );
  if (f.fits && !query)
    return (
      <div className="mp-empty">
        <Icon name="wallet" size={22} />
        <p className="e-t">Nothing fits {Math.floor(balance).toLocaleString("en-US")} sats yet</p>
        <p className="e-s">Every model here needs a little more to start.</p>
        <div className="e-row">
          <button className="soft sm" type="button" onClick={onClear}>Show all</button>
          <button className="prime sm" type="button" onClick={onFund}>Add funds</button>
        </div>
      </div>
    );
  if (!query)
    return (
      <div className="mp-empty">
        <Icon name="search" size={22} />
        <p className="e-t">Nothing matches these filters</p>
        <p className="e-s">Turn one or two off and more models show up.</p>
        <div className="e-row">
          <button className="soft sm" type="button" onClick={onClear}>Clear filters</button>
        </div>
      </div>
    );
  return (
    <div className="mp-empty">
      <Icon name="search" size={22} />
      <p className="e-t">Nothing called “{query}”</p>
      <p className="e-s">Try a maker, like Anthropic or Qwen{anyFilter ? ", or loosen the filters" : ""}.</p>
      <div className="e-row">
        <button className="soft sm" type="button" onClick={onClear}>{anyFilter ? "Clear search and filters" : "Clear search"}</button>
      </div>
    </div>
  );
}
