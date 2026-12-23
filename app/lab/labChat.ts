import { ReplyCosts } from "@/features/chat/costs";
import { DEFAULT_FILE_SERVERS, type ChatHistory, type Pay } from "@/features/chat/ports";
import { ChatService } from "@/features/chat/service";
import type { AccountChatView } from "@/features/chat/view";
import type { CatalogService } from "@/features/catalog/service";
import { ANSWER_2, STREAM_3, THINKING } from "@/components/v2/lab/FakeChat";
import { LAB_MODELS, PICKS, labRoutes } from "@/components/v2/lab/catalog";

/* Development only. The real chat engine over the lab's chats, paid by a
   pretend provider that streams canned words, so /lab draws every state of a
   turn as the app does without spending sats. ?fail=1 ?nothink=1 ?loading=1 */

const LAB_SYNC = { on: false, servers: DEFAULT_FILE_SERVERS };
const NO_CREDIT = {};

const memory = (): Pick<Storage, "getItem" | "setItem" | "removeItem"> => {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
};

export function labChat(history: ChatHistory, params: URLSearchParams): AccountChatView {
  const pay: Pay = async ({ messages }, callbacks, signal) => {
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
      });
    callbacks.onPaymentProcessing?.(true);
    await wait(700);
    if (params.get("fail")) {
      await wait(2400);
      if (!signal.aborted) callbacks.onMessageAppend?.({ role: "system", content: "The provider did not respond to this request." });
      return;
    }
    await wait(1600);
    if (!params.get("nothink")) {
      const words = THINKING.split(/(\s+)/);
      let acc = "";
      for (let i = 0; i < words.length && !signal.aborted; i += 3) {
        acc += words.slice(i, i + 3).join("");
        callbacks.onThinkingUpdate?.(acc);
        await wait(40 + Math.random() * 40);
      }
    }
    const parts = (messages.length > 3 ? STREAM_3 : ANSWER_2).split(/(\s+)/);
    let acc = "";
    for (let i = 0; i < parts.length && !signal.aborted; ) {
      // bursty: the network hands over a few words, then pauses
      const n = 2 + Math.floor(Math.random() * 10);
      acc += parts.slice(i, i + n).join("");
      i += n;
      callbacks.onStreamingUpdate?.(acc);
      await wait(40 + Math.random() * 160);
    }
    if (signal.aborted) return;
    callbacks.onMessageAppend?.({ role: "assistant", content: acc });
    callbacks.onRequestId?.(`lab-${Date.now()}`);
  };
  const costs = new ReplyCosts(memory(), "costs", async () => 18 + Math.round(Math.random() * 20));
  const chat = new ChatService({
    history,
    attachments: { forRequest: async (sent) => sent as never, forSave: async (message) => message },
    pay,
    costs,
    tab: memory(),
  });
  return {
    chat,
    costs,
    picture: async () => ({
      urls: [
        `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><defs><radialGradient id="g" cx="30%" cy="25%" r="85%"><stop offset="0" stop-color="#f4d9a8"/><stop offset=".45" stop-color="#c7735a"/><stop offset="1" stop-color="#2b1d33"/></radialGradient></defs><rect width="800" height="800" fill="url(#g)"/><circle cx="560" cy="250" r="90" fill="#fff4dd" opacity=".85"/><path d="M0 610 C180 540 320 660 520 590 S760 560 800 580 V800 H0Z" fill="#1d1426" opacity=".9"/></svg>')}`,
      ],
    }),
    refund: async () => [],
    held: { subscribe: () => () => {}, get: () => 0, keys: () => NO_CREDIT, returning: () => false },
    viewing: () => {},
    // files stay inline in the lab: nothing is kept or copied
    files: {
      load: async () => undefined,
      open: async () => undefined,
      store: async () => ({}),
      fromLink: async () => undefined,
      keep: async () => `lab-${Date.now()}`,
      copy: async () => ({}),
      sync: () => LAB_SYNC,
      setSync: () => {},
      subscribe: () => () => {},
      cleanup: async () => {},
    },
  };
}

/** The lab's catalogue behind the catalogue view. */
export function labCatalog(params: URLSearchParams): CatalogService {
  const snapshot = params.has("loading") ? { models: [], loading: true, off: [], turnedOff: [] } : { models: LAB_MODELS, loading: false, off: [], turnedOff: [] };
  const catalog: Pick<CatalogService, "subscribe" | "getSnapshot" | "picks" | "routes" | "refresh" | "mintsOf" | "providers" | "listing" | "listedAt" | "need" | "pictureRates" | "rooms"> = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    picks: () => PICKS,
    routes: (id) => labRoutes(id).map((r) => ({ baseUrl: r.base, model: r.model })) as never,
    refresh: async () => {},
    // the lab names no provider's mints: new money keeps the wallet's own default
    mintsOf: () => [],
    providers: () => [],
    listing: () => [],
    listedAt: () => undefined,
    // the most one message may take
    need: (model) => model.sats_pricing?.max_cost ?? 0,
    pictureRates: () => ({}),
    rooms: () => ({}),
  };
  return catalog as CatalogService;
}
