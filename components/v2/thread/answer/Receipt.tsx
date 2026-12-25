"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReplyTime } from "@/features/chat/view";
import { useUsageEntry } from "@/features/wallet/view";
import { hostOf } from "../links";

/* What an answer cost and how it came, opened from the receipt strip: the
   sats and what they bought, how fast the words came, and who answered. */
export function Receipt({
  id,
  anchor,
  time,
  pictures,
  onClose,
}: {
  id: string;
  /** the button that opened it */
  anchor: React.RefObject<HTMLButtonElement | null>;
  time: ReplyTime;
  /** the answer holds pictures, whose tokens are not words */
  pictures: boolean;
  onClose: (back?: boolean) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [up, setUp] = useState(false);
  const entry = useUsageEntry(time.requestId, time.startedAt);

  // under the strip, or over it when the thread has no room left below (on
  // a phone the composer floats over the thread's foot)
  useLayoutEffect(() => {
    const card = el.current;
    const view = card?.closest(".thread")?.getBoundingClientRect();
    const strip = card?.parentElement?.getBoundingClientRect();
    if (!card || !view || !strip) return;
    const dock = card.closest(".panel")?.querySelector(".dock")?.getBoundingClientRect();
    const foot = Math.min(view.bottom, dock?.top ?? Infinity);
    setUp(strip.bottom + 8 + card.offsetHeight > foot - 8 && strip.top - 8 - card.offsetHeight > view.top);
  }, [entry]);

  // a press or the focus anywhere else, or Esc, closes it
  useEffect(() => {
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!el.current?.contains(t) && !anchor.current?.contains(t)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
      document.removeEventListener("keydown", key);
    };
  }, [anchor, onClose]);

  const usd = entry?.totalUsd || entry?.cost;
  const sats = entry?.satsCost;
  // routstr-core prices reading and writing so they add up to its price. When
  // it could take only part it charged less: then only the charge is shown
  const listed = (entry?.inputMsats ?? 0) + (entry?.outputMsats ?? 0);
  const whole = !!sats && Math.abs(listed - sats * 1000) < 1;
  const capped = listed > (sats ?? 0) * 1000 + 1;
  // the total and its parts at one precision, so the parts add up to it
  const p = places(sats ?? 0);
  const write = whole && entry?.inputMsats && entry.outputMsats ? round(entry.outputMsats / 1000, p) : undefined;
  // Gemini and Grok leave a model's thinking out of the completion count and
  // only add it to the total
  const out = entry && Math.max(entry.completionTokens, entry.totalTokens - entry.promptTokens);
  // counted from when the node that answered got the request, so a model
  // that thinks without showing it is not counted as writing its hidden
  // words in no time
  const writing = time.sentAt === undefined ? 0 : time.endedAt - time.sentAt;
  const speed = out && !pictures && writing >= 500 ? out / (writing / 1000) : undefined;
  const madeBy = entry?.provider?.split(":").filter((name) => !NAMELESS.has(name)).at(-1);

  return (
    <div
      ref={el}
      id={id}
      className="rd-receipt"
      role="group"
      aria-label="About this answer"
      data-up={up ? "" : undefined}
    >
      {!!sats && (
        <p className="rd-rc-top">
          <span className="rd-rc-sats">{amount(sats, p)}</span>
          {!capped && !!usd && <span className="rd-rc-usd">{dollars(usd)}</span>}
        </p>
      )}
      {write !== undefined && (
        <p className="rd-rc-split">
          {part(round(sats!, p) - write, p)} to read · {part(write, p)} to write
        </p>
      )}
      <dl className="rd-rc-rows">
        {speed !== undefined && <Row k="Speed" v={`${speed < 10 ? speed.toFixed(1) : Math.round(speed)} tokens a second`} />}
        {time.firstAt !== undefined && <Row k="First word" v={seconds(time.firstAt - time.startedAt)} />}
        <Row k="Whole answer" v={seconds(time.endedAt - time.startedAt)} />
        {!!entry?.totalTokens && (
          <Row
            k="Tokens"
            v={`${entry.promptTokens.toLocaleString()} in · ${out!.toLocaleString()} out`}
            sub={entry.cacheReadInputTokens ? `${entry.cacheReadInputTokens.toLocaleString()} read from cache` : undefined}
          />
        )}
        {entry?.baseUrl && <Row k="Node" v={hostOf(entry.baseUrl)} />}
        {madeBy && <Row k="Provider" v={madeBy} />}
      </dl>
    </div>
  );
}

// what a node calls a provider that it cannot, or will not, name
const NAMELESS = new Set(["base", "generic", "localhost", "unknown"]);

function Row({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div className="rd-rc-row">
      <dt>{k}</dt>
      <dd>
        {v}
        {sub && <span className="rd-rc-sub">{sub}</span>}
      </dd>
    </div>
  );
}

const seconds = (ms: number) => {
  if (ms < 9950) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

const places = (sats: number) => (sats < 1 ? 3 : sats < 100 ? 1 : 0);
const round = (sats: number, p: number) => Number(sats.toFixed(p));
const amount = (sats: number, p: number) =>
  `${sats.toLocaleString(undefined, { minimumFractionDigits: p, maximumFractionDigits: p })} sats`;
// a part too small to show at the total's precision
const part = (sats: number, p: number) => (sats > 0 ? amount(sats, p) : `<${amount(10 ** -p, p)}`);

const dollars = (usd: number) => `$${usd >= 0.1 ? usd.toFixed(2) : usd.toPrecision(2)}`;
