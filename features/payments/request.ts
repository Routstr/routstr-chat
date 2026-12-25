import type { StorageAdapter, WalletAdapter } from "@routstr/sdk/wallet";
import type { Pay, PayRequest } from "@/features/chat/ports";
import { nodeModeWords, withNodeModeError } from "./nodeErrors";
import { lockedAfter } from "./lateWrites";
import { promptTokensOf, replyCap } from "./replyCap";
import type { Keys, PayingNode, Purse, RedeemFailure, Sdk } from "./ports";

interface PayDeps {
  keys: Keys;
  purse: Purse;
  sdk: Sdk;
  payingNode(): PayingNode | null;
  /** The account is still the one in use. */
  live(): boolean;
}

// NUT error code: the mint saw these proofs spent already
const ALREADY_SPENT = 11001;
const isSpent = (error: unknown) =>
  (error as { code?: number }).code === ALREADY_SPENT ||
  (error as { reason?: RedeemFailure }).reason === "spent";

/** The credit still keeps `token`, as a provider's API key or an X-Cashu
 *  record: the provider may hold it already. */
const keeps = (storage: StorageAdapter, token: string) =>
  storage.getAllApiKeys().some((key) => key.key === token) ||
  Object.values(storage.getXcashuTokens()).some((records) =>
    records.some((record) => record.token === token)
  );

const sourceChanged = () =>
  new DOMException(
    "Account or payment source changed. Send again.",
    "AbortError"
  );

/**
 * The wallet as the SDK sees it during one request or refund. It spends only
 * while `canSpend` holds, never in node mode; refunds always reach the purse,
 * which belongs to the account that started the request. Every amount is in
 * sats, so no mint is reported as msat.
 */
