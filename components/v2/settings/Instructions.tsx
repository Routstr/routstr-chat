"use client";

import React, { useState } from "react";
import { useObservableState } from "applesauce-react/hooks";
import { useAccountManager } from "@/features/session/view";
import { useInstructions } from "@/features/history/view";
import { Grp, Head } from "./parts";

export default function Instructions() {
  const [saved, save] = useInstructions();
  const { manager } = useAccountManager();
  const active = useObservableState(manager.active$);
  // what is being written, kept once the box is left; the kept text shows otherwise
  const [draft, setDraft] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const keep = () => {
    if (draft === null) return;
    save(draft)?.then(
      () => setDraft((d) => (d === draft ? null : d)),
      (e) => setErr(`Not kept: ${e instanceof Error ? e.message : String(e)}`)
    );
  };
  return (
    <>
      <Head title="Instructions" />
      <Grp id="g-instructions" k="Every answer">
        <textarea
          className="st-in"
          rows={6}
          placeholder="For example: Answer in plain words, the main point first. I write TypeScript. Use metric units."
          aria-label="Your instructions"
          disabled={!active}
          value={draft ?? saved}
          onChange={(e) => {
            setDraft(e.target.value);
            setErr("");
          }}
          onBlur={keep}
        />
        <p className="st-err" role="alert">
          {err}
        </p>
        <p className="st-foot">
          {active
            ? "Every model reads these first, in every chat. They are kept with your chats, so your other devices use them too. Long ones cost a little more per message."
            : "Sign in to write instructions. They are kept with your chats."}
        </p>
      </Grp>
    </>
  );
}
