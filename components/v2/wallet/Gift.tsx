"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useCatalogModels } from "@/features/catalog/view";
import { useAccountChat } from "@/features/chat/view";
import { giftSeed, useGiftCards, usePurse } from "@/features/wallet/view";
import type { Model } from "@/types/models";
import { shortModelName } from "../format";
import { paints, pictureOf, pictureSizes } from "../picker/catalog";
import { useUnclaimedTokensStore } from "@/features/wallet/state/unclaimedTokensStore";
import { giftId, giftLink } from "../address";
import { rememberMade } from "../gift/records";
import { Icon } from "../icons";
import { satsOf, useActiveMint } from "./Wallet";
import {
  Amount,
  CopyLine,
  Note,
  NumT,
  Pane,
  Picks,
  Share,
  Spin,
  Two,
  fmt,
  useCopy,
} from "./bits";

/* A gift: sats as a link a friend opens to chat right away, no sign-up and no card. It is a
   token like any other (made by the purse, written to the wallet book the moment it exists,
   listed under Your tokens until it is opened or taken back); it only carries a message and
   who it is from ("… — Name", the way the gift reads it). A Christmas card adds a picture made
   by an image model, encrypted with the gift's seed and kept on Blossom: the link then names
   only its hash and servers, and whoever opens it draws the card with the seed. */

const CARD_PROMPT =
  'A cozy storybook Christmas card in warm watercolor and gouache: a snow-covered log cabin with golden glowing windows nestled among snowy pines, two children in bright winter clothes building a snowman in front, two more laughing and throwing snowballs behind them, a couple watching warmly from the porch, gentle falling snow. Deep teal-blue twilight sky with open space at the top for a big "Merry Christmas" in elegant gold hand-lettered script, correctly spelled. Honey gold, deep evergreen, dusty blue and cream palette, soft edges, gentle contrast, wholesome, not photorealistic';
const DEFAULT_CARD_MODEL = "seedream-5-5";
// Seedream 5.5 lists 3:2 among its aspect ratios, so a landscape card keeps the
// model's own resolution and pixel floor instead of guessing a pixel size.
const CARD_RATIO = "3:2";
const CARD_RESOLUTION = "2K";
const ORDER = ["512", "768", "1K", "1.5K", "2K", "2.5K", "3.5K", "4K"];
const at = (r: string) => {
  const i = ORDER.indexOf(r);
  return i < 0 ? ORDER.length : i;
};
/** The card's resolution: 2K where the model offers it, else the next size up (or its only size). */
const cardResolution = (model: Model) => {
  const sizes = [...pictureSizes(model)].sort((a, b) => at(a) - at(b));
  if (!sizes.length) return undefined;
  const want = at(CARD_RESOLUTION);
  return sizes.includes(CARD_RESOLUTION) ? CARD_RESOLUTION : (sizes.find((r) => at(r) >= want) ?? sizes[sizes.length - 1]);
};

const FROM = "routstr.gift.from";
const remembered = () => {
  try {
    return localStorage.getItem(FROM) ?? "";
  } catch {
    return "";
  }
};
const remember = (name: string) => {
  try {
    localStorage.setItem(FROM, name);
  } catch {
    // not remembered; typed again next time
  }
};