export function sdkWallet(
  purse: Purse,
  canSpend: () => boolean,
  node: boolean,
  {
    recover,
    listed,
  }: {
    /** Asks the provider what it holds for a token the mint calls spent. */
    recover?: (token: string) => Promise<number | undefined>;
    /** The credit still keeps this token (`keeps`). */
    listed?: (token: string) => boolean;
  } = {}
): WalletAdapter {
  const check = () => {
    if (!canSpend()) throw sourceChanged();
  };
  return {
    getBalances: async () => {
      check();
      return purse.balances();
    },
    getMintUnits: () => ({}),
    getActiveMintUrl: () => {
      check();
      return purse.activeMint();
    },
    sendToken: async (mintUrl, amount, _p2pk, persistToken) => {
      check();
      if (node) throw new Error("Node mode: refusing to pay from your wallet.");
      return purse.send(mintUrl, amount, persistToken);
    },
    receiveToken: async (token) => {
      try {
        // A token the credit keeps comes back after a failed reply, and the
        // provider may have taken it already: received only if its mint
        // takes it now, else the SDK keeps its record for the next refund.
        // A payout is the wallet's once taken, even while its mint waits.
        const amount = listed?.(token)
          ? await purse.redeem(token)
          : (await purse.take(token)).sats;
        return { success: true, amount, unit: "sat" };
      } catch (error) {
        // The mint says it is spent: `recover` asks the provider what it holds
        // for it. Spent elsewhere (a payout this wallet already took), or now
        // an exported key: the wallet received nothing either way.
        if (isSpent(error) && recover) {
          try {
            if ((await recover(token)) !== undefined) {
              return { success: true, amount: 0, unit: "sat" };
            }
          } catch (adoptError) {
            console.warn(
              "The provider did not say what it holds yet",
              adoptError
            );
          }
        }
        // The SDK keeps the key or the X-Cashu token and claims it again later
        return {
          success: false,
          amount: 0,
          unit: "sat",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}

// your words come first in a question, before its files and their text
const promptOf = (messages: { role: string; content: unknown }[]) => {
  const content = messages.at(-1)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const words: string[] = [];
  for (const part of content) {
    if (part?.type !== "text" || typeof part.text !== "string") break;
    words.push(part.text);
  }
  return words.join("\n");
};

/** The question's pictures, as a picture model is given them to work from. */
const referencesOf = (messages: { role: string; content: unknown }[]) => {
  const content = messages.at(-1)?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((part) =>
    part?.type === "image_url" && typeof part.image_url?.url === "string"
      ? [{ type: "image_url", image_url: { url: part.image_url.url } }]
      : []
  );
};

/** Pays for the requests of one turn through the Routstr SDK, under one hold
 *  of the account's payment lock: they run at once, and nothing else pays
 *  until all of them have settled. A failure before they start fails them
 *  all; after that, each fails alone. */
export function createPay(deps: PayDeps): Pay {
  return (requests) => {
    const each = payTogether(deps, requests);
    return requests.map((_, i) =>
      each.then((settled) => {
        const result = settled[i];
        if (result.status === "rejected") throw result.reason;
      })
    );
  };
}

async function payTogether(
  deps: PayDeps,
  requests: PayRequest[]
): Promise<PromiseSettledResult<void>[]> {
  const node = deps.payingNode();
  const source = node ? "node" : "direct";
  // A request that started in one mode must not route in the other: the
  // SDK's own discovery would turn an unreviewed node off for good
  const sameSource = () => deps.payingNode()?.url === node?.url;
  const release = await deps.keys.lock(allStopped(requests.map((r) => r.signal)));
  let released = false;
  // The turn's requests pay one at a time, and read the wallet only in between:
  // coins being changed at their mint are counted nowhere, so to the others it
  // would look empty. A payment's handoff runs inside its own step and must
  // never wait for another.
  let line: Promise<unknown> = Promise.resolve();
  const inLine = <T>(step: () => Promise<T>): Promise<T> => {
    const done = line.then(step);
    line = done.catch(() => {});
    return done;
  };
  try {
    await deps.keys.reload(source);
    if (!sameSource()) throw sourceChanged();
    const storage = lockedAfter(
      deps.keys.storage(source),
      () => released,
      deps.keys,
      source
    );
    if (node) {
      await deps.sdk.ensureNode(node.url);
      // setApiKey refuses to overwrite a key
      if (storage.getApiKey(node.url)?.key !== node.apiKey) {
        storage.replaceApiKey!(node.url, node.apiKey);
        await deps.keys.flush("node");
      }
      if (!sameSource()) throw sourceChanged();
    }
    const warm = deps.sdk.warm();
    return await Promise.allSettled(
      requests.map(async ({ messages, model, callbacks: given, signal }) => {
        if (signal.aborted) return;
        let answered = false;
        const callbacks: PayRequest["callbacks"] = {
          ...given,
          onMessageAppend: (message) => {
            answered = true;
            given.onMessageAppend(message);
          },
        };
        // The SDK may top a key up in the background after the answer: once
        // this request is over that must not spend
        let settled = false;
        const own = sdkWallet(
          deps.purse,
          () => !settled && !signal.aborted && deps.live() && sameSource(),
          Boolean(node),
          { listed: (token) => keeps(storage, token) }
        );
        const wallet: WalletAdapter = {
          ...own,
          getBalances: () => inLine(own.getBalances),
          sendToken: (...args) => inLine(() => own.sendToken(...args)),
        };
        const forcedProvider = node ? node.url : (warm && model.provider) || undefined;
        try {
          if (model.picture) {
            const { n, resolution, quality } = model.picture;
            const references = referencesOf(messages);
            callbacks.onPaymentProcessing?.(true);
            const { urls, sats, requestId } = await deps.sdk.pictures({
              modelId: model.id,
              body: {
                prompt: promptOf(messages),
                ...(n > 1 && { n }),
                ...(resolution && { resolution }),
                ...(quality && { quality }),
                ...(references.length > 0 && { input_references: references }),
              },
              forcedProvider,
              torMode: deps.sdk.torMode(),
              walletAdapter: wallet,
              storageAdapter: storage,
              signal,
              ...warm,
            });
            if (!urls.length) throw new Error("The provider sent no picture.");
            if (sats !== undefined) callbacks.onCost?.(sats);
            callbacks.onMessageAppend({ role: "assistant", content: urls.map((url) => ({ type: "image_url", image_url: { url } })) });
            if (requestId) callbacks.onRequestId?.(requestId);
            return;
          }
          await deps.sdk.request(
            {
              messageHistory: messages,
              modelId: model.id,
              maxTokens: replyCap(model.room, () => promptTokensOf(messages)),
              // The node is the only provider in node mode. Elsewhere a pinned
              // provider is forced only when the SDK reads our warm cache: cold, it
              // refetches and throws if that provider dropped the model.
              forcedProvider,
              torMode: deps.sdk.torMode(),
              walletAdapter: wallet,
              storageAdapter: storage,
              abortSignal: signal,
              ...warm,
            },
            node
              ? {
                  ...callbacks,
                  onMessageAppend: (message) =>
                    callbacks.onMessageAppend(withNodeModeError(message)),
                }
              : callbacks
          );
        } catch (caught) {
          const error = node ? inNodeWords(caught) : caught;
          // the others may answer for a while yet: this one says why now
          if (requests.length > 1 && !answered && !signal.aborted) {
            callbacks.onMessageAppend({ role: "system", content: error instanceof Error ? error.message : String(error) });
            return;
          }
          throw error;
        } finally {
          settled = true;
        }
      })
    );
  } catch (error) {
    throw node ? inNodeWords(error) : error;
  } finally {
    await line;
    released = true;
    try {
      await deps.keys.flush(source);
    } finally {
      release();
    }
  }
}

/** `error` as node mode says it, where its words differ. */
function inNodeWords(error: unknown): unknown {
  const words = error instanceof Error ? error.message : String(error);
  const said = nodeModeWords(words);
  return said === words ? error : new Error(said, { cause: error });
}

/** Aborts once every one of `signals` has: a wait for the lock ends only
 *  when no request still wants it. */
function allStopped(signals: AbortSignal[]): AbortSignal {
  const all = new AbortController();
  const check = () => {
    if (signals.every((signal) => signal.aborted)) all.abort();
  };
  signals.forEach((signal) => signal.addEventListener("abort", check, { once: true }));
  check();
  return all.signal;
}
