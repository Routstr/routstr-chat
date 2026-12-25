"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReplyTime } from "@/features/chat/view";
import type { Message } from "@/types/chat";
import { Icon } from "../../icons";
import { CopyTool } from "../atoms/CopyTool";
import { Vers } from "../atoms/Vers";
import { useReducedMotion } from "../../motion";
import { costLabel } from "../atoms/helpers";
import { Receipt } from "./Receipt";

export function Strip({
  text,
  versions,
  cost,
  roll,
  time,
  pictures,
  model,
  canRetry,
  onRetry,
  onRetryWith,
  ended,
}: {
  text: string;
  versions?: { at: number; of: number; go: (d: -1 | 1) => void };
  cost?: string;
  roll?: number;
  /** how this answer came, when this browser asked for it */
  time?: ReplyTime;
  pictures: boolean;
  model: string;
  canRetry: boolean;
  onRetry?: () => void;
  onRetryWith?: () => void;
  ended?: Message["_ended"];
}) {
  const [turning, setTurning] = useState(false);
  const [open, setOpen] = useState(false);
  const receipt = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback((back?: boolean) => {
    setOpen(false);
    if (back) btn.current?.focus();
  }, []);
  const how = ended && (ended === "cut" ? "broke off" : "stopped");
  const said = (
    <>
      {how && (
        <>
          {how}
          {(roll || cost) && <span className="stop-dot"> · </span>}
        </>
      )}
      {roll ? <RollingCost value={roll} /> : cost}
    </>
  );
  return (
    <div className="rd-strip">
      {versions && versions.of > 1 && <Vers {...versions} />}
      <div className="rd-tools">
        <CopyTool text={text} />
        {onRetry && (
          <button
            type="button"
            className={`rd-tool${turning ? " is-turning" : ""}`}
            onClick={(e) => {
              const keys = e.currentTarget.matches(":focus-visible");
              setTurning(true);
              window.setTimeout(() => setTurning(false), 440);
              onRetry();
              if (keys) requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".island textarea")?.focus({ preventScroll: true }));
            }}
            disabled={!canRetry}
            aria-label="Try again"
            data-tip="Try again"
          >
            <Icon name="retry" />
          </button>
        )}
        {onRetryWith && (
          <button
            type="button"
            className="rd-tool"
            onClick={onRetryWith}
            disabled={!canRetry}
            aria-label="Try again with another model"
            data-tip="Another model"
          >
            <Icon name="swap" />
          </button>
        )}
      </div>
      <p className="rd-sum">
        <span className="rd-model">{model}</span>
        {time ? (
          <button
            ref={btn}
            type="button"
            className="rd-cost rd-cost-btn"
            aria-expanded={open}
            aria-controls={open ? receipt : undefined}
            aria-label={[how, roll ? costLabel(roll) : cost, "about this answer"].filter(Boolean).join(", ")}
            onClick={() => setOpen(!open)}
          >
            {said}
            <Icon name="info" />
          </button>
        ) : (
          <span className="rd-cost">{said}</span>
        )}
      </p>
      {open && time && <Receipt id={receipt} anchor={btn} time={time} pictures={pictures} onClose={close} />}
    </div>
  );
}

/** A just-finished reply's cost counts up once, instead of appearing. */
function RollingCost({ value }: { value: number }) {
  const reduce = useReducedMotion();
  const [v, setV] = useState(0);
  useEffect(() => {
    if (reduce) return;
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 520);
      setV(value * (1 - Math.pow(1 - t, 3)));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, reduce]);
  return <>{costLabel(Math.max(reduce ? value : v, 0.001))}</>;
}
