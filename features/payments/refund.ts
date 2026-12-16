import type {
  ApiKeyEntry,
  BalanceManager,
  StorageAdapter,
  WalletAdapter,
} from "@routstr/sdk/wallet";
import { lockedAfter } from "./lateWrites";
import type { Adopt, Keys, OldCredit, OtherDevices, Purse, Sdk } from "./ports";
import { sdkWallet } from "./request";

export interface RefundResult {
  baseUrl: string;
  success: boolean;
}

interface RefundDeps {
  keys: Keys;
  purse: Purse;
  sdk: Sdk;
  oldCredit: OldCredit;
  otherDevices: Pick<OtherDevices, "keys" | "drop" | "checked">;
  adopt: Adopt;
  live(): boolean;
  /** The refund holds the payment lock: credit starts moving to the wallet. */
  moving?(): void;
}

// A refund pays whole sats only, so small credit waits for the next chat
const KEEP_BELOW_MSATS = 10_000;
// A recent key may still be getting a top-up. An outstanding refund is
// already underway and its payout needs to be collected even on a new key.
const RECENT_MS = 5 * 60 * 1000;

const due = (key: ApiKeyEntry) =>
  key.refundPendingAt !== undefined || !key.lastUsed || Date.now() - key.lastUsed >= RECENT_MS;

// A refund holds the payment lock, so every reply waits for it: a provider
// that does not say what a key holds in this long keeps the key for the next
// refund (the SDK gives up at 10 s, then the refund would still be asked for)
const ASK_MS = 8_000;

/** What the provider says the key holds, or null when it does not answer in time. */
async function askBalance(balances: BalanceManager, key: ApiKeyEntry, waitForRelease = false) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = Date.now() + ASK_MS;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ASK_MS);
  });
  const read = () => Promise.race([balances.getTokenBalance(key.key, key.baseUrl), timeout]);
  try {
    let balance = await read();
    // Stop ends the stream before Core releases the reservation. For an
    // explicit Return, wait briefly for it before asking for one payout.
    // All reads share the same deadline and ordinary keys need just one.
    if (waitForRelease) {
      for (const delay of [250, 500, 1000, 2000]) {
        if (!balance?.reserved || balance.balanceUnknown || Date.now() + delay >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, delay));
        balance = await read();
      }
    }
    return balance;
  } finally {
    clearTimeout(timer);
  }
}

/** Credit a refund would act on; `force` counts keys just used too. */
const hasCredit = (storage: StorageAdapter, force = true) =>
  storage.getAllApiKeys().some((key) => force || due(key)) ||
  Object.values(storage.getXcashuTokens()).some(
    (tokens) => tokens.length > 0
  ) ||
  storage.getCachedReceiveTokens().length > 0;

/**
 * Brings this account's provider credit back into its wallet. It takes the
 * payment lock, so it waits for a running reply. `force` (the Refund button)
 * takes everything, also keys the account's other devices made; otherwise
 * keys used in the last five minutes and credit under 10 sats stay for the
 * next chat.
 */
export async function refundCredit(
  deps: RefundDeps,
  force: boolean
): Promise<RefundResult[]> {
  const { keys } = deps;
  const [, old] = await Promise.all([keys.ready(), deps.oldCredit.load()]);
  if (!force && !hasCredit(keys.storage("direct"), false) && !hasCredit(old)) {
    return [];
  }
  let results: RefundResult[];
  let refunded: string[] = [];
  let released = false;
  const release = await keys.lock();
  try {
    deps.moving?.();
    await keys.reload("direct");
    const storage = lockedAfter(
      keys.storage("direct"),
      () => released,
      keys,
      "direct"
    );
    // A payout the mint calls spent, met while one provider pays out a key:
    // that provider says what it holds for it. A payout this wallet already
    // took (its key could not be forgotten) is then done, instead of failing
    // on every refund. Only here: after a failed reply the key stays, and the
    // next refund brings it home.
    let refunding: string | undefined;
    const wallet = sdkWallet(deps.purse, deps.live, false, {
      recover: async (token) =>
        refunding ? deps.adopt(token, refunding) : undefined,
    });
    const payingOut: PayingOut = async (baseUrl, payOut) => {
      refunding = baseUrl;
      try {
        return await payOut();
      } finally {
        refunding = undefined;
      }
    };
    results = await refundStorage(deps.sdk, wallet, storage, force, payingOut);
    if (force) {
      const others = await refundOthers(deps, wallet, payingOut);
      results.push(...others.results);
      refunded = others.refunded;
    }
    if (hasCredit(old)) {
      results.push(...(await sweepOld(deps, wallet, payingOut)));
    }
  } finally {
    released = true;
    try {
      await keys.flush("direct");
    } finally {
      release();
    }
  }
  // Forgetting them publishes the key backup, which can wait on the signer:
  // never while holding the payment lock, and never holding up the refund
  if (refunded.length) {
    void deps.otherDevices
      .drop(refunded)
      .catch((error) =>
        console.warn("Could not forget refunded keys yet", error)
      );
  }
  return results;
}

/** main's old shared store, under its device-wide lock and read again under
 *  it: another tab may have swept it while this one waited. */
async function sweepOld(
  deps: RefundDeps,
  wallet: WalletAdapter,
  payingOut: PayingOut
) {
  const release = await deps.oldCredit.lock();
  try {
    // No chat uses the old store's keys, so nothing there waits for one
    return await refundStorage(
      deps.sdk,
      wallet,
      await deps.oldCredit.load(),
      true,
      payingOut
    );
  } finally {
    release();
  }
}

