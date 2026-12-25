"use client";

import React, { useState } from "react";
import { useOpenChat } from "../openChat";
import { useAsking } from "@/features/chat/view";
import { useThread } from "@/features/history/view";
import { NODE_SAYS } from "@/features/payments/view";
import type { Message } from "@/types/chat";
import { useTurnActions } from "../useActions";
import { useMoney } from "../useMoney";
import { useUi } from "../ui";
import { Icon } from "../icons";
import { Vers } from "./atoms/Vers";
import { textOf } from "./content";

/* Where it stopped, what happened in plain words, and the one thing to do.
   The caret that carried the wait becomes the seam; the raw text only shows
   behind "Details". No warn colour on the words: a red retry reads as alarm. */

type Kind = "stopped" | "lost" | "unsaved" | "noanswer" | "busy" | "funds" | "declined" | "node" | "unknown";

/** A question with no answer and nothing said about it: the page asking it closed first (a
 *  reload, a crash), and what its request said went with that page. */
export const UNANSWERED: Message = { role: "system", content: "No answer was kept for this question." };

export const kindOf = (raw: string): Kind => {
  const t = raw.trim();
  if (/^Generation stopped/i.test(t)) return "stopped";
  if (t === UNANSWERED.content) return "lost";
  if (/^The answer could not be saved/.test(t)) return "unsaved";
  if (Object.values<string>(NODE_SAYS).includes(t)) return "node";
  // a dropped connection reads as the SDK's refund step failing ("returned -1"): no answer came back
  if (/did not respond|timed? ?out|no response|returned -1|network error/i.test(t)) return "noanswer";
  if (/content filtering/i.test(t)) return "declined";
  // the provider's mint turning its payments away for a moment
  if (/rate-limiting|rate limited/i.test(t)) return "busy";
  if (/insufficient|not enough|balance|no funded mint/i.test(t)) return "funds";
  return "unknown";
};

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const spell = (n: number) => WORDS[n] ?? String(n);

/** one row per kind of failure: a repeat merges, the raw line only when it adds something */
function tries(msgs: Message[]) {
  const rows: { from: number; to: number; label: string; raw: string }[] = [];
  msgs.forEach((m, i) => {
    const raw = textOf(m.content).trim();
    const k = kindOf(raw);
    const label = k === "noanswer" ? (/time/i.test(raw) ? "Timed out" : "No answer") : "Error";
    const prev = rows[rows.length - 1];
    if (prev && prev.label === label && prev.raw === raw) prev.to = i + 1;
    else rows.push({ from: i + 1, to: i + 1, label, raw });
  });
  return rows;
}
const times = (n: number) => (n === 2 ? "twice" : `${spell(n)} times`);

