import { createContext, useContext, useEffect, useState } from "react";
import type { Share, SharedChat } from "./service";

export type { Share, SharedChat } from "./service";
export { codeIn, hasWords, linkTo } from "./service";

/** Filled by the composition root. */
export const ShareContext = createContext<Share | null>(null);

export const useShare = (): Share | null => useContext(ShareContext);

/** The shared chat a code names: undefined while it comes, null when it could
 *  not be read. */
export function useSharedChat(code: string | null): SharedChat | null | undefined {
  const share = useShare();
  const [read, setRead] = useState<{ code: string; chat: SharedChat | null } | null>(null);
  useEffect(() => {
    if (!code || !share) return;
    // an answer for a link already left (another opened since) is dropped
    let left = false;
    share.open(code).then(
      (chat) => !left && setRead({ code, chat }),
      (error) => {
        if (left) return;
        console.warn("Could not open a shared chat:", error);
        setRead({ code, chat: null });
      }
    );
    return () => {
      left = true;
    };
  }, [code, share]);
  return read?.code === code ? read.chat : undefined;
}
