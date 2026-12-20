import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useCatalogService } from "@/features/catalog/view";
import { pricedRequest, questionOf, useBusy, useHeldCredit, useKeyCredit, useReturning } from "@/features/chat/view";
import { useInstructions, useThread } from "@/features/history/view";
import { useNodePays, type RemoteNode } from "@/features/node/view";
import { promptTokensOf, replyCap, topUpFor } from "@/features/payments/view";
import { useWallet } from "@/features/wallet/view";
import type { Message } from "@/types/chat";
import type { Model } from "@/types/models";
import { getPendingCashuTokenAmount } from "@/utils/cashuUtils";
import { useOpenChat } from "./openChat";
import { mostReferences, pictureOf } from "./picker/catalog";
import { useListed } from "./useListed";
import { normalizeModality } from "./picker/modality";
import { useDraft, usePicture } from "./ui";

export interface Money {
  /** What this device can spend: its coins plus tokens in flight. */
  total: number;
  /** The wallet's coins alone. */
  wallet: number;
  /** Sats held at providers: yours, one press from coming home. */
  held: number;
  /** Everything you have: this device's sats, tokens in flight, and what the
   *  providers hold. The number the wallet shows large. */
  all: number;
  /** The wallet's sats per mint. */
  balances: Record<string, number>;
  /** The wallet's coins may still be arriving. */
  loading: boolean;
  /** Set when a remote node pays. */
  node: RemoteNode | null;
}

/** One reading of the money for the whole screen: the wallet reads its coins
 *  once here, not once per screen that shows a number. The lab fills it with
 *  its own. */
export const MoneyContext = createContext<Money | null>(null);

export function useMoney(): Money {
  const money = useContext(MoneyContext);
  if (!money) throw new Error("useMoney must be used inside MoneyProvider");
  return money;
}

export function MoneyProvider({ children }: { children: React.ReactNode }) {
  const wallet = useWallet();
  const paying = useBusy();
  const node = useNodePays();
  // credit a provider still holds is money too, and it is shown with the rest
  const held = useHeldCredit();
  const [pending, setPending] = useState(0);
  const last = useRef(0);

  useEffect(() => {
    const tick = () => {
      const p = getPendingCashuTokenAmount();
      if (p !== last.current) {
        last.current = p;
        setPending(p);
      }
    };
    tick();
    const id = window.setInterval(tick, paying ? 400 : 1500);
    return () => window.clearInterval(id);
  }, [paying, wallet.total]);

  const returning = useReturning();
  const total = wallet.total + pending;
  // sats moving between the wallet and a provider land on each side at a different moment,
  // and sit on both for an instant, so while a reply is paid for or credit comes home the
  // figure keeps what it was and moves once, when both sides have settled
  const [shown, setShown] = useState({ held, all: total + held, loading: wallet.loading });
  const settled = !(paying || returning) || wallet.loading || shown.loading;
  if (settled && (shown.held !== held || shown.all !== total + held || shown.loading !== wallet.loading)) {
    setShown({ held, all: total + held, loading: wallet.loading });
  }

  const money = useMemo(
    () => ({ total, wallet: wallet.total, held: shown.held, all: shown.all, balances: wallet.balances, loading: wallet.loading, node }),
    [total, wallet.total, wallet.balances, wallet.loading, shown, node]
  );
  return React.createElement(MoneyContext.Provider, { value: money }, children);
}

const slashed = (url: string) => (url.endsWith("/") ? url : `${url}/`);

/** What a send takes from the wallet before it goes, by the SDK's own sizes
 *  (topUpFor), and whether the wallet has it. `spendable` is what one payment
 *  to a provider can draw on: the SDK pays from a single mint the provider
 *  takes (with no provider given, the fullest mint). `need` is what one
 *  message may cost. Credit at that provider pays first. A remote node
 *  covers the whole payment from its own wallet. */
