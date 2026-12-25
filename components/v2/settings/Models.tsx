"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useCatalogModels, useCatalogService } from "@/features/catalog/view";
import { renderCompanyIcon } from "@/components/v2/picker/display";
import { getModelCompanyId } from "@/components/v2/picker/modelCompanies";
import {
  getProviderEndpoints,
  isTorContext,
  type ProviderDirectoryEntry,
} from "@/utils/torUtils";
import type { Model } from "@/types/models";
import { Icon } from "../icons";
import { shortModelName } from "../format";
import { useModelPick } from "../pick";
import { parseKey } from "../picker/catalog";
import Instructions from "./Instructions";
import {
  Btn,
  Fold,
  GoneRow,
  Grp,
  Head,
  hostOf,
  plural,
  Row,
  Say,
  Sw,
  useGone,
} from "./parts";

// The SDK decides which endpoints are available on this network. The
// directory can supply friendly names, even if it answers after discovery.
function useProviderNames() {
  const [names, setNames] = useState(new Map<string, string>());
  useEffect(() => {
    const controller = new AbortController();
    const tor = isTorContext();
    void (async () => {
      try {
        const res = await fetch("https://api.routstr.com/v1/providers/", { signal: controller.signal });
        if (!res.ok) return;
        const { providers }: { providers: ProviderDirectoryEntry[] } = await res.json();
        const labels = new Map<string, string>();
        for (const entry of providers) {
          if (!entry.name) continue;
          for (const url of getProviderEndpoints(entry, tor)) labels.set(url, entry.name);
        }
        setNames(labels);
      } catch {
        // Offline or no directory: the addresses work on their own.
      }
    })();
    return () => controller.abort();
  }, []);
  return names;
}

