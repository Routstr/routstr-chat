"use client";

import React from "react";
import { DECLINED, MOST_MODELS, useRunOf, type ReplyTime, type RequestRun } from "@/features/chat/view";
import type { ThreadSlot } from "@/features/history/view";
import { Answer } from "./answer/Answer";
import { textOf } from "./content";
import type { Go } from "./atoms/helpers";
import { Icon } from "../icons";
import Live from "./Live";
import Trouble from "./Trouble";
import { notesOf } from "./useNotes";

/* One question asked of several models at once: their answers side by side,
   a column each, and under each the way to go on with it. Once you do, or
   once the chat has gone on, that one is lit. On a phone they show one at a
   time under the models' names. */

/** One model's place in a question asked of several. */
export interface Column {
  model: string;
  /** Its answer on screen: the version picked, else its newest. */
  shown?: ThreadSlot["displayed"];
  /** Its own versions, oldest first, and which one shows. */
  keys: string[];
  at: number;
  /** This turn's run for it, while it answers or after it failed. */
  run?: RequestRun;
}

const still = () => {};

/** An answer's place as columns: one for each model that answered it or is
 *  asked it now, when two to MOST_MODELS are (a model that failed keeps its
 *  column). Null: it shows as one answer. A model has the same column in every
 *  turn, whichever answers first. */
export function columnsOf(slot: ThreadSlot, runs: readonly RequestRun[]): Column[] | null {
  const turn = runs[0]?.parentId === slot.displayed._prevId ? runs : [];
  // a refusal is no answer: the model you switched to answers alone
  const answers = slot.versions.filter((v) => textOf(v.content).trim() !== DECLINED);
  const models = [...new Set([...turn.map((r) => r.model ?? ""), ...answers.map((v) => v._modelId ?? "")])].sort();
  if (models.length < 2 || models.length > MOST_MODELS) return null;
  return models.map((model) => {
    const versions = answers.filter((v) => (v._modelId ?? "") === model);
    const shown = versions.find((v) => v._eventId === slot.displayed._eventId) ?? versions.at(-1);
    const keys = versions.map((v) => v._eventId);
    return { model, shown, keys, at: shown ? keys.indexOf(shown._eventId) : 0, run: turn.find((r) => r.model === model) };
  });
}

