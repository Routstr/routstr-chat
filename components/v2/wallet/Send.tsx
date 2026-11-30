"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWalletSend } from "@/features/wallet/hooks/useWalletSend";
import { usePurse } from "@/features/wallet/view";
import { useUnclaimedTokensStore, type UnclaimedToken } from "@/features/wallet/state/unclaimedTokensStore";
import { madeAs, signed } from "../gift/records";
import { Icon } from "../icons";
import { tokenMs } from "../motion";
import { satsOf, useActiveMint } from "./Wallet";
import { Amount, Code, CopyLine, Done, Note, NumT, Pane, Pasted, Picks, Seg, Share, Spin, Two, ago, fmt, flipFrom, useCopy } from "./bits";

/* A token is made by the account's purse: it is written to the wallet book the
   moment it exists, and it stays listed until it is taken back or you let it
   go. Lightning is useWalletSend: a payment shows the worst case (amount plus
   the most the network may take) before anything is paid. */

type Kind = "ok" | "info" | "warn";
const noAmount = (inv: string) => {
  const v = inv.toLowerCase();
  return v.slice(0, v.lastIndexOf("1")).replace(/^ln(bcrt|bc|tb)/, "") === "";
};
const canShare = () => typeof navigator !== "undefined" && typeof navigator.share === "function" && window.matchMedia("(max-width: 760px)").matches;

/** Take a token back and say what happened: back in the wallet, waiting for its mint, already claimed, or not now. */
function useTakeBack(s: ReturnType<typeof useWalletSend>, onDone: (id: string, kind: Kind, text: string) => void) {
  // the latest render's: the mint may answer after other changes
  const latest = useRef(onDone);
  useEffect(() => {
    latest.current = onDone;
  });
  return (t: UnclaimedToken) =>
    void s.reclaimUnclaimedToken(t).then((done) => {
      if (!done) return;
      const tell = (kind: Kind, text: string) => latest.current(t.id, kind, text);
      if (done.kind === "failed") tell("warn", "It could not be taken back just now. Nothing changed. Try again in a moment.");
      else if (done.kind === "spent") tell("info", "That token was already claimed, so it has left this list.");
      else if (done.kind === "waiting" && done.keep) tell("warn", "Its mint did not answer, so the token stays here. Try again later.");
      else if (done.kind === "waiting") tell("info", `Its mint did not answer, so the ${fmt(done.sats)} sats land once it does.`);
      else if (done.kind === "key") tell("ok", `It became an API key holding ${fmt(done.sats)} sats.`);
      else tell("ok", `Took back ${fmt(done.sats)} sats.`);
    });
}

