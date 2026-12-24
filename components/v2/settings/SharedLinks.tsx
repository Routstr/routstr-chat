"use client";

import React, { useState } from "react";
import { useHistory, useSharedLinks, type SharedLink } from "@/features/history/view";
import { useShare } from "@/features/share/view";
import { timeAgo } from "../format";
import { Btn, Fold, Grp, Ib, Row, Say, hostOf, plural, useCopied, useToast } from "./parts";

/* Chats shared by link: a copy can be taken down from the file servers, from
   any device the account syncs to. What a reader already saw stays with them. */
export default function SharedLinks({ synced }: { synced: boolean }) {
  const history = useHistory();
  const share = useShare();
  const links = useSharedLinks();
  const toast = useToast();
  const { done, copy } = useCopied();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // the servers that did not confirm the copy gone when last asked
  const [left, setLeft] = useState<{ hash: string; servers: string[] } | null>(null);
  if (!history || !share) return null;

  const stop = async (link: SharedLink, name: string) => {
    if (busy) return;
    setBusy(link.hash);
    try {
      const still = await share.stop(link);
      if (still.length > 0) return setLeft({ hash: link.hash, servers: still });
      await history.keepShare(link.hash, null);
      setOpen(null);
      toast(`Stopped sharing ${name}`);
    } catch (error) {
      console.warn("Could not stop sharing a chat:", error);
      toast("That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Grp id="g-shared" k="Shared links" kv={links.length ? plural(links.length, "link") : ""}>
      {links.length === 0 ? (
        <Row title="No shared links" note="Chats you share by link show up here, so you can stop sharing them." />
      ) : (
        <div className="st-items">
          {links.map((link, i) => {
            const name = link.title || "Untitled chat";
            const still = left?.hash === link.hash ? left.servers.map(hostOf) : [];
            return (
              <React.Fragment key={link.hash}>
                <div className="st-it noic">
                  <div className="st-it-m">
                    <span className="st-it-t">{name}</span>
                    <span className="st-it-s">Shared {timeAgo(link.createdAt * 1000)}</span>
                  </div>
                  <div className="st-it-r">
                    <Ib icon={done === link.hash ? "check" : "copy"} label={done === link.hash ? "Copied" : "Copy link"} hov onClick={() => void copy(link.link, link.hash)} />
                    <Ib
                      icon="trash"
                      label="Stop sharing"
                      hov
                      warn
                      controls={`f-unshare-${i}`}
                      open={open === link.hash}
                      onClick={() => {
                        setLeft(null);
                        setOpen(open === link.hash ? null : link.hash);
                      }}
                    />
                  </div>
                </div>
                <Fold id={`f-unshare-${i}`} open={open === link.hash}>
                  <Say
                    inset="r"
                    acts={
                      <>
                        <Btn onClick={() => setOpen(null)}>Keep sharing</Btn>
                        <Btn kind="warn" icon="trash" busy={busy === link.hash && "Stopping"} onClick={() => void stop(link, name)}>
                          {still.length ? "Try again" : "Stop sharing"}
                        </Btn>
                      </>
                    }
                  >
                    <p>
                      {still.length ? (
                        <>
                          {still.join(" and ")} did not confirm the copy is gone, so the link may still work. Try again in a moment.
                        </>
                      ) : (
                        <>
                          Stop sharing <b>{name}</b>? Its copy is deleted from the file servers and the link stops working. Anyone who already opened it may have kept what they saw.
                        </>
                      )}
                    </p>
                  </Say>
                </Fold>
              </React.Fragment>
            );
          })}
        </div>
      )}
      {!synced && links.length > 0 && (
        <div className="st-more">
          <span className="st-inl">Listed on this device only, while Sync chats is off.</span>
        </div>
      )}
    </Grp>
  );
}
