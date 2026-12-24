import { ReplyCosts, ReplyTimes } from "@/features/chat/costs";
import { DEFAULT_FILE_SERVERS, type ChatHistory, type Pay } from "@/features/chat/ports";
import { ChatService } from "@/features/chat/service";
import type { AccountChatView } from "@/features/chat/view";
import type { CatalogService } from "@/features/catalog/service";
import type { UsageLog } from "@/features/wallet/ports";
import type { UsageTrackingEntry } from "@routstr/sdk/storage";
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

// what each pretend answer used, as a node reports it, and when it went out
const used: UsageTrackingEntry[] = [];
const sent = new Map<string, number>();
export const labUsage: UsageLog = { list: async () => used, clear: async () => void (used.length = 0) };

export function labChat(history: ChatHistory, params: URLSearchParams): AccountChatView {
  const pay: Pay = async ({ messages }, callbacks, signal) => {
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
      });
    callbacks.onPaymentProcessing?.(true);
    await wait(700);
    const sentAt = Date.now();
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
    const id = `lab-${Date.now()}`;
    sent.set(id, sentAt);
    const out = Math.round(acc.length / 4) + (params.get("nothink") ? 0 : Math.round(THINKING.length / 4));
    const usd = 0.0124;
    used.unshift({
      id, requestId: id, timestamp: Date.now(), modelId: "lab", baseUrl: "https://ashen.rocks/", provider: "openrouter:openrouter:Anthropic",
      promptTokens: 1204, completionTokens: out, totalTokens: 1204 + out, cacheReadInputTokens: 800,
      cost: usd, totalUsd: usd, satsCost: 13.1, inputMsats: 2300, outputMsats: 10800,
    });
    callbacks.onRequestId?.(id);
  };
  const costs = new ReplyCosts(memory(), "costs", async (id) => used.find((e) => e.id === id)?.satsCost);
  const times = new ReplyTimes(memory(), "times", async (id) => sent.get(id));
  const chat = new ChatService({
    history,
    attachments: { forRequest: async (sent) => sent as never, forSave: async (message) => message },
    pay,
    costs,
    times,
    tab: memory(),
  });
  return {
    chat,
    costs,
    times,
    refund: async () => [],
    publishWallet: async () => true,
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