export function Together({
  depth,
  columns,
  times,
  lit,
  decided,
  first,
  seen,
  onSee,
  live,
  isLast,
  busy,
  prompt,
  nameOf,
  fullOf,
  paints,
  onShow,
  onGoOn,
  onRetry,
  onRetryWith,
  onEdit,
}: {
  depth: number;
  columns: Column[];
  /** How each answer came, by its event id. */
  times: Readonly<Record<string, ReplyTime>>;
  /** The answer the chat goes on from. */
  lit?: string;
  /** The chat has gone on from it, or will with its model alone. */
  decided?: boolean;
  /** The model whose answer the chat will go on from, while none is in. */
  first?: string;
  /** Where they show one at a time: the model you tapped. */
  seen?: string;
  onSee: (model: string) => void;
  /** The turn is still answering: the runs show. */
  live: boolean;
  isLast: boolean;
  busy: boolean;
  prompt: string;
  nameOf: (id?: string) => string;
  fullOf: (id?: string) => string;
  paints: (id?: string) => boolean;
  /** Another version of an answer. */
  onShow: (key: string) => void;
  /** The chat goes on from this answer, with its model alone. */
  onGoOn: (key: string, model: string) => void;
  onRetry: (index: number, model: string) => void;
  onRetryWith: (index: number) => void;
  onEdit: (index: number) => void;
}) {
  const litAt = columns.findIndex((c) => !!lit && c.shown?._eventId === lit);
  // one at a time: the one you tapped, else the one answering again, else the one the chat goes on from
  const at = (model?: string) => columns.findIndex((c) => c.model === model);
  const shownAt = [at(seen), at(first), litAt, 0].find((i) => i !== -1);
  const noRoom = columns.filter((c) => c.shown).length >= MOST_MODELS;
  return (
    <section
      className={`rd-together${isLast ? " is-last" : ""}`}
      data-index={depth}
      data-live={live ? "" : undefined}
      data-cols={columns.length}
      style={{ "--cols": columns.length } as React.CSSProperties}
      aria-label={`${columns.length} answers side by side`}
    >
      <div className="rd-tabs" role="group" aria-label="Answers">
        {columns.map((c, i) => (
          <button
            key={c.model}
            type="button"
            className="rd-tab"
            aria-pressed={i === shownAt}
            onClick={() => onSee(c.model)}
          >
            {nameOf(c.model)}
          </button>
        ))}
      </div>
      {columns.map((c, i) => {
        const on = i === shownAt;
        const next = !live && i === litAt;
        const glow = next && !!decided;
        return (
          <div key={c.model} className="rd-col" data-on={on ? "" : undefined} data-next={next ? "" : undefined} data-lit={glow ? "" : undefined}>
            {c.shown && (
              <Answer
                key={c.shown._eventId}
                msg={c.shown}
                time={times[c.shown._eventId]}
                index={depth}
                depth={depth}
                vAt={c.at + 1}
                vOf={c.keys.length}
                isLast={isLast}
                busy={busy}
                label={nameOf(c.model)}
                full={fullOf(c.model)}
                painted={paints(c.model)}
                onVersion={((_, d) => onShow(c.keys[Math.min(c.keys.length - 1, Math.max(0, c.at + d))])) as Go}
                onRetry={(index) => onRetry(index, c.model)}
                onRetryWith={columns.length < MOST_MODELS ? onRetryWith : undefined}
              />
            )}
            {c.run && (
              <LiveColumn run={c.run} shown={c.shown?._eventId} keys={c.keys} depth={depth} label={nameOf(c.model)} full={fullOf(c.model)} painted={paints(c.model)} prompt={prompt} stored={!live} over={!busy} noRoom={noRoom}
                onRetry={() => onRetry(depth, c.model)} onEdit={onEdit} />
            )}
            {c.shown && (
              <button type="button" className="rd-go" disabled={glow || busy} onClick={() => onGoOn(c.shown!._eventId, c.model)}>
                {glow && <Icon name="check" size={13} />}
                <span>{glow ? "Going" : "Go"} on with {fullOf(c.model)}</span>
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** A model still answering, done and waiting for the others, or, once its
 *  answer ended, what the answer on screen (`shown`) does not say: why it broke
 *  off or was not kept, the words history could not take, and another try of
 *  this model. Under a `stored` answer, as a try again of it, until its own
 *  answer is kept. */
function LiveColumn({ run, shown, keys, depth, label, full, painted, prompt, stored, over, noRoom, onRetry, onEdit }: {
  run: RequestRun; shown?: string; keys: string[]; depth: number; label: string; full: string; painted: boolean; prompt: string; stored: boolean; over: boolean; noRoom: boolean; onRetry: () => void; onEdit: (index: number) => void;
}) {
  const snapshot = useRunOf(run);
  const message = snapshot?.message;
  const kept = message?._eventId;
  const cut = message?._ended === "cut";
  if (stored && kept && !cut) return null;
  if (snapshot && (snapshot.phase === "failed" || (over && !kept))) {
    const said = notesOf([snapshot]);
    const msgs = said.length ? said : [{ role: "system" as const, content: snapshot.error ?? "No answer came." }];
    return (
      <>
        {message && !(kept && (stored || kept === shown)) && (
          <Answer msg={message} index={depth} depth={depth} vAt={1} vOf={1} isLast={over} busy={!over} label={label} full={full} painted={painted} onVersion={still} onRetry={onRetry} />
        )}
        <Trouble msgs={msgs} index={depth} isLast={over} label={label} model={full} kept={cut} keptAt={stored && kept && kept !== shown ? keys.indexOf(kept) + 1 : undefined} noRoom={noRoom} onEdit={onEdit} onRetry={onRetry} />
      </>
    );
  }
  return <Live run={run} label={label} prompt={prompt} makesImages={false} onFold={still} />;
}