export function payable(
  spendable: (where?: string | null) => number,
  credit: Readonly<Record<string, number>> | null,
  node: boolean,
  need: (model: Model) => number
) {
  const keys = credit ? Object.values(credit) : [];
  // null: no key at that provider yet
  const keyAt = (baseUrl: string | null | undefined) => (credit && baseUrl ? credit[slashed(baseUrl)] ?? null : null);
  const takesWith = (model: Model, key: number | null) =>
    node ? 0 : topUpFor(need(model), key).now;
  const takes = (model: Model, where: string | null | undefined) => takesWith(model, keyAt(where));
  /** Whether where the send goes changes the answer: the wallet alone is
   *  short, and the most any key holds would make it enough. */
  const decides = (model: Model) =>
    keys.length > 0 && spendable() < takesWith(model, null) && spendable() >= takesWith(model, Math.max(...keys));
  /** A known `where` counts its own mints and key; one still to work out is
   *  worked out only when a key's credit decides. */
  const covers = (model: Model, where: Where) => {
    if (typeof where !== "function") return spendable(where) >= takes(model, where);
    if (!decides(model)) return spendable() >= takesWith(model, null);
    const at = where();
    return spendable(at) >= takes(model, at);
  };
  return { takes, decides, covers, need, spendable };
}

/** The provider a message goes to, or a way to work it out. */
type Where = string | null | undefined | (() => string | undefined);

export type Payable = ReturnType<typeof payable>;

/** What a send to every model asked takes from the wallet, and whether it has
 *  that: each must fit where it goes, and all of them together, paid at once. */
export function payableTurn(pay: Payable, asked: readonly { priced: Model; provider: string | null | undefined }[]) {
  const need = asked.reduce((sum, a) => sum + pay.takes(a.priced, a.provider), 0);
  const covered = asked.every((a) => pay.covers(a.priced, a.provider)) && (asked.length < 2 || need <= pay.spendable());
  return { need, covered };
}

/** `payable` for this account now, for a send of the draft in the open chat.
 *  The picker and the send both ask it, so they never disagree. */
export function usePayable() {
  const { text, attachments } = useDraft();
  return usePayableFor(useMemo(() => questionOf(text, attachments), [text, attachments]));
}

/** `payable` for a send of `question` in the open chat: what one message may
 *  cost on a model is the SDK's own price for that request (pricedRequest). */
export function usePayableFor(question: Message["content"]) {
  const { balances, node } = useMoney();
  const credit = useKeyCredit();
  const catalog = useCatalogService();
  const { rooms } = useListed();
  const [picture] = usePicture();
  const slots = useThread(useOpenChat().id);
  const [instructions] = useInstructions();
  const request = useMemo(() => {
    const branch = (slots ?? []).map((s) => s.displayed);
    const priced = (images: boolean) => {
      const messages = pricedRequest(branch, question, images, instructions);
      // counted once, and only for a model whose room allows a cap
      let tokens: number | undefined;
      return { messages, tokens: () => (tokens ??= messages ? promptTokensOf(messages) : 0) };
    };
    // the question's own pictures, which a picture model works from
    const pictures = Array.isArray(question) ? question.filter((part) => part.type === "image_url") : [];
    return { sees: priced(true), reads: priced(false), pictures };
  }, [slots, question, instructions]);
  const need = useCallback(
    (model: Model) => {
      const { messages, tokens } = textOnly(model) ? request.reads : request.sees;
      return catalog?.need(model, messages, replyCap(rooms[model.id], tokens), pictureOf(model, picture), mostReferences(model) > 0 ? request.pictures : []) ?? 0;
    },
    [catalog, request, rooms, picture]
  );
  const spendable = useCallback(
    (where?: string | null) => {
      const takes = where ? (catalog?.mintsOf(where) ?? []) : [];
      // a provider that names no mints takes any, as the SDK reads it
      return Math.max(0, ...Object.entries(balances).flatMap(([mint, sats]) => (!takes.length || takes.includes(mint) ? [sats] : [])));
    },
    [balances, catalog]
  );
  return useMemo(() => payable(spendable, credit, !!node, need), [spendable, node, credit, need]);
}

// as the engine is told: unknown inputs are not taken as text only
const textOnly = (model: Model) => {
  const inputs = model.architecture?.input_modalities;
  return !!inputs && !inputs.some((m) => normalizeModality(m) === "image");
};

/** A number that counts to its new value once, and never while you read. Held, it waits on the value it shows. */
export function useCountUp(target: number, ms = 900, hold = false) {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  const raf = useRef(0);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    const b = target;
    if (a === b || hold) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || Math.abs(b - a) < 1) {
      from.current = b;
      setShown(b);
      return;
    }
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const e = 1 - Math.pow(1 - t, 3);
      const v = a + (b - a) * e;
      from.current = v;
      setShown(v);
      if (t < 1) raf.current = requestAnimationFrame(step);
    };
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [target, ms, hold]);
  return shown;
}
