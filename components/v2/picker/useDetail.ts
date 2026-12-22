import { useCallback, useMemo } from "react";
import type { Choice } from "../pick";
import { shortModelName } from "../format";
import type { Catalog } from "./useCatalog";
import type { Row } from "./catalog";

export function useDetail({
  detailKey,
  idxOf,
  flat,
  activeIdx,
  cat,
  asking,
  draft,
  setDraft,
  only,
  push,
  toggleStar,
  toggleAlso,
  choose,
  commit,
  say,
}: {
  detailKey: string | null;
  idxOf: Map<string, number>;
  flat: Row[];
  activeIdx: number;
  cat: Catalog;
  /** The models asked beside the one in use. */
  asking: Choice[];
  draft: { id: string; host: string | null } | null;
  setDraft: (d: { id: string; host: string | null } | null) => void;
  only: string | null;
  push: (v: "list" | "detail") => void;
  toggleStar: (r: Row) => void;
  toggleAlso: (r: Row) => void;
  choose: (r: Row, host?: string | null) => void;
  commit: (id: string, pin: string | null) => void;
  say: (t: string) => void;
}) {
  /* ── details for the active row, or for a model asked that this list does not have ── */
  const dRow = useMemo<Row | null>(() => {
    const row = flat[idxOf.get(detailKey ?? "") ?? activeIdx];
    const model = row ? undefined : cat.models.find((m) => m.id === detailKey);
    return row ?? (model ? { key: model.id, model, pin: null } : null);
  }, [flat, idxOf, detailKey, activeIdx, cat]);
  const dHost = useMemo(() => {
    if (!dRow) return null;
    const id = dRow.model.id;
    if (id === cat.current.id) return cat.current.pin;
    const asked = asking.find((c) => c.id === id);
    if (asked) return asked.provider ?? null;
    if (draft && draft.id === id) return draft.host;
    return dRow.pin ?? (only && cat.routesOf(id).some((x) => x.base === only) ? only : null);
  }, [dRow, cat, asking, draft, only]);
  const onBack = useCallback(() => push("list"), [push]);
  const onStar = useCallback(() => dRow && toggleStar(dRow), [dRow, toggleStar]);
  const onAlso = useCallback(() => dRow && toggleAlso(dRow), [dRow, toggleAlso]);
  const onUse = useCallback(() => dRow && choose(dRow, dHost), [dRow, dHost, choose]);
  const onRoute = useCallback(
    (base: string | null) => {
      if (!dRow) return;
      const name = shortModelName(dRow.model.name, dRow.model.id);
      const hostName = base ? cat.routeFor(dRow, base).host : null;
      // a model that is asked switches at once; any other model only drafts it
      if (dRow.model.id === cat.current.id || asking.some((c) => c.id === dRow.model.id)) {
        commit(dRow.model.id, base);
        say(hostName ? `${name} on ${hostName}` : `${name}, automatic provider`);
        return;
      }
      setDraft({ id: dRow.model.id, host: base });
      say(hostName ? `Use ${name} on ${hostName}, when you choose it` : `${name} on the automatic provider, when you choose it`);
    },
    [dRow, cat, asking, commit, say]
  );
  return { dRow, dHost, onBack, onStar, onAlso, onUse, onRoute };
}
