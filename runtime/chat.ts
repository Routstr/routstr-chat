import { ReplyCosts } from "@/features/chat/costs";
import type { Attachments, ChatHistory } from "@/features/chat/ports";
import { ChatService } from "@/features/chat/service";
import type { AccountChatView } from "@/features/chat/view";
import { AutoRefund } from "@/features/payments/autoRefund";
import { heldSats, keyCredit, keysSats } from "@/features/payments/held";
import type {
  Adopt,
  Keys,
  OldCredit,
  OtherDevices,
  PayingNode,
  Purse,
  Sdk,
} from "@/features/payments/ports";
import { checkOtherDevices, refundCredit } from "@/features/payments/refund";
import { createPay } from "@/features/payments/request";
import { owned } from "@/features/session/owned";

interface AccountChatDeps {
  owner: string;
  /** Where reply costs are kept (localStorage). */
  storage: Pick<Storage, "getItem" | "setItem">;
  /** This tab's own storage (sessionStorage). */
  tab: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  locks?: Pick<LockManager, "request">;
  history: ChatHistory;
  attachments: Attachments;
  keys: Keys & { subscribeCredit(listener: () => void): () => void };
  /** Built for this account only. */
  purse: Purse;
  sdk: Sdk;
  payingNode(): PayingNode | null;
  oldCredit: OldCredit;
  otherDevices: OtherDevices;
  /** A token a provider spent becomes this account's exported key. */
  adopt: Adopt;
}

/** Chat and its payments for one account, for as long as it is the one in use. */
export interface AccountChat extends Omit<AccountChatView, "files"> {
  /** Stops new work. Turns already paying settle into this account. */
  dispose(): void;
}

export function createAccountChat(deps: AccountChatDeps): AccountChat {
  let live = true;
  const payments = { ...deps, live: () => live };
  // the same owned key the old screens read, in main's format
  const costs = new ReplyCosts(
    deps.storage,
    owned("sats_spent_by_event", deps.owner),
    deps.sdk.cost
  );
  const pay = createPay(payments);
  const chat = new ChatService({
    history: deps.history,
    attachments: deps.attachments,
    pay,
    costs,
    tab: deps.tab,
    locks: deps.locks,
  });
  // main's old shared credit, read from disk at the start and after each
  // refund (a sweep writes it through its own copy)
  let oldHeld = 0;
  const heldListeners = new Set<() => void>();
  const readOld = () =>
    deps.oldCredit.load().then(
      (old) => {
        oldHeld = heldSats(old);
        heldListeners.forEach((listener) => listener());
      },
      (error) => console.warn("Could not read the old credit", error)
    );
  void readOld();
  // what each provider's key holds, the same object until that changes
  let atEach: Readonly<Record<string, number>> = {};
  const keysHold = () => {
    if (deps.payingNode()) return null;
    const next = keyCredit(deps.keys.storage("direct"));
    const same =
      Object.keys(next).length === Object.keys(atEach).length &&
      Object.entries(next).every(([base, sats]) => atEach[base] === sats);
    if (!same) atEach = next;
    return atEach;
  };
  // refunds moving credit right now: from taking the payment lock until the
  // old credit is read again (one waiting for the lock moves nothing yet)
  let returning = 0;
  const refund = (force: boolean) => {
    let moved = false;
    const moving = () => {
      moved = true;
      returning++;
      heldListeners.forEach((listener) => listener());
    };
    return refundCredit({ ...payments, moving }, force)
      .finally(readOld)
      .finally(() => {
        if (!moved) return;
        returning--;
        heldListeners.forEach((listener) => listener());
      });
  };
  // what the other devices' keys hold, asked beside each automatic refund
  // and never holding one up: a provider may not answer for minutes
  const checkOthers = () =>
    void checkOtherDevices(payments).catch((error) =>
      console.warn("Could not ask what other devices' keys hold", error)
    );
  const auto = new AutoRefund(() => {
    checkOthers();
    return refund(false);
  });
  const unfollow = chat.subscribe(() => auto.activity(chat.busy()));
  auto.start();
  // the backup arrives after the account opens: keys it lists that this tab
  // has not asked their providers about are asked now, not at the next refund
  let asked = "";
  const unwatch = deps.otherDevices.subscribe(() => {
    const listed = deps.otherDevices
      .keys()
      .map((k) => k.key)
      .sort()
      .join(" ");
    if (listed === asked) return;
    asked = listed;
    checkOthers();
  });
  return {
    chat,
    costs,
    picture: async (prompt, model, signal) => {
      const urls: string[] = [];
      let sats: number | undefined;
      const stop = new AbortController();
      const cancel = () => stop.abort();
      if (signal?.aborted) stop.abort();
      else signal?.addEventListener("abort", cancel, { once: true });
      try {
        await pay(
          { messages: [{ role: "user", content: prompt }], model },
          {
            onStreamingUpdate: () => {},
            onThinkingUpdate: () => {},
            onPaymentProcessing: () => {},
            onCost: (cost) => {
              sats = cost;
            },
            onMessageAppend: (message) => {
              if (typeof message.content === "string") return;
              for (const part of message.content) {
                if (part.type === "image_url" && part.image_url?.url)
                  urls.push(part.image_url.url);
              }
            },
          },
          stop.signal
        );
        if (stop.signal.aborted && !urls.length)
          throw new DOMException("Aborted", "AbortError");
        return { urls, sats };
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    },
    refund: () => refund(true),
    held: {
      subscribe(listener) {
        heldListeners.add(listener);
        const unsubscribe = deps.keys.subscribeCredit(listener);
        const unfollow = deps.otherDevices.subscribe(listener);
        return () => {
          heldListeners.delete(listener);
          unsubscribe();
          unfollow();
        };
      },
      // other devices' keys too: a new browser can still return them
      get: () =>
        heldSats(deps.keys.storage("direct")) +
        oldHeld +
        Math.round(keysSats(deps.otherDevices.keys())),
      keys: keysHold,
      returning: () => returning > 0,
    },
    viewing: (conversationId) => auto.viewing(conversationId),
    dispose() {
      live = false;
      unfollow();
      unwatch();
      auto.dispose();
      chat.dispose();
    },
  };
}