/** Runs one provider's payout of one key. */
type PayingOut = <T>(baseUrl: string, payOut: () => Promise<T>) => Promise<T>;

async function refundStorage(
  sdk: Sdk,
  wallet: WalletAdapter,
  storage: StorageAdapter,
  force: boolean,
  payingOut: PayingOut
): Promise<RefundResult[]> {
  const client = sdk.client(wallet, storage);
  const spender = client.getCashuSpender();
  const mintUrl = wallet.getActiveMintUrl()!;
  const providers = await refundKeys(
    client.getBalanceManager(),
    storage,
    mintUrl,
    force,
    payingOut
  );
  const xcashu = await spender.refundXcashuTokens(mintUrl);
  const held = await spender.recoverCachedReceiveTokens();
  await storage.flush?.();
  return [
    ...providers,
    ...xcashu.map(({ baseUrl, success }) => ({ baseUrl, success })),
    ...held.map(({ success }) => ({ baseUrl: "held refund", success })),
  ];
}

/** Each key of the store paid out by its provider, one at a time, so a
 *  payout the mint calls spent is settled with that provider. `force` (the
 *  Refund button) takes every key; otherwise keys used in the last five
 *  minutes and credit under 10 sats stay for the next chat. */
async function refundKeys(
  balances: BalanceManager,
  storage: StorageAdapter,
  mintUrl: string,
  force: boolean,
  payingOut: PayingOut
): Promise<RefundResult[]> {
  const results: RefundResult[] = [];
  // asking the provider about a key just used would only hold the lock longer
  for (const key of storage.getAllApiKeys().filter((k) => force || due(k))) {
    // A lost reply can leave a key empty or unknown to the balance
    // endpoint. Only the refund endpoint can replay the payout.
    const pending = key.refundPendingAt !== undefined;
    if (!pending) {
      const balance = await askBalance(balances, key, force);
      if (!balance) {
        results.push({ baseUrl: key.baseUrl, success: false });
        continue;
      }
      // a key the provider forgot is done
      if (balance.isInvalidApiKey) {
        storage.removeApiKey(key.baseUrl);
        results.push({ baseUrl: key.baseUrl, success: true });
        continue;
      }
      if (!balance.balanceUnknown) {
        // Show the real balance, also for credit left in place
        storage.updateApiKeyBalance(
          key.baseUrl,
          balance.amount / 1000,
          balance.reserved / 1000
        );
        // An empty key still goes to refundApiKey: it replays a payout the
        // wallet failed to receive
        if (!force && balance.amount > 0 && balance.amount < KEEP_BELOW_MSATS) {
          continue;
        }
      }
    }
    const { success } = await payingOut(key.baseUrl, () =>
      balances.refundApiKey({
        mintUrl,
        baseUrl: key.baseUrl,
        apiKey: key.key,
        forceRefund: force || pending,
      })
    );
    // A payout the mint refused, or a refund that failed part way, may still
    // have emptied the key at the provider: show what it holds now, not what
    // it held before
    if (!success && storage.getApiKey(key.baseUrl)?.key === key.key) {
      const after = await askBalance(balances, key);
      if (after && !after.balanceUnknown && !after.isInvalidApiKey) {
        storage.updateApiKeyBalance(
          key.baseUrl,
          after.amount / 1000,
          after.reserved / 1000
        );
      }
    }
    results.push({ baseUrl: key.baseUrl, success });
  }
  return results;
}

/** Asks each provider what the other devices' keys there hold now, so held
 *  counts that: their backup keeps the balance of when the key was made. All
 *  at once: one provider that does not answer holds up no other. */
export async function checkOtherDevices(
  deps: Pick<RefundDeps, "keys" | "purse" | "sdk" | "live"> & {
    otherDevices: Pick<OtherDevices, "keys" | "checked">;
  }
) {
  const balances = deps.sdk
    .client(
      sdkWallet(deps.purse, deps.live, false),
      deps.keys.storage("direct")
    )
    .getBalanceManager();
  await Promise.all(
    deps.otherDevices.keys().map(async (key) => {
      const balance = await balances.getTokenBalance(key.key, key.baseUrl);
      if (balance.isInvalidApiKey) deps.otherDevices.checked(key.key, 0);
      else if (!balance.balanceUnknown) {
        deps.otherDevices.checked(key.key, balance.amount / 1000);
      }
    })
  );
}

/** A lost device's keys live only in the relay backup. */
async function refundOthers(
  deps: RefundDeps,
  wallet: WalletAdapter,
  payingOut: PayingOut
) {
  const balances = deps.sdk
    .client(wallet, deps.keys.storage("direct"))
    .getBalanceManager();
  const mintUrl = wallet.getActiveMintUrl()!;
  const results: RefundResult[] = [];
  const refunded: string[] = [];
  // a key its device used in the last five minutes may be paying a reply
  for (const key of deps.otherDevices.keys().filter(due)) {
    // A key the provider forgot is done. Every other one goes to the
    // provider, even when it reads empty: a payout this wallet missed is
    // paid again.
    const balance = await askBalance(balances, key);
    if (!balance) {
      results.push({ baseUrl: key.baseUrl, success: false });
      continue;
    }
    const { success } = balance.isInvalidApiKey
      ? { success: true }
      : await payingOut(key.baseUrl, () =>
          balances.refundApiKey({
            mintUrl,
            baseUrl: key.baseUrl,
            apiKey: key.key,
            forceRefund: true,
          })
        );
    results.push({ baseUrl: key.baseUrl, success });
    if (success) {
      refunded.push(key.key);
      deps.otherDevices.checked(key.key, 0);
    }
  }
  return { results, refunded };
}
