import { useState } from "react";
import { useAccountChat, useRun, type RunSnapshot } from "@/features/chat/view";
import type { Message } from "@/types/chat";
import { UNANSWERED } from "./Trouble";

type Run = { parentId?: string; getSnapshot(): RunSnapshot };
const NONE: Run[] = [];
const LOST = [UNANSWERED];

/** What a request left to say once it ended: that its answer could not be
 *  saved, why it failed, or that you stopped it. None when it answered. */
function noteOf({ phase, error, unsaved }: RunSnapshot): Message | null {
  if (unsaved) return { role: "system", content: unsaved };
  if (phase === "failed") return { role: "system", content: error ?? "Something went wrong." };
  if (phase === "stopped") return { role: "system", content: "Generation stopped." };
  return null;
}

/** What the last requests left to say: the notes of the runs since the last
 *  one that brought words, oldest first. */
export function notesOf(runs: RunSnapshot[]): Message[] {
  const notes: Message[] = [];
  for (let i = runs.length - 1; i >= 0; i--) {
    const note = noteOf(runs[i]);
    if (!note || (notes.length && runs[i].message)) break;
    notes.unshift(note);
  }
  return notes;
}

/** The notes after a chat's last message, and the words the last request they are
 *  about left before it stopped or broke off. Failed tries of one question pile
 *  up, so a repeat reads as "no reply after three tries"; an answer, or a new
 *  question, starts over. A question last with none, left by this tab's page
 *  going away mid-turn, says no answer was kept. */
export function useNotes(conversationId: string | null, questionId: string | undefined, lastId: string | undefined): { notes: Message[]; left?: Message } {
  const chat = useAccountChat()?.chat;
  const snapshot = useRun(conversationId);
  // a turn that asked several models says each one's trouble in its own column
  const turn = conversationId ? chat?.getRuns(conversationId) : undefined;
  const run = turn?.length === 1 ? turn[0] : undefined;
  const key = `${conversationId} ${questionId}`;
  const [seen, setSeen] = useState({ key, runs: NONE });
  let runs = seen.key === key ? seen.runs : NONE;
  const ended = snapshot && !["preparing", "paying", "thinking", "answering"].includes(snapshot.phase);
  // only runs that answer this question (or follow what it left): a run of the question before
  // can still be the latest for a moment after this one is saved
  const ours = run?.parentId !== undefined && (run.parentId === questionId || run.parentId === lastId);
  if (run && ended && ours && !runs.includes(run)) runs = [...runs, run].slice(-10);
  if (seen.key !== key || seen.runs !== runs) setSeen({ key, runs });
  const notes = notesOf(runs.map((r) => r.getSnapshot()));
  if (notes.length) return { notes, left: runs.at(-1)!.getSnapshot().message };
  return { notes: conversationId && questionId === lastId && chat?.cutOff(conversationId) ? LOST : notes };
}