export default function Models() {
  const pick = useModelPick();
  const { models, loading, off, turnedOff } = useCatalogModels();
  const catalog = useCatalogService();
  const names = useProviderNames();
  const providers = (catalog?.providers() ?? [])
    .filter((url) => window.location.hostname !== "chat.routstr.com" || !url.includes("staging"))
    .map((url) => ({ url, name: names.get(url) || hostOf(url) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const provLoading = loading && !providers.length;

  /* ── favorites ─────────────────────────────────────────────────────────── */
  const favs = useMemo(
    () =>
      pick.configured.map((key) => {
        const { id, base } = parseKey(key);
        let model = models.find((m) => m.id === id);
        if (!model && base) {
          try {
            model = catalog?.listedAt(base, id);
          } catch {
            // no cached copy: the id stands in for the name
          }
        }
        return { key, id, base, model };
      }),
    [pick.configured, models]
  );
  const goneFavs = useGone();
  const star = (key: string, label?: string) => {
    const i = pick.configured.indexOf(key);
    pick.toggle(key);
    // unstarred from the list above: its row stays a moment with the way back
    if (i > -1 && label)
      goneFavs.drop(
        key,
        label,
        favs.findIndex((f) => f.key === key),
        () => pick.toggle(key)
      );
  };
  const [clearAsk, setClearAsk] = useState(false);

  /* ── providers ─────────────────────────────────────────────────────────── */
  const [confirm, setConfirm] = useState<string | null>(null);
  const onN = providers.filter(({ url }) => !off.includes(url)).length;

  return (
    <>
      <Head title="Models" />
      <Instructions />
      <Grp id="g-favs" k="Favorites">
        {!favs.length && !goneFavs.gone.size ? (
          <div className="st-emptyrow">
            <span className="st-it-ic">
              <Icon name="star" />
            </span>
            <p className="st-rn">No favorites yet.</p>
          </div>
        ) : (
          <>
            <div className="st-items">
              {goneFavs
                .merge(favs, (f) => f.key)
                .map(({ item: f, gone, key }) => {
                  if (gone)
                    return (
                      <GoneRow
                        key={key}
                        label={gone.label}
                        onUndo={() => goneFavs.restore(key)}
                      />
                    );
                  const name = f.model
                    ? shortModelName(f.model.name, f.model.id)
                    : f.id;
                  const base =
                    f.base ??
                    pick.pins[f.key] ??
                    pick.pins[f.id] ??
                    null;
                  return (
                    <div className="st-it" key={f.key}>
                      <span className="st-it-ic">
                        {f.model ? (
                          renderCompanyIcon(
                            getModelCompanyId(f.model),
                            "co-ico"
                          )
                        ) : (
                          <Icon name="think" />
                        )}
                      </span>
                      <div className="st-it-m">
                        <span className="st-it-t">{name}</span>
                        <span className="st-it-s">
                          {base ? `via ${hostOf(base)}` : "cheapest provider"}
                        </span>
                      </div>
                      <div className="st-it-r">
                        <button
                          type="button"
                          className="st-ib st-star"
                          aria-pressed="true"
                          aria-label={`Remove ${name} from favorites`}
                          title={`Remove ${name} from favorites`}
                          onClick={() => star(f.key, name)}
                        >
                          <Icon name="starFill" size={16} />
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
            {favs.length > 0 && (
              <>
                <div className="st-more">
                  <Btn
                    kind="bare"
                    controls="f-clearfavs"
                    open={clearAsk}
                    onClick={() => setClearAsk((o) => !o)}
                  >
                    Clear all
                  </Btn>
                </div>
                <Fold id="f-clearfavs" open={clearAsk}>
                  <Say
                    acts={
                      <>
                        <Btn onClick={() => setClearAsk(false)}>Keep them</Btn>
                        <Btn
                          onClick={() => {
                            const was = pick.configured;
                            pick.setConfigured([]);
                            setClearAsk(false);
                            goneFavs.drop(
                              "__all",
                              plural(was.length, "favorite"),
                              0,
                              () => pick.setConfigured(was)
                            );
                          }}
                        >
                          Clear all
                        </Btn>
                      </>
                    }
                  >
                    <p>
                      Remove all {plural(favs.length, "favorite")}? The models
                      stay in the menu.
                    </p>
                  </Say>
                </Fold>
              </>
            )}
          </>
        )}
        <FavAdder />
      </Grp>

      <Grp
        id="g-providers"
        k="Providers"
        kv={providers.length ? `${onN} of ${providers.length} on` : ""}
      >
        {!providers.length ? (
          <Row title={provLoading ? "Finding providers…" : "No providers found"}>
            {!provLoading && <Btn onClick={() => void catalog?.refresh()}>Try again</Btn>}
          </Row>
        ) : (
          <Row
            title="Who can answer"
            note={onN ? "Chat only sends messages and payments to providers you turn on." : "Turn on a provider to send a message."}
          >
            {providers.some(({ url }) => turnedOff.includes(url)) && (
              <Btn onClick={() => catalog?.allProvidersOn()}>Restore approved</Btn>
            )}
          </Row>
        )}
        <div className="st-items st-provs">
          {providers.map(({ url, name }) => {
            const on = !off.includes(url);
            const needsConsent = !on && !turnedOff.includes(url);
            const asking = needsConsent && confirm === url;
            const toggle = () => {
              setConfirm(needsConsent && !asking ? url : null);
              if (!needsConsent) catalog?.setProviderOn(url, !on);
            };
            const count = catalog?.listing(url).length;
            const sub = [
              name !== hostOf(url) && hostOf(url),
              needsConsent ? "Off by default" : count && plural(count, "model"),
            ].filter(Boolean).join(" · ");
            return (
              <div
                className="st-it noic"
                key={url}
                onClick={(e) => !(e.target as HTMLElement).closest("button, .st-say") && toggle()}
              >
                <span className="st-it-m">
                  <span className="st-it-t">{name}</span>
                  {sub && <span className="st-it-s">{sub}</span>}
                </span>
                <Sw on={on} label={`Use ${name}`} onChange={toggle} />
                {asking && <AllowProvider url={url} close={() => setConfirm(null)} />}
              </div>
            );
          })}
        </div>
        {provLoading && (
          <div className="st-ghostlist" aria-label="Loading providers">
            {Array.from({ length: 4 }, (_, i) => (
              <i key={i}>
                <b />
                <s />
              </i>
            ))}
          </div>
        )}
      </Grp>
    </>
  );
}

function AllowProvider({ url, close }: { url: string; close(): void }) {
  const catalog = useCatalogService();
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState("");
  const allow = async () => {
    if (!catalog) return;
    setChecking(true);
    try {
      if (await catalog.allowProvider(url)) close();
      else setProblem("Routstr has flagged this provider. It will stay off.");
    } catch {
      setProblem("Couldn’t check this provider’s review. Try again later.");
    } finally {
      setChecking(false);
    }
  };
  return (
    <Say
      warn
      acts={
        <>
          <Btn disabled={checking} onClick={close}>Keep off</Btn>
          {!problem && <Btn disabled={checking} busy={checking && "Checking…"} onClick={allow}>Turn on</Btn>}
        </>
      }
    >
      <p>
        Routstr hasn’t approved <b>{url}</b>.{" "}
        {problem || "Only turn it on if you trust it with your messages and payments."}
      </p>
    </Say>
  );
}

/* Star a model without leaving settings: type a few letters, star a match. */
function FavAdder() {
  const pick = useModelPick();
  const { models } = useCatalogModels();
  const catalog = useCatalogService();
  const [q, setQ] = useState("");
  const favIds = useMemo(() => new Set(pick.configured.map((k) => parseKey(k).id)), [pick.configured]);
  const matches = useMemo(() => {
    const qq = q.trim().toLowerCase();
    if (!qq) return [];
    const seen = new Set<string>();
    return models
      .filter((m) => {
        if (seen.has(m.id) || favIds.has(m.id)) return false;
        seen.add(m.id);
        return `${shortModelName(m.name, m.id)} ${m.id}`.toLowerCase().includes(qq);
      })
      .slice(0, 6);
  }, [q, models, favIds]);

  return (
    <>
      <div className="st-add one">
        <input
          className="st-in"
          type="search"
          placeholder="Add a favorite, like sonnet"
          aria-label="Find a model to add to favorites"
          autoCapitalize="off"
          spellCheck={false}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && q && (e.stopPropagation(), setQ(""))}
        />
      </div>
      {q.trim() && (
        <div className="st-items">
          {matches.length ? (
            matches.map((m) => {
              const name = shortModelName(m.name, m.id);
              return (
                <div className="st-it" key={m.id}>
                  <span className="st-it-ic">{renderCompanyIcon(getModelCompanyId(m), "co-ico")}</span>
                  <div className="st-it-m">
                    <span className="st-it-t">{name}</span>
                    <span className="st-it-s">{m.id}</span>
                  </div>
                  <div className="st-it-r">
                    <button
                      type="button"
                      className="st-ib st-star"
                      aria-pressed="false"
                      aria-label={`Add ${name} to favorites`}
                      title="Add to favorites"
                      onClick={() => pick.toggle(m.id)}
                    >
                      <Icon name="star" size={16} />
                    </button>
                  </div>
                </div>
              );
            })
          ) : (
            <p className="st-rn st-pad">No model matches “{q.trim()}”.</p>
          )}
        </div>
      )}
    </>
  );
}
