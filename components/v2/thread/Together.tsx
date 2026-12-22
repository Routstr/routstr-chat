"use client";

import React from "react";
import { MOST_MODELS, useRunOf, type RequestRun } from "@/features/chat/view";
import type { ThreadSlot } from "@/features/history/view";
import { Answer } from "./answer/Answer";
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

const noFold = () => {};

/** An answer's place as columns: one for each model that answered it or is
 *  asked it now, when two to MOST_MODELS are (a model that failed keeps its
 *  column). Null: it shows as one answer. A model has the same column in every
 *  turn, whichever answers first. */
export function columnsOf(slot: ThreadSlot, runs: readonly RequestRun[]): Column[] | null {
  const turn = runs[0]?.parentId === slot.displayed._prevId ? runs : [];
  const models = [...new Set([...turn.map((r) => r.model ?? ""), ...slot.versions.map((v) => v._modelId ?? "")])].sort();
  if (models.length < 2 || models.length > MOST_MODELS) return null;
  return models.map((model) => {
    const versions = slot.versions.filter((v) => (v._modelId ?? "") === model);
    const shown = versions.find((v) => v._eventId === slot.displayed._eventId) ?? versions.at(-1);
    const keys = versions.map((v) => v._eventId);
    return { model, shown, keys, at: shown ? keys.indexOf(shown._eventId) : 0, run: turn.find((r) => r.model === model) };
  });
}

export function Together({
  depth,
  columns,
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
              <LiveColumn run={c.run} depth={depth} label={nameOf(c.model)} full={fullOf(c.model)} prompt={prompt} stored={!live} over={!busy}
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

/** A model still answering, done and waiting for the others, or, once the
 *  turn is `over`, one whose answer was not kept: why, as a turn says it, and
 *  another try of this model. Under a `stored` answer, as a try again of it,
 *  until its own answer is kept. */
function LiveColumn({ run, depth, label, full, prompt, stored, over, onRetry, onEdit }: {
  run: RequestRun; depth: number; label: string; full: string; prompt: string; stored: boolean; over: boolean; onRetry: () => void; onEdit: (index: number) => void;
}) {
  const snapshot = useRunOf(run);
  if (stored && snapshot?.message?._eventId) return null;
  if (snapshot && (snapshot.phase === "failed" || (over && !snapshot.message?._eventId))) {
    const said = notesOf([snapshot]);
    const msgs = said.length ? said : [{ role: "system" as const, content: snapshot.error ?? "No answer came." }];
    return <Trouble msgs={msgs} index={depth} isLast={over} label={label} model={full} onEdit={onEdit} onRetry={onRetry} />;
  }
  return <Live run={run} label={label} prompt={prompt} makesImages={false} onFold={noFold} />;
}
