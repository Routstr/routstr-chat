import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCatalogModels, useCatalogService } from "@/features/catalog/view";
import { useKeyCredit } from "@/features/chat/view";
import { AcceptedMintsContext, usePurse } from "@/features/wallet/view";
import type { Model } from "@/types/models";
import { MOST_MODELS } from "@/features/chat/view";
import { defaultModel, modelFor, pickedModel, useModelPick, type Choice, type PickState } from "./pick";
import { answers as canChat, mostReferences, paints } from "./picker/catalog";
import { normalizeModality } from "./picker/modality";
import { payable, useMoney, usePayableFor, type Payable } from "./useMoney";

type Catalog = ReturnType<typeof useCatalogService>;
/** Where the SDK sends each asked model from this wallet, by its own rule. */
type Routed = Readonly<Record<string, string>>;
/** Those answers, and what they were asked with: the SDK's rule reads only
 *  which mints hold sats, the active mint, and the catalogue. */
interface Asked {
  of: string;
  catalog: unknown;
  at: Readonly<Record<string, string | null>>;
}

/** With nothing chosen: what the app picks for what can pay, a key's credit
 *  counted where each model's message would go. */
const autoPick = (models: Model[], catalog: Catalog, pay: Payable, routed: Routed) =>
  defaultModel(models.filter(canChat), catalog?.picks() ?? [], pay.need, (m) =>
    // a model is ranked only when a key's credit decides it
    pay.covers(m, () => (catalog ? goesTo(m, null, catalog.routes(m.id), routed[m.id]) : undefined))
  );

/** The model in use: your pick (or a link's) as the list has it now, else, with nothing chosen,
 *  the app's. A choice the list lost is never swapped for a model you did not choose: Send asks
 *  you to choose again. */
const inUse = (models: Model[], pick: Pick<PickState, "chosen" | "link">, auto: () => Model | null) =>
  pickedModel(models, pick) ?? (pick.chosen ? null : auto());


function useModelOf() {
  const catalog = useCatalogService();
  const { models: listed, loading } = useCatalogModels();
  // models a chat can talk to or draw with, for the picker, a link and the app's own pick alike
  const models = useMemo(() => listed.filter((m) => canChat(m) || paints(m)), [listed]);
  const pick = useModelPick();
  // the chat as it stands, without the draft: typing never changes the pick
  const pay = usePayableFor("");
  const { balances } = useMoney();
  const purse = usePurse();
  const [answers, setAnswers] = useState<Asked>({ of: "", catalog: null, at: {} });
  const activeMint = purse()?.activeMint() ?? "";
  const of = useMemo(
    () => [activeMint, ...Object.keys(balances).filter((mint) => balances[mint] > 0).sort()].join(" "),
    [activeMint, balances]
  );
  // answers stand while the wallet's mints and the catalogue do
  const fresh = answers.of === of && answers.catalog === models;
  const routed = useMemo<Routed>(
    () => (fresh ? Object.fromEntries(Object.entries(answers.at).filter((a): a is [string, string] => !!a[1])) : {}),
    [fresh, answers]
  );
  const model = useMemo(
    () => inUse(models, pick, () => autoPick(models, catalog, pay, routed)),
    [models, pick, catalog, pay, routed]
  );
  // the models each message is also asked, as the list has them now; only beside a model that
  // answers in words, and never the one in use again
  const also = useMemo(() => {
    if (!model || !canChat(model) || paints(model)) return [];
    return pick.also
      .flatMap((choice) => {
        const m = modelFor(models, choice);
        return m && m.id !== model.id && canChat(m) && !paints(m) ? [{ model: m, choice }] : [];
      })
      .slice(0, MOST_MODELS - 1);
  }, [models, model, pick.also]);
  // The SDK's rule takes an await, so it is asked here for the models where its
  // answer matters (the one in use, and any a key's credit decides) and read
  // back at once; until it answers, a model reads its cheapest provider.
  const asked = useMemo(() => {
    const ids = new Set(models.filter((m) => pay.decides(m)).map((m) => m.id));
    if (model) ids.add(model.id);
    also.forEach((a) => ids.add(a.model.id));
    return [...ids].filter((id) => !fresh || !(id in answers.at));
  }, [models, pay, model, also, fresh, answers]);
  useEffect(() => {
    if (!catalog || !asked.length) return;
    let live = true;
    const wallet = { balances, activeMint };
    void Promise.all(asked.map(async (id) => [id, (await catalog.goesTo(id, wallet))?.baseUrl ?? null] as const)).then((got) => {
      if (live)
        setAnswers((was) => ({
          of,
          catalog: models,
          at: { ...(was.of === of && was.catalog === models ? was.at : {}), ...Object.fromEntries(got) },
        }));
    });
    return () => {
      live = false;
    };
  }, [catalog, asked, balances, activeMint, of, models]);
  // ranked again whenever the catalogue changes (a cooldown keeps the same models), not on
  // every render of the composer
  const sent = useMemo(() => {
    if (!model || !catalog) return { provider: undefined, priced: model };
    return sending(catalog, model, pick.chosen, routed);
  }, [model, pick.chosen, catalog, models, routed]);
  const others = useMemo(
    () => (catalog ? also.map((a) => ({ ...a, ...sending(catalog, a.model, a.choice, routed) })) : []),
    [also, catalog, models, routed]
  );
  // where a send of the model in use goes is the SDK's answer, not a guess until it comes
  const settled = !!model && fresh && model.id in answers.at;
  return { ...pick, models, loading, model, ...sent, others, routed, settled };
}