export default function Send({
  say,
  toTokens,
  toAdd,
  prefill,
  clearPrefill,
}: {
  say: (t: string) => void;
  toTokens: () => void;
  toAdd: () => void;
  prefill: string | null;
  clearPrefill: () => void;
}) {
  const s = useWalletSend();
  const purse = usePurse();
  const tokens = useUnclaimedTokensStore((x) => x.unclaimedTokens);
  const mint = useActiveMint();
  const { copied, copy } = useCopy(say);
  // the same order as Add (Lightning, then token); a token is the default here
  const [tab, setTab] = useState<0 | 1>(1);
  const [dir, setDir] = useState<"r" | "l" | "u" | "flip" | undefined>();
  const [bump, setBump] = useState(0);
  const [made, setMade] = useState<string | null>(null);
  const [note, setNote] = useState<{ kind: Kind; text: string; n: number } | null>(null);
  const field = useRef<HTMLLabelElement>(null);
  const num = useRef<HTMLSpanElement>(null);
  const flip = useRef<DOMRect | null>(null);

  // a note in the dock's quiet slot says what just happened, for four seconds
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote((x) => (x?.n === note.n ? null : x)), 4000);
    return () => window.clearTimeout(t);
  }, [note]);

  /* ── a token ───────────────────────────────────────────────────────────── */
  const have = mint.bal;
  const n = +s.sendAmount || 0;
  // a mint may keep a fee for the swap that makes a token and for claiming it
  // (the token carries that one): "All" is the largest token, not the balance
  const [fees, setFees] = useState<{ at: string; fee: number | null; most: number } | null>(null);
  const feesAt = `${mint.active?.url} ${have} ${n}`;
  useEffect(() => {
    const from = purse();
    const url = mint.active?.url;
    if (!from || !url || !have) return;
    let live = true;
    from.tokenFees(url, n).then(
      (f) => live && setFees({ at: feesAt, ...f }),
      (e) => console.warn("Could not work out the mint's fee for a token", e)
    );
    return () => {
      live = false;
    };
  }, [feesAt]);
  // until the mint's fees are read (or when they cannot be), as before
  const known = fees?.at === feesAt ? fees : null;
  const most = known?.most ?? have;
  const fee = known?.fee ?? 0;
  const [making, setMaking] = useState(false);
  const make = async () => {
    const from = purse();
    if (!from || !mint.active || !(n > 0 && n <= most) || making) return;
    flip.current = field.current?.getBoundingClientRect() ?? null;
    setMaking(true);
    s.setError("");
    let token = "";
    try {
      // no handoff: the token stays listed until it is taken back or let go
      token = await from.send(mint.active.url, n);
      s.setSendAmount("");
    } catch (e) {
      console.error("Could not make the token:", e);
      s.setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMaking(false);
    }
    // the one this send made: never one another tab made meanwhile
    const fresh = token && useUnclaimedTokensStore.getState().unclaimedTokens.find((t) => t.token === token);
    if (!fresh) return;
    setNote(null);
    setDir("flip");
    setMade(fresh.id);
    say(`Token made for ${fmt(satsOf(fresh.amount, fresh.unit))} sats`);
  };
  useLayoutEffect(() => {
    if (!made || !flip.current) return;
    flipFrom(num.current, flip.current);
    flip.current = null;
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-v="send"] .wl-lnstr')?.focus({ preventScroll: true }));
  }, [made]);
  const takeBack = useTakeBack(s, (id, kind, text) => {
    if (id !== made) return;
    setMade(null);
    setDir("u");
    setNote({ kind, text, n: Date.now() });
    say(text);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-v="send"] input')?.focus({ preventScroll: true }));
  });

  /* ── a Lightning invoice ───────────────────────────────────────────────── */
  const [ln, setLn] = useState("");
  // what is typed stays a draft: an invoice is read when pasted, or on Enter
  const [draft, setDraft] = useState("");
  // paid, or sent and still settling on a slow route
  const [lnPaid, setLnPaid] = useState<{ n: number; pending: boolean } | null>(null);
  const lnAmt = useRef(0);
  // the quote is paid by the mint that made it, whichever is active now
  const payer = mint.all.find((m) => m.url === s.quoteMintUrl) ?? mint.active;
  const payerBal = payer?.bal ?? 0;
  // a mint may keep a fee for the coins a payment spends: that leaves the wallet too
  const [mintFee, setMintFee] = useState<{ at: string; fee: number | null } | null>(null);
  const mintFeeAt = `${s.nip60MeltQuoteId} ${payerBal}`;
  useEffect(() => {
    if (!s.nip60MeltQuoteId) return;
    let live = true;
    s.quoteFee().then(
      (fee) => live && fee !== undefined && setMintFee({ at: mintFeeAt, fee }),
      (e) => console.warn("Could not work out the mint's fee for a payment", e)
    );
    return () => {
      live = false;
    };
  }, [mintFeeAt]);
  const meltFee = mintFee?.at === mintFeeAt ? mintFee.fee : 0;
  const bare = (v: string) => v.trim().replace(/^lightning:/i, "");
  const lookUp = (t: string) => {
    s.setError("");
    if (!/^ln(bc|tb|bcrt)/i.test(t) || noAmount(t)) return;
    void s.handleNip60InvoiceInput(t);
  };
  const read = (v: string) => {
    const t = bare(v);
    setLn(t);
    lookUp(t);
  };
  // an invoice handed over from elsewhere opens on the Lightning tab, read at once
  const [handed, setHanded] = useState<string | null>(null);
  if (prefill !== handed) {
    setHanded(prefill);
    if (prefill) {
      setTab(0);
      setDir("l");
      setLn(bare(prefill));
      setLnPaid(null);
    }
  }
  useEffect(() => {
    if (!prefill) return;
    lookUp(bare(prefill));
    clearPrefill();
  }, [prefill]);
  const cancel = (refocus = true) => {
    s.handleNip60PaymentCancel();
    s.setError("");
    setLn("");
    setDraft("");
    if (refocus) requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("#wlLnIn")?.focus());
  };
  const wasPaying = useRef(false);
  useEffect(() => {
    if (wasPaying.current && !s.isNip60Processing && /^(Paid|Sending)/i.test(s.successMessage)) {
      const pending = /^Sending/i.test(s.successMessage);
      setLnPaid({ n: lnAmt.current, pending });
      setLn("");
      say(pending ? `Sending ${fmt(lnAmt.current)} sats. Waiting for the network.` : `Paid ${fmt(lnAmt.current)} sats`);
    }
    wasPaying.current = s.isNip60Processing;
  }, [s.isNip60Processing, s.successMessage]);
  // the quote is made again at a mint picked below while its own mint cannot
  // cover it (the note names one that can), or while it is still being read:
  // only on a real change of mint, never while paying; the latest one asked wins
  const activeUrl = mint.active?.url ?? null;
  const lastActive = useRef(activeUrl);
  useEffect(() => {
    const was = lastActive.current;
    lastActive.current = activeUrl;
    if (!was || !activeUrl || was === activeUrl || !ln || s.isNip60Processing) return;
    const payer = mint.all.find((m) => m.url === s.quoteMintUrl);
    const total = (s.invoiceAmount ?? 0) + (s.invoiceFeeReserve ?? 0);
    const short = s.invoiceAmount !== null && s.quoteMintUrl !== activeUrl && (payer?.bal ?? 0) < total;
    if (!short && !s.isNip60LoadingInvoice) return;
    // what Try again does, with the invoice left in place
    s.handleNip60PaymentCancel();
    s.setError("");
    void s.handleNip60InvoiceInput(ln);
  }, [activeUrl]);
  const pay = () => {
    lnAmt.current = s.invoiceAmount ?? 0;
    void s.handlePayLightningInvoice();
  };
  const paste = async () => {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (t) read(t);
    } catch {
      document.querySelector<HTMLTextAreaElement>("#wlLnIn")?.focus();
    }
  };

  const pick = (i: 0 | 1) => {
    if (i === tab) return;
    setDir(i > tab ? "r" : "l");
    setTab(i);
  };

  let body: React.ReactNode;
  let done = false;
  const mn = mint.active?.name ?? "this mint";
  if (tab === 1) {
    const t = made ? tokens.find((x) => x.id === made) : null;
    if (t) {
      const sats = satsOf(t.amount, t.unit);
      const busy = s.reclaimingTokenId === t.id;
      body = (
        <Pane
          cls="is-inv"
          dir={dir}
          fill={
            <div className="wl-inv">
              <NumT n={sats} numRef={num} />
              <Code value={t.token} printed={dir !== "flip"} copied={copied === t.id} label="Copy token" onCopy={() => void copy(t.token, t.id)} />
              <div className="wl-strrow">
                <CopyLine value={t.token} copied={copied === t.id} label="Copy token" onCopy={() => void copy(t.token, t.id)} />
                {canShare() && (
                  <button type="button" className="wl-share" aria-label="Share token" onClick={() => void navigator.share({ text: t.token }).catch(() => {})}>
                    <Share />
                  </button>
                )}
              </div>
              <div className="wl-inv-slot">
                <p className="wl-status" role="status">
                  Anyone holding this can claim it. Until they do, you can take it back.
                </p>
              </div>
            </div>
          }
          main={
            <div className="wl-two">
              <button type="button" className="wl-soft" data-busy={busy ? "" : undefined} disabled={busy} onClick={() => takeBack(t)}>
                {busy ? (
                  <>
                    <Spin />
                    Taking back
                  </>
                ) : (
                  <>
                    <Icon name="retry" size={16} />
                    Take back
                  </>
                )}
              </button>
              <button
                type="button"
                className="wl-soft"
                onClick={() => {
                  setMade(null);
                  setDir("u");
                  requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-v="send"] input')?.focus({ preventScroll: true }));
                }}
              >
                Done
              </button>
            </div>
          }
        />
      );
    } else {
      const over = n > most;
      const o = n > have ? mint.coverBy(n) : null;
      const kept = fee > 0 ? `The mint keeps ${fmt(fee)} as its fee` : undefined;
      const sum = tokens.reduce((a, x) => a + satsOf(x.amount, x.unit), 0);
      body = (
        <Pane
          dir={dir}
          fill={
            <>
              <div className="wl-amtset">
                <Amount
                  value={s.sendAmount}
                  onChange={(v) => s.setSendAmount(v)}
                  onEnter={() => void make()}
                  bump={bump}
                  fieldRef={field}
                  warn={over}
                  buys={
                    n > have ? (
                      <Two a={`Only ${fmt(have)} sats on ${mn}`} b={o ? `${o.name} has ${fmt(o.bal)}. Switch mint below.` : undefined} />
                    ) : over ? (
                      <Two a={`At most ${fmt(most)} sats on ${mn}`} b={`The mint keeps ${fmt(have - most)} as its fee`} />
                    ) : n <= 0 ? (
                      <Two a={`You have ${fmt(have)} sats on ${mn}`} />
                    ) : n === most ? (
                      <Two a={`That is everything on ${mn}`} b={kept} />
                    ) : (
                      <Two a={`${fmt(have - n - fee)} sats stay on ${mn}`} b={kept} />
                    )
                  }
                />
                <Picks
                  list={[
                    [100, "100"],
                    [500, "500"],
                    [most, "All", `All ${fmt(most)} sats on ${mn}`],
                  ]}
                  value={n}
                  onPick={(p) => {
                    s.setSendAmount(p > 0 ? String(p) : "");
                    setBump((b) => b + 1);
                  }}
                />
              </div>
              {tokens.length > 0 && (
                <button type="button" className="wl-row wl-out" onClick={toTokens}>
                  <span className="wl-row-t">
                    <span>{tokens.length === 1 ? "1 token" : `${tokens.length} tokens`} not claimed yet</span>
                  </span>
                  <span className="wl-row-s">{fmt(sum)} sats you can still take back</span>
                  <span className="wl-row-r">
                    <Icon name="right" size={14} className="wl-chev" />
                  </span>
                </button>
              )}
            </>
          }
          main={
            <button
              type="button"
              className="wl-go"
              data-busy={making ? "" : undefined}
              disabled={making || !(n > 0 && n <= most)}
              onClick={() => void make()}
            >
              {making ? (
                <>
                  <Spin />
                  Making the token
                </>
              ) : (
                "Create token"
              )}
            </button>
          }
          after={
            note ? (
              <Note kind={note.kind} text={note.text} center />
            ) : s.error && !making && !ln ? (
              <Note kind="warn" text="The token could not be made. Nothing left your wallet." center />
            ) : (
              <p className="wl-hint">A token is sats written as text. Send it in any chat.</p>
            )
          }
        />
      );
    }
  } else if (lnPaid !== null) {
    done = true;
    body = (
      <Pane
        dir="u"
        fill={
          lnPaid.pending ? (
            <Done title={`Sending ${fmt(lnPaid.n)} sats`} line="On its way. It settles when the network confirms, and any fee left over comes back then." />
          ) : (
            <Done title={`Paid ${fmt(lnPaid.n)} sats`} line="Any fee left over came back to you" />
          )
        }
        main={
          <button
            type="button"
            className="wl-soft"
            onClick={() => {
              setLnPaid(null);
              setDir("u");
            }}
          >
            <Icon name="paste" size={15} />
            Pay another invoice
          </button>
        }
      />
    );
  } else {
    const quoted = s.invoiceAmount !== null;
    const fee = s.invoiceFeeReserve ?? 0;
    const total = (s.invoiceAmount ?? 0) + fee + (meltFee ?? 0);
    const paying = s.isNip60Processing;
    const failed = quoted && !!s.error && !paying;
    const short = quoted && !paying && (total > payerBal || meltFee === null);
    const none = !!ln && /^ln(bc|tb|bcrt)/i.test(ln) && noAmount(ln);
    const notLn = !!ln && !/^ln(bc|tb|bcrt)/i.test(ln);
    let read_: React.ReactNode = <p className="wl-hint">You will see the amount and the fee before anything is paid.</p>;
    let main: React.ReactNode = (
      <button type="button" className="wl-go" disabled>
        Pay
      </button>
    );
    if (s.isNip60LoadingInvoice) {
      read_ = (
        <p className="wl-status" role="status">
          <Spin />
          Reading the invoice
        </p>
      );
    } else if (none) {
      read_ = (
        <div className="wl-read">
          <p className="wl-read-k">This invoice asks for</p>
          <p className="wl-read-n is-none">No amount</p>
          <Note kind="warn" center text="It leaves the amount to the payer, which this wallet cannot do yet. Ask for an invoice with the amount in it." />
        </div>
      );
      main = (
        <button type="button" className="wl-soft" onClick={() => cancel()}>
          <Icon name="paste" size={15} />
          Paste another invoice
        </button>
      );
    } else if (quoted) {
      const o = short ? mint.coverBy(total) : null;
      read_ = (
        <>
          <div className="wl-read">
            <p className="wl-read-k">This invoice asks for</p>
            <p className="wl-read-n">
              {fmt(s.invoiceAmount ?? 0)}
              <small>sats</small>
            </p>
            <div className="wl-sum">
              <div>
                <span>Network fee, at most</span>
                <span>{fmt(fee)}</span>
              </div>
              {!!meltFee && (
                <div>
                  <span>Mint&apos;s fee</span>
                  <span>{fmt(meltFee)}</span>
                </div>
              )}
              <div className="total">
                <span>Leaves your wallet, at most</span>
                <span>{fmt(total)}</span>
              </div>
            </div>
          </div>
          {short && (
            <Note kind="warn" text={`Not enough on ${payer?.name ?? mn}. It has ${fmt(payerBal)} sats, this needs up to ${fmt(total)}${meltFee === null ? " and the mint's fee" : ""}.${o ? ` ${o.name} has ${fmt(o.bal)}, switch mint below.` : ""}`} />
          )}
          {failed && <Note kind="warn" text="This payment did not finish. Check the invoice is still unpaid before you try again." />}
        </>
      );
      main = (
        <div className="wl-two">
          <button type="button" className="wl-soft" disabled={paying} onClick={() => cancel()}>
            Cancel
          </button>
          {short ? (
            <button type="button" className="wl-go" onClick={toAdd}>
              <Icon name="arrowDown" size={16} />
              Add funds
            </button>
          ) : (
            <button
              type="button"
              className="wl-go"
              data-busy={paying ? "" : undefined}
              disabled={paying}
              // after a failure the old quote is gone: read the invoice again, so a
              // fresh quote and fee show before anything is paid
              onClick={
                failed
                  ? () => {
                      const t = ln;
                      cancel(false);
                      read(t);
                    }
                  : pay
              }
            >
              {paying ? (
                <>
                  <Spin />
                  Paying
                </>
              ) : failed ? (
                <>
                  <Icon name="retry" size={16} />
                  Try again
                </>
              ) : (
                `Pay ${fmt(s.invoiceAmount ?? 0)} sats`
              )}
            </button>
          )}
        </div>
      );
    } else if (ln && (s.error || notLn)) {
      read_ = <Note kind="warn" text={notLn ? "That is not a Lightning invoice. It should start with lnbc." : "That invoice could not be read. Check it, or pick another mint below."} />;
      main = (
        <button type="button" className="wl-soft" onClick={() => cancel()}>
          <Icon name="paste" size={15} />
          Paste another invoice
        </button>
      );
    }
    body = (
      <Pane
        cls="is-top"
        dir={dir}
        fill={
          <>
            {ln ? (
              <Pasted text={ln} label="Lightning invoice" onClear={paying ? undefined : cancel} />
            ) : (
              <div className="wl-paste">
                <textarea
                  id="wlLnIn"
                  rows={4}
                  spellCheck={false}
                  aria-label="Lightning invoice"
                  placeholder="Paste a Lightning invoice"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onPaste={(e) => {
                    const t = e.clipboardData.getData("text").trim();
                    if (!t) return;
                    e.preventDefault();
                    read(t);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || !draft.trim()) return;
                    e.preventDefault();
                    read(draft);
                  }}
                />
                <button type="button" className="wl-link" onClick={() => void paste()}>
                  <Icon name="paste" size={15} />
                  Paste
                </button>
              </div>
            )}
            {read_}
          </>
        }
        main={main}
      />
    );
  }

  return (
    <>
      <Seg label="How to send" a="Lightning" b="Cashu token" i={tab} done={done} onPick={pick} />
      {body}
    </>
  );
}

