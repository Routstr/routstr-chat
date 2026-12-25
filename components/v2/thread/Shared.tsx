"use client";

import React, { useRef } from "react";
import { useCatalogModels } from "@/features/catalog/view";
import type { SharedChat } from "@/features/share/view";
import { shortModelName } from "../format";
import { Answer } from "./answer/Answer";
import { Mine } from "./mine/Mine";
import { Tips } from "./Tips";

const still = () => {};

/* A chat someone shared by link, read from the top: the same spread as your
   own chats, with nothing to edit or ask again. */
export default function Shared({ chat }: { chat: SharedChat | null | undefined }) {
  // every listed model, so an answer keeps its model's name
  const { models } = useCatalogModels();
  const nameOf = (id?: string) => (id ? shortModelName(models.find((m) => m.id === id)?.name, id) : "assistant");
  const wrap = useRef<HTMLDivElement>(null);
  return (
    <div className="thread-wrap" ref={wrap}>
      <Tips scope={wrap} />
      <div className="thread scroll">
        <div className="thread-box">
          <div className="thread-in">
            {chat === undefined ? (
              <div className="ghost-lines" aria-label="Opening the shared chat">
                <i />
                <i />
                <i />
              </div>
            ) : chat === null ? (
              <p className="shared-gone">This shared chat could not be opened. Its link may be cut short, or its copy is gone.</p>
            ) : (
              chat.messages.map((msg, i) => {
                const v = { index: i, depth: i, vAt: 1, vOf: 1, isLast: i === chat.messages.length - 1, busy: false, onVersion: still };
                if (msg.role === "user") return <Mine key={i} msg={msg} {...v} editing={false} fresh={false} />;
                const name = nameOf(msg._modelId);
                return <Answer key={i} msg={msg} {...v} label={name.toLowerCase()} full={name} />;
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