export default function Gift({
  say,
  toTokens,
  kind,
  onKind,
}: {
  say: (t: string) => void;
  toTokens: () => void;
  kind: "sats" | "card";
  onKind: (kind: "sats" | "card") => void;
}) {
  const purse = usePurse();
  const cards = useGiftCards();
  const account = useAccountChat();
  const { models } = useCatalogModels();
  const tokens = useUnclaimedTokensStore((x) => x.unclaimedTokens);
  const mint = useActiveMint();
  const { copied, copy } = useCopy(say);
  const [amount, setAmount] = useState("500");
  const [bump, setBump] = useState(0);
  const [made, setMade] = useState<{
    id: string;
    from: string;
    message: string;
    link: string;
    image?: string;
  } | null>(null);
  const [making, setMaking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cardPrompt, setCardPrompt] = useState(CARD_PROMPT);
  const [chosenModel, setChosenModel] = useState("");
  const [cardImage, setCardImage] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [drawError, setDrawError] = useState<string | null>(null);
  const pictureModels = useMemo(() => {
    const list: Model[] = [];
    const seen = new Set<string>();
    for (const model of models) {
      if (!paints(model) || seen.has(model.id)) continue;
      seen.add(model.id);
      list.push(model);
    }
    return list;
  }, [models]);
  const preferredModel = useMemo(
    () =>
      pictureModels.find((m) => m.id === DEFAULT_CARD_MODEL) ??
      pictureModels.find((m) =>
        /seedream|seed\s*dream/i.test(`${m.id} ${m.name}`)
      ) ??
      pictureModels[0] ??
      null,
    [pictureModels]
  );
  const model =
    pictureModels.find((m) => m.id === chosenModel) ?? preferredModel;
  const fromEl = useRef<HTMLInputElement>(null);
  const messageEl = useRef<HTMLTextAreaElement>(null);
  const field = useRef<HTMLLabelElement>(null);

  // who it is from, as last time
  useEffect(() => {
    if (fromEl.current && !fromEl.current.value)
      fromEl.current.value = remembered();
  }, []);

  const have = mint.bal;
  const n = +amount || 0;
  // as a token: the mint may keep a fee for making it and for claiming it (the gift carries that one)
  const [fees, setFees] = useState<{
    at: string;
    fee: number | null;
    most: number;
  } | null>(null);
  const feesAt = `${mint.active?.url} ${have} ${n}`;
  useEffect(() => {
    const from = purse();
    const url = mint.active?.url;
    if (!from || !url || !have) return;
    let live = true;
    from.tokenFees(url, n).then(
      (f) => live && setFees({ at: feesAt, ...f }),
      (e) => console.warn("Could not work out the mint's fee for a gift", e)
    );
    return () => {
      live = false;
    };
  }, [feesAt]);
  const known = fees?.at === feesAt ? fees : null;
  const most = known?.most ?? have;
  const fee = known?.fee ?? 0;

  const drawCard = async () => {
    const prompt = cardPrompt.trim();
    if (!prompt || !model || !account || drawing) return;
    setDrawing(true);
    setDrawError(null);
    const stop = new AbortController();
    try {
      const picture = pictureOf(model, { n: 1, resolution: cardResolution(model) });
      if (!picture) throw new Error("That model cannot draw a picture.");
      const { urls } = await account.picture(
        prompt,
        { id: model.id, picture: { ...picture, aspect_ratio: CARD_RATIO } },
        stop.signal
      );
      const first = urls[0];
      if (!first) throw new Error("The image model sent no picture.");
      const image = /^data:image\//i.test(first)
        ? first
        : await account.files.fromLink(first, stop.signal);
      if (!image) throw new Error("The card picture could not be loaded.");
      setCardImage(image);
    } catch (e) {
      console.error("Could not draw the Christmas card:", e);
      setDrawError(
        e instanceof Error ? e.message : "The card could not be drawn."
      );
    } finally {
      setDrawing(false);
    }
  };

  const make = async () => {
    const from = purse();
    if (!from || !mint.active || !(n > 0 && n <= most) || making) return;
    if (kind === "card" && !cardImage) return;
    const name = (fromEl.current?.value ?? "").trim().slice(0, 40);
    const message = (messageEl.current?.value ?? "").trim();
    remember(name);
    const url = mint.active.url;
    // its coins are made from a seed of its own, so its link need hold only that (and its message)
    const seed = giftSeed();
    const memo = name ? `${message} — ${name}` : message || undefined;
    setMaking(true);
    setFailed(false);
    let token: string;
    let card: { hash: string; servers: string[] } | undefined;
    try {
      if (kind === "card") {
        if (!cardImage || !cards) throw new Error("The card cannot be uploaded.");
        // the card goes up before any sats leave: a card that cannot be saved costs nothing
        card = await cards.upload(cardImage, seed);
      }
      // a token like any other: listed until it is opened or taken back
      token = await from.send(url, n, undefined, undefined, seed);
    } catch (e) {
      console.error("Could not make the gift:", e);
      setFailed(true);
      return;
    } finally {
      setMaking(false);
    }
    // its own listing, found by the token itself (another tab may make one at the same moment)
    const fresh = useUnclaimedTokensStore
      .getState()
      .unclaimedTokens.find((t) => t.token === token);
    if (!fresh) return;
    const link = giftLink({ seed, mint: url, memo, card });
    // so Your tokens can say it is a gift, and copy its link again
    rememberMade({ id: giftId(seed), token: fresh.token, link, memo, at: Date.now() });
    setMade({
      id: fresh.id,
      from: name,
      message,
      link,
      image: kind === "card" ? (cardImage ?? undefined) : undefined,
    });
    say(
      kind === "card"
        ? `Christmas gift of ${fmt(satsOf(fresh.amount, fresh.unit))} sats ready`
        : `Gift of ${fmt(satsOf(fresh.amount, fresh.unit))} sats ready`
    );
  };

  const t = made ? tokens.find((x) => x.id === made.id) : null;
  if (made && t) {
    const sats = satsOf(t.amount, t.unit);
    const link = made.link;
    const line = `${made.from ? `${made.from} sent you` : "Here are"} ${fmt(sats)} sats to chat with AI. No sign-up, just open the link.`;
    return (
      <Pane
        cls="is-inv"
        dir="u"
        fill={
          <div className="wl-inv wl-gift-made">
            {made.image && (
              <img className="wl-gift-art" src={made.image} alt="Christmas card" />
            )}
            <NumT n={sats} />
            {(made.message || made.from) && (
              <p className="wl-gift-card">
                {made.message && <span>“{made.message}”</span>}
                {made.from && <span className="by">from {made.from}</span>}
              </p>
            )}
            <CopyLine
              value={link}
              copied={copied === t.id}
              label="Copy gift link"
              onCopy={() => void copy(link, t.id)}
            />
            <div className="wl-inv-slot">
              <p className="wl-status" role="status">
                Whoever opens it first gets the sats. Until then you can take it
                back from Your tokens.
              </p>
            </div>
          </div>
        }
        main={
          <div className="wl-two">
            <button
              type="button"
              className="wl-go"
              onClick={() => void copy(link, t.id)}
            >
              <Icon name={copied === t.id ? "check" : "link"} size={16} />
              {copied === t.id ? "Link copied" : "Copy link"}
            </button>
            {typeof navigator !== "undefined" &&
            typeof navigator.share === "function" ? (
              <button
                type="button"
                className="wl-soft"
                onClick={() =>
                  void navigator
                    .share({ text: line, url: link })
                    .catch(() => {})
                }
              >
                <Share />
                Share
              </button>
            ) : (
              <button
                type="button"
                className="wl-soft"
                onClick={() => setMade(null)}
              >
                Done
              </button>
            )}
          </div>
        }
        after={
          <button type="button" className="wl-link" onClick={toTokens}>
            Your tokens
          </button>
        }
      />
    );
  }

  const over = n > most;
  const mn = mint.active?.name ?? "this mint";
  const kept = fee > 0 ? `The mint keeps ${fmt(fee)} as its fee` : undefined;
  return (
    <Pane
      cls="is-top"
      fill={
        <div className="wl-gift">
          <p className="wl-gift-lead">
            Give a friend AI chats. No sign-up, no card: they open the link and
            start.
          </p>
          <div className="wl-gift-modes" role="group" aria-label="Gift type">
            <button
              type="button"
              className="wl-gift-mode"
              aria-pressed={kind === "sats"}
              onClick={() => {
                onKind("sats");
                setFailed(false);
              }}
            >
              Sats
            </button>
            <button
              type="button"
              className="wl-gift-mode"
              aria-pressed={kind === "card"}
              onClick={() => {
                onKind("card");
                setFailed(false);
              }}
            >
              Christmas card
            </button>
          </div>
          {kind === "card" && (
            <div className="wl-gift-cardbox">
              {cardImage && (
                <img
                  className="wl-gift-art"
                  src={cardImage}
                  alt="Christmas card preview"
                />
              )}
              <label className="wl-gift-f">
                <span>Christmas card prompt</span>
                <textarea
                  className="wl-gift-prompt"
                  rows={5}
                  maxLength={1000}
                  value={cardPrompt}
                  onChange={(e) => setCardPrompt(e.target.value)}
                  placeholder="A cozy Christmas card with a snowy cabin..."
                />
              </label>
              <label className="wl-gift-f">
                <span>Image model</span>
                <select
                  value={model?.id ?? ""}
                  disabled={drawing || !pictureModels.length}
                  onChange={(e) => setChosenModel(e.target.value)}
                >
                  {pictureModels.length ? (
                    pictureModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {shortModelName(m.name, m.id)}
                      </option>
                    ))
                  ) : (
                    <option value="">No image model available</option>
                  )}
                </select>
              </label>
              <button
                type="button"
                className="wl-go wl-gift-draw"
                data-busy={drawing ? "" : undefined}
                disabled={
                  drawing || !model || !cardPrompt.trim() || !account
                }
                onClick={() => void drawCard()}
              >
                {drawing ? (
                  <>
                    <Spin />
                    Drawing the card
                  </>
                ) : (
                  <>
                    <Icon name="image" size={16} />
                    {cardImage ? "Draw another card" : "Draw Christmas card"}
                  </>
                )}
              </button>
              {drawError && <Note kind="warn" text={drawError} center />}
            </div>
          )}
          <div className="wl-amtset">
            <Amount
              value={amount}
              onChange={setAmount}
              onEnter={() => void make()}
              bump={bump}
              fieldRef={field}
              warn={over}
              buys={
                n > have ? (
                  <Two a={`Only ${fmt(have)} sats on ${mn}`} />
                ) : over ? (
                  <Two
                    a={`At most ${fmt(most)} sats on ${mn}`}
                    b={`The mint keeps ${fmt(have - most)} as its fee`}
                  />
                ) : n <= 0 ? (
                  <Two a={`You have ${fmt(have)} sats on ${mn}`} />
                ) : (
                  <Two
                    a={`${fmt(have - n - fee)} sats stay with you`}
                    b={kept}
                  />
                )
              }
            />
            <Picks
              list={[
                [100, "100"],
                [500, "500"],
                [1000, "1,000"],
              ]}
              value={n}
              onPick={(p) => {
                setAmount(String(p));
                setBump((b) => b + 1);
              }}
            />
          </div>
          <label className="wl-gift-f">
            <span>From</span>
            <input
              ref={fromEl}
              type="text"
              maxLength={40}
              autoComplete="nickname"
              placeholder="Your name"
            />
          </label>
          <label className="wl-gift-f">
            <span>Message</span>
            <textarea
              ref={messageEl}
              rows={2}
              maxLength={140}
              placeholder="For your exam week. Ask it anything."
            />
          </label>
        </div>
      }
      main={
        <button
          type="button"
          className="wl-go"
          data-busy={making ? "" : undefined}
          disabled={
            making ||
            !(n > 0 && n <= most) ||
            (kind === "card" && (!cardImage || !cards || drawing))
          }
          onClick={() => void make()}
        >
          {making ? (
            <>
              <Spin />
              {kind === "card" ? "Making the card" : "Making the gift"}
            </>
          ) : (
            <>
              <Icon name="gift" size={16} />
              Make gift link
            </>
          )}
        </button>
      }
      after={
        failed ? (
          <Note
            kind="warn"
            text="The gift could not be made. Nothing left your wallet."
            center
          />
        ) : kind === "card" && (!cardImage || !cards) ? (
          <p className="wl-hint">
            {cards
              ? "Draw the card, then the link carries the picture and the sats."
              : "Gift cards need a signed-in account."}
          </p>
        ) : (
          <p className="wl-hint">
            A link that opens once. You can take it back until it is opened.
          </p>
        )
      }
    />
  );
}