/** Where a message to `model` goes and the model as that provider prices it. */
function sending(catalog: NonNullable<Catalog>, model: Model, chosen: Choice | null, routed: Routed) {
  const routes = catalog.routes(model.id);
  const provider = goesTo(model, chosen, routes, routed[model.id]);
  const listed = routes.find((r) => r.baseUrl === provider)?.model as unknown as Model | undefined;
  return { provider, priced: listed ?? model };
}

const ChatModelContext = createContext<ReturnType<typeof useModelOf> | null>(null);

/** Works out the model once for every screen under it, and tells the wallet
 *  which mints the provider about to be paid takes, so new money lands where
 *  it can be spent. */
export function ChatModelProvider({ children }: { children: React.ReactNode }) {
  const value = useModelOf();
  const catalog = useCatalogService();
  const { node } = useMoney();
  const credit = useKeyCredit();
  const { need, spendable } = usePayableFor("");
  // read when money comes in: the model and pin as they are then
  const now = useRef({ value, spendable, credit, node, need });
  useLayoutEffect(() => {
    now.current = { value, spendable, credit, node, need };
  });
  const accepted = useCallback(
    (sats: number) => {
      const { value, spendable, credit, node, need } = now.current;
      if (!catalog) return [];
      // with nothing chosen, the model the app will pick once these sats are in
      const model = inUse(value.models, value, () =>
        autoPick(value.models, catalog, payable((where) => spendable(where) + sats, credit, !!node, need), value.routed)
      );
      if (!model) return [];
      const base = goesTo(model, value.chosen, catalog.routes(model.id), value.routed[model.id]);
      return base ? catalog.mintsOf(base) : [];
    },
    [catalog]
  );
  return (
    <ChatModelContext.Provider value={value}>
      <AcceptedMintsContext.Provider value={accepted}>{children}</AcceptedMintsContext.Provider>
    </ChatModelContext.Provider>
  );
}

/** The model you talk to: your pick (or a "?model=" link) as the catalogue has
 *  it now, else the one the app picks for what you can spend; the provider a
 *  message to it goes to, and the model as that provider prices it. With the
 *  catalogue and the pick's own state. */
export function useChatModel() {
  const value = useContext(ChatModelContext);
  if (!value) throw new Error("useChatModel must be used inside ChatModelProvider");
  return value;
}

const slashed = (url: string) => (url.endsWith("/") ? url : `${url}/`);

/** What the chat engine is told about a model: the pin, while the catalogue
 *  still routes this model to it, and whether it reads images, as `listed`, the
 *  provider the send goes to, lists them. */
export function chatModelOf(
  model: Model,
  chosen: Choice | null,
  routes: { baseUrl: string }[],
  listed: Model = model
): { id: string; provider?: string; images?: boolean } {
  // a pin is kept as main keys it: with a scheme and a closing slash
  const pinned =
    chosen?.id === model.id && chosen.provider
      ? routes.find((r) => slashed(r.baseUrl) === chosen.provider)?.baseUrl
      : undefined;
  const inputs = model.architecture?.input_modalities;
  // unknown inputs are not taken as text only; a picture model reads the pictures its provider takes
  const images = paints(model) ? mostReferences(listed) > 0 : inputs ? inputs.some((m) => normalizeModality(m) === "image") : undefined;
  return { id: model.id, provider: pinned, images };
}

/** Where a message to this model goes: its pin while routing still serves it
 *  there, else where the SDK's own rule sends it (`routed`, while routing still
 *  has it), else the cheapest provider. */
export function goesTo(model: Model, chosen: Choice | null, routes: { baseUrl: string }[], routed?: string): string | undefined {
  const sdk = routed ? routes.find((r) => slashed(r.baseUrl) === slashed(routed))?.baseUrl : undefined;
  return chatModelOf(model, chosen, routes).provider ?? sdk ?? routes[0]?.baseUrl;
}