/* ── the tokens out in the world, one level deeper ───────────────────────── */
export function Tokens({ say, onEmptyBack }: { say: (t: string) => void; onEmptyBack: () => void }) {
  const s = useWalletSend();
  const tokens = useUnclaimedTokensStore((x) => x.unclaimedTokens);
  const mint = useActiveMint();
  const { copied, copy } = useCopy(say);
  const [open, setOpen] = useState<string | null>(null);
  const [forget, setForget] = useState<string | null>(null);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<{ kind: Kind; text: string; at: number; n: number } | null>(null);
  const list = [...tokens].sort((a, b) => b.createdAt - a.createdAt);

  // a note takes the place of the row it is about, then fades after four seconds
  const place = (id: string, kind: Kind, text: string) => {
    const at = list.findIndex((t) => t.id === id);
    const next = list[at + 1]?.id ?? list[at - 1]?.id ?? null;
    setGone((g) => new Set(g).add(id));
    setNote({ kind, text, at: Math.max(0, at), n: Date.now() });
    say(text);
    if (open === id) setOpen(null);
    setForget(null);
    window.setTimeout(() => {
      const el = next ? document.querySelector<HTMLElement>(`[data-fold="${next}"] .wl-row`) : null;
      if (el) el.focus({ preventScroll: true });
      else onEmptyBack();
    }, tokenMs("--d-mid") + 40);
  };
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote((x) => (x?.n === note.n ? null : x)), 4000);
    return () => window.clearTimeout(t);
  }, [note]);
  const takeBack = useTakeBack(s, (id, kind, text) => (kind === "warn" ? say(text) : place(id, kind, text)));

  const noteEl = note ? (
    <div className="wl-grow" key={`n${note.n}`}>
      <div>
        <Note kind={note.kind} text={note.text} />
      </div>
    </div>
  ) : null;
  if (!tokens.length) {
    return (
      <div className="wl-done quiet">
        <p className="wl-done-t">Nothing out right now</p>
        <p className="wl-done-s">Every token you made was claimed or taken back.</p>
        {noteEl}
      </div>
    );
  }
  const rows: React.ReactNode[] = list.map((t) => {
    const sats = satsOf(t.amount, t.unit);
    const isOpen = open === t.id;
    const busy = s.reclaimingTokenId === t.id;
    const m = mint.all.find((x) => x.url === t.mintUrl);
    // a gift made here: its message, and its short link to copy again
    const gift = madeAs(t.token);
    const note = gift ? signed(gift.memo).note : "";
    return (
      <div className="wl-fold" key={t.id} data-fold={t.id} data-gone={gone.has(t.id) ? "" : undefined}>
        <div>
          <div className="wl-tok" data-open={isOpen ? "" : undefined}>
            <button
              type="button"
              className="wl-row"
              aria-expanded={isOpen}
              onClick={() => {
                setForget(null);
                setOpen(isOpen ? null : t.id);
              }}
            >
              <span className="wl-row-t">
                <span>{gift ? `${fmt(sats)} sat gift` : `${fmt(sats)} sats`}</span>
              </span>
              <span className="wl-row-s">
                {note ? (
                  <>“{note}”</>
                ) : (
                  <>
                    Made {ago(t.createdAt)}
                    {m ? ` on ${m.name}` : ""}
                  </>
                )}
              </span>
              <span className="wl-row-r">
                <Icon name="right" size={14} className="wl-chev" />
              </span>
            </button>
            <div className="wl-tok-body">
              <div className="wl-tok-in" inert={!isOpen}>
                <div className="wl-tok-pad">
                  {forget === t.id ? (
                    <div className="wl-confirm" role="alertdialog" aria-label="Forget this token?">
                      <p>Forget this token?</p>
                      <p>Only if it was claimed. If nobody has it, these {fmt(sats)} sats are gone for good.</p>
                      <div className="wl-two">
                        <button type="button" className="wl-soft" autoFocus onClick={() => setForget(null)}>
                          Keep it
                        </button>
                        <button
                          type="button"
                          className="wl-soft danger"
                          onClick={() => {
                            s.dismissUnclaimedToken(t.id);
                            place(t.id, "ok", `Forgot the ${fmt(sats)} sat token.`);
                          }}
                        >
                          Forget
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <Code value={t.token} printed copied={copied === t.id} label="Copy token" onCopy={() => void copy(t.token, t.id)} />
                      {gift && (
                        <button type="button" className="wl-go" onClick={() => void copy(gift.link, `gift ${t.id}`)}>
                          <Icon name={copied === `gift ${t.id}` ? "check" : "link"} size={16} />
                          {copied === `gift ${t.id}` ? "Link copied" : "Copy gift link"}
                        </button>
                      )}
                      <div className="wl-two">
                        <button type="button" className="wl-soft" onClick={() => void copy(t.token, t.id)}>
                          <Icon name="copy" size={16} />
                          Copy
                        </button>
                        <button type="button" className="wl-soft" data-busy={busy ? "" : undefined} disabled={busy} onClick={() => takeBack(t)}>
                          {busy ? (
                            <>
                              <Spin />
                              Taking back
                            </>
                          ) : (
                            <>
                              <Icon name="retry" size={16} />
                              Take back
                            </>
                          )}
                        </button>
                      </div>
                      <button type="button" className="wl-textlink" onClick={() => setForget(t.id)}>
                        It was claimed, forget it
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  });
  if (noteEl) rows.splice(Math.min(note!.at, rows.length), 0, noteEl);
  return (
    <>
      <p className="wl-lede">Each of these is money someone can still claim. Until they do, you can take it back.</p>
      <div className="wl-sec" style={{ marginTop: "var(--s4)" }}>
        <p className="wl-sec-t">
          <span>Not claimed yet</span>
          <span>{fmt(tokens.reduce((a, t) => a + satsOf(t.amount, t.unit), 0))} sats</span>
        </p>
        <div className="wl-rows">{rows}</div>
      </div>
    </>
  );
}