export default function Trouble({
  msgs,
  index,
  isLast,
  label,
  model,
  kept,
  keptAt,
  noRoom,
  versions,
  onEdit,
  onRetry,
}: {
  msgs: Message[];
  /** The depth a new answer takes. */
  index: number;
  isLast: boolean;
  label: string;
  model: string;
  /** The words that arrived before it stand above this. */
  kept?: boolean;
  /** The version that holds those words, while another one stands above this. */
  keptAt?: number;
  /** No place left beside it for another model's answer. */
  noRoom?: boolean;
  /** Where it is a version of the answer: the way to the others. */
  versions?: React.ComponentProps<typeof Vers>;
  /** Opens one of your messages for editing. */
  onEdit: (index: number) => void;
  /** Asks again; by default the model in use answers it at `index`. */
  onRetry?: () => void;
}) {
  const { id: activeConversationId } = useOpenChat();
  const asking = useAsking(activeConversationId);
  const slots = useThread(activeConversationId);
  const { retry } = useTurnActions();
  const money = useMoney();
  const ui = useUi();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const last = msgs[msgs.length - 1];
  const raw = textOf(last.content).trim();
  const kind = kindOf(raw);
  const canAct = isLast && !asking;
  const many = msgs.length > 1;

  // from the keyboard, the focus lands in the composer, not on the page body
  const tryAgain = (e: React.MouseEvent<HTMLButtonElement>) => {
    const keys = e.currentTarget.matches(":focus-visible");
    if (onRetry) onRetry();
    else retry(index);
    if (keys) requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".island textarea")?.focus({ preventScroll: true }));
  };
  // with a turn to ask again, the model chosen answers it at once
  const switchModel = () => ui.setPicker(true, canAct && activeConversationId ? { chat: activeConversationId, at: index } : null);
  const switcher = !noRoom && (
    <button type="button" className="la-act" onClick={switchModel}>
      Switch model
    </button>
  );

  // stopped before any words: one quiet line and one action
  if (kind === "stopped") {
    return (
      <div className={`rd-msg rd-ai rd-sys la${isLast ? " is-last" : ""}`} role="status">
        <div className="rd-who" aria-hidden="true">
          <span className="rd-who-n">{label}</span>
        </div>
        <div className="rd-body">
          <div className="la-trouble">
            <span className="la-seam" aria-hidden="true" />
            <p className="la-quiet">
              Stopped before any words arrived.
              {canAct && (
                <button type="button" className="la-act quiet" onClick={tryAgain}>
                  Try again
                </button>
              )}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const hold = /at least (\d+)|need (\d+) sats/i.exec(raw)?.slice(1).find(Boolean);
  // the SDK pays from one mint the provider takes: the sats may be elsewhere, or split
  const elsewhere = /No funded mint accepted by/i.test(raw);
  const fullest = /largest (?:accepted )?mint balance: (\d+)/i.exec(raw)?.[1];
  let head = keptAt ? "The new answer broke off." : kept ? "The answer broke off." : "Something went wrong.";
  let sub: React.ReactNode = keptAt ? `The words that arrived are version ${keptAt}.` : kept ? "The words that arrived are kept." : "The request stopped before an answer came back.";
  let prime: React.ReactNode = canAct && (
    <button type="button" className="la-act la-prime" onClick={tryAgain}>
      <Icon name="retry" />
      Try again
    </button>
  );
  let second: React.ReactNode = null;
  if (kind === "lost") {
    head = "No answer was kept.";
    sub = "The page closed before the reply to this was saved.";
    second = canAct && switcher;
  } else if (kind === "unsaved") {
    head = "This answer is not saved.";
    sub = "Copy it if you need it. It is gone once you ask anything more or close this page.";
    prime = null;
  } else if (kind === "node") {
    const cut = raw.indexOf(". ") + 1 || raw.length;
    head = raw.slice(0, cut);
    sub = raw.slice(cut).trim();
    // asked again, a model the node does not offer fails the same way
    if (raw === NODE_SAYS.model) {
      prime = canAct && !noRoom && (
        <button type="button" className="la-act la-prime" onClick={switchModel}>
          Switch model
        </button>
      );
    } else {
      second = canAct && (
        <button type="button" className="la-act" onClick={() => ui.openSettings("node")}>
          Remote node
        </button>
      );
    }
  } else if (kind === "noanswer" || (many && kind !== "declined") || (kept && kind === "unknown")) {
    if (!kept) {
      head = "The provider did not answer.";
      sub = many ? `No reply after ${spell(msgs.length)} tries. Another model may answer sooner.` : "Any sats it held come back to your wallet on their own.";
    }
    second = canAct && switcher;
  } else if (kind === "busy") {
    head = "The provider is busy right now.";
    sub = "Its mint is turning payments away for a moment. Any sats it held come back to your wallet on their own, so try again in a minute.";
    second = canAct && switcher;
  } else if (kind === "funds") {
    head = "Not enough sats for this reply.";
    sub = (
      <>
        {hold && (
          <>
            {model} needs <span className="n">{Number(hold).toLocaleString("en-US")} sats</span> to start.{" "}
          </>
        )}
        Your wallet has <span className="n">{Math.floor(money.total).toLocaleString("en-US")} sats</span>
        {elsewhere
          ? ", but not at a mint this provider takes."
          : fullest && Number(fullest) < Number(hold ?? 0)
            ? (
                <>
                  , but one payment comes from one mint, and the fullest holds <span className="n">{Number(fullest).toLocaleString("en-US")} sats</span>.
                </>
              )
            : "."}
      </>
    );
    prime = (
      <button type="button" className="la-act la-prime" onClick={() => ui.setFace("pay")}>
        <Icon name="plus" />
        Add funds
      </button>
    );
    second = switcher;
  } else if (kind === "declined") {
    if (kept) sub = <>The provider&apos;s filter stopped it. {sub}</>;
    else {
      head = "The provider declined this request.";
      sub = "Their filter stopped it before the model answered. Rewording it, or another model, may help.";
    }
    // the question this answered: the nearest message of yours above it
    const mine = (() => {
      for (let i = index - 1; i >= 0; i--) if (slots?.[i]?.displayed.role === "user") return i;
      return -1;
    })();
    prime = canAct && mine >= 0 && (
      <button type="button" className="la-act la-prime" onClick={() => onEdit(mine)}>
        <Icon name="edit" />
        Edit message
      </button>
    );
    second = canAct && switcher;
  }
  const rows = many ? tries(msgs) : [];
  const moreLabel = many ? `${open ? "Hide" : "Show"} the ${spell(msgs.length)} tries` : "Details";
  const showMore = many || kind === "unknown" || kind === "unsaved";

  return (
    <div className={`rd-msg rd-ai rd-sys la${isLast ? " is-last" : ""}`} data-index={versions && index} role="alert">
      <div className="rd-who" aria-hidden="true">
        <span className="rd-who-n">{label}</span>
      </div>
      <div className="rd-body">
        <div className="la-trouble" data-enter="">
          <div className="la-t-msg">
            <span className="la-seam" aria-hidden="true" />
            <p className="la-t-head">{head}</p>
          </div>
          <p className="la-t-sub">{sub}</p>
          {(prime || second || showMore) && (
            <div className="la-acts">
              {prime}
              {second}
              {showMore && (
                <button type="button" className="la-act quiet" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                  <Icon name="right" />
                  {moreLabel}
                </button>
              )}
            </div>
          )}
          {showMore && (
            <div className="la-more" data-open={open ? "" : undefined}>
              <div>
                <div className="la-more-in" inert={!open}>
                  {many ? (
                    <ol className="la-tries">
                      {rows.map((r) => (
                        <li className="la-try" key={`${r.from}-${r.label}`}>
                          <span className="i">{r.from === r.to ? r.from : r.to - r.from > 1 ? `${r.from} to ${r.to}` : `${r.from}, ${r.to}`}</span>
                          <span className="l">
                            {r.label}
                            {r.to > r.from && <span className="x">, {times(r.to - r.from + 1)}</span>}
                          </span>
                          {r.label !== "No answer" && <span className="r">{r.raw}</span>}
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <div className="la-raw">
                      {raw}
                      <button
                        type="button"
                        className="rd-code-btn code-copy"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(raw);
                            setCopied(true);
                            window.setTimeout(() => setCopied(false), 1400);
                          } catch {
                            // refused: nothing to confirm
                          }
                        }}
                      >
                        <span className="rd-swap" data-on={copied ? "" : undefined}>
                          <Icon name="copy" size={14} />
                          <Icon name="check" size={14} />
                        </span>
                        <span className="rd-swapw" data-on={copied ? "" : undefined}>
                          <span>Copy</span>
                          <span>Done</span>
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
        {versions && versions.of > 1 && (
          <div className="rd-strip">
            <Vers {...versions} />
          </div>
        )}
      </div>
    </div>
  );
}
