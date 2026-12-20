"use client";

import React, { useState } from "react";
import { MOST_MODELS, useRunOf, type RequestRun } from "@/features/chat/view";
import type { ThreadSlot } from "@/features/history/view";
import { Answer } from "./answer/Answer";
import type { Go } from "./atoms/helpers";
import { Icon } from "../icons";
import Live from "./Live";
import Trouble from "./Trouble";
import { notesOf } from "./useNotes";

/* One question asked of several models at once: their answers side by side,
   a column each, and the one the chat goes on from lit. On a phone they show
   one at a time under the models' names. */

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
 *  column). Null: it shows as one answer. */
export function columnsOf(slot: ThreadSlot, runs: readonly RequestRun[]): Column[] | null {
  const turn = runs[0]?.parentId === slot.displayed._prevId ? runs : [];
  const models = [...new Set([...turn.map((r) => r.model ?? ""), ...slot.versions.map((v) => v._modelId ?? "")])];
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
  live,
  isLast,
  busy,
  prompt,
  nameOf,
  fullOf,
  paints,
  onShow,
  onRetry,
  onRetryWith,
  onEdit,
}: {
  depth: number;
  columns: Column[];
  /** The answer the chat goes on from. */
  lit?: string;
  /** The turn is still answering: the runs show. */
  live: boolean;
  isLast: boolean;
  busy: boolean;
  prompt: string;
  nameOf: (id?: string) => string;
  fullOf: (id?: string) => string;
  paints: (id?: string) => boolean;
  /** The chat goes on from this answer. */
  onShow: (key: string) => void;
  onRetry: (index: number, model: string) => void;
  onRetryWith: (index: number) => void;
  onEdit: (index: number) => void;
}) {
  // where they show one at a time: the one you tap, else the one the chat goes on from
  const [seen, setSeen] = useState<number | null>(null);
  const litAt = columns.findIndex((c) => !!lit && c.shown?._eventId === lit);
  const shownAt = Math.min(seen ?? Math.max(0, litAt), columns.length - 1);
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
            onClick={() => setSeen(i)}
          >
            {nameOf(c.model)}
          </button>
        ))}
      </div>
      {columns.map((c, i) => {
        const on = i === shownAt;
        const glow = !live && i === litAt;
        return (
          <div key={c.model} className="rd-col" data-on={on ? "" : undefined} data-lit={glow ? "" : undefined}>
            {c.shown && (
              <>
                <Answer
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
                  onRetryWith={onRetryWith}
                />
                {!glow && (
                  <button type="button" className="rd-go" onClick={() => onShow(c.shown!._eventId)}>
                    Go on with this
                  </button>
                )}
              </>
            )}
            {c.run && (
              <LiveColumn run={c.run} depth={depth} label={nameOf(c.model)} full={fullOf(c.model)} prompt={prompt} stored={!live} over={!busy}
                onRetry={() => onRetry(depth, c.model)} onEdit={onEdit} />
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
