"use client";

import React, { useState } from "react";
import { useCatalogModels } from "@/features/catalog/view";
import { useAsking } from "@/features/chat/view";
import { titleOf, useConversations, useHistory, useThread } from "@/features/history/view";
import { hasWords, linkTo, useShare } from "@/features/share/view";
import { shortModelName } from "../../format";
import { useOpenChat } from "../../openChat";
import { useUi } from "../../ui";
import { useCopy } from "../../wallet/bits";
import { Swap, Warn, phoneNow } from "./bits";

/* Share this chat: a link anyone can read it by. The copy goes up only when
   asked, and holds the chat as it is now. */
export default function ShareChat({ say }: { say: (t: string) => void }) {
  const ui = useUi();
  const share = useShare();
  const history = useHistory();
  const { id } = useOpenChat();
  const slots = useThread(id) ?? [];
  const messages = slots.map((s) => s.displayed);
  const { models } = useCatalogModels();
  const compared = slots.filter((s) => s.versions.some((v) => v._modelId !== s.displayed._modelId) && hasWords([s.displayed]));
  const last = compared.find((s) => s === slots.at(-1))?.displayed;
  // which of several models' answers the link has
  const has = [
    compared.length > (last ? 1 : 0) && "Where several models answered, the link has the answer you went on from.",
    last && `Your last question has several answers. The link has the one from ${shortModelName(models.find((m) => m.id === last._modelId)?.name, last._modelId)}.`,
  ].filter(Boolean);
  const empty = !hasWords(messages);
  const asking = useAsking(id);
  const chat = useConversations().find((c) => c.id === id);
  // a chat never named goes by its first question as it reads now, not as first asked
  const title = chat?.named ? chat.title : titleOf(messages[0]);
  // a link belongs to the words it was made for
  const shown = [title, ...messages.map((m) => m._eventId)].join();
  const [made, setMade] = useState<{ of: string; link: string } | null>(null);
  const link = made?.of === shown ? made.link : null;
  const [making, setMaking] = useState(false);
  const [failed, setFailed] = useState(false);
  const { copied, copy } = useCopy(say);

  const make = async () => {
    if (!share || !history || empty || making) return;
    setMaking(true);
    setFailed(false);
    try {
      const { hash, code, servers, deleteKey } = await share.share(title, messages);
      const link = linkTo(window.location.origin + window.location.pathname, code);
      // listed in Settings, where it can be stopped from any device
      await history.keepShare(hash, { link, title, deleteKey, servers });
      setMade({ of: shown, link });
      say("Link ready");
    } catch (error) {
      console.warn("Could not share the chat:", error);
      setFailed(true);
    } finally {
      setMaking(false);
    }
  };

  return (
    <div className="pa-view" data-view="share">
      <header className="pa-head">
        <h2 className="pa-t">Share this chat</h2>
        <p className="pa-sub">Anyone with the link can read it, as it is now, until you stop sharing it in Settings. Pictures and files stay with&nbsp;you.</p>
      </header>
      <div className="pa-mid">
        {link && <p className="pa-secret">{link}</p>}
        {empty && messages.length > 0 && <p className="pa-hint">Nothing to share: this chat has only pictures and files.</p>}
        {has.length > 0 && !asking && <p className="pa-hint">{has.join(" ")}</p>}
        {asking && <p className="pa-hint">Wait for the answer to finish, so the link has it.</p>}
        {failed && (
          <p className="pa-hint" data-tone="warn">
            <Warn />
            <span>The link could not be made. Try again in a moment.</span>
          </p>
        )}
        <div className="pa-acts">
          {link ? (
            <>
              <Swap className="prime" icon="copy" idle="Copy link" busy="Copied" mode="copied" on={copied === link} onClick={() => void copy(link, link)} />
              {phoneNow() && typeof navigator.share === "function" && (
                <button className="soft" type="button" onClick={() => void navigator.share({ url: link }).catch(() => {})}>
                  Share
                </button>
              )}
            </>
          ) : (
            <Swap className="prime" icon="link" idle="Make link" busy="Making link" on={making} disabled={!share || empty || asking} onClick={() => void make()} />
          )}
          <button className="pa-link" type="button" onClick={() => ui.setFace("write")}>
            {link ? "Done" : "Not now"}
          </button>
        </div>
      </div>
    </div>
  );
}
