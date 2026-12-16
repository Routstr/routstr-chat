import type { ApiKeyEntry, CachedReceiveToken, StorageAdapter } from "@routstr/sdk/wallet";
import { tokenSats } from "@/features/wallet/tokens";

// A key is made from a token; until the provider reports its balance (a
// request stopped before any answer), the token is what it holds
const keySats = (key: ApiKeyEntry) =>
  key.balance || (key.key.startsWith("cashu") ? tokenSats(key.key) : 0);

/** What these keys hold, unrounded. */
export const keysSats = (keys: ApiKeyEntry[]): number =>
  keys.reduce((sum, key) => sum + keySats(key), 0);

// A legacy refund can have a different token from the payment it replaces.
function recoveringTokens(refunds: CachedReceiveToken[]) {
  const tokens = new Set<string>();
  for (const refund of refunds) {
    tokens.add(refund.token);
    for (const owner of refund.cleanup ?? []) tokens.add(owner.token);
  }
  return tokens;
}

/** Sats held at providers in this credit store: what its keys hold, X-Cashu
 *  tokens kept for a provider, and refunds a provider sent back that the
 *  wallet has not taken in yet. */
export const heldSats = (storage: StorageAdapter): number => {
  // The same proofs can back a key, its handoff and a recovery entry.
  // The recovery record knows if the wallet already received them.
  const refunds = storage.getCachedReceiveTokens();
  const counted = recoveringTokens(refunds);
  let sats = 0;
  for (const refund of refunds) {
    if (!refund.received)
      sats += refund.unit === "msat" ? refund.amount / 1000 : refund.amount;
  }
  for (const key of storage.getAllApiKeys()) {
    if (!counted.has(key.key)) sats += keySats(key);
    counted.add(key.key);
  }
  for (const entry of Object.values(storage.getXcashuTokens()).flat()) {
    if (entry.topUpState === "settled_cleanup_pending" || counted.has(entry.token)) continue;
    sats += tokenSats(entry.token);
    counted.add(entry.token);
  }
  return Math.round(sats);
};

/** What this account's key at each provider holds, by the provider's address
 *  as keys are stored (with its closing slash). The API-key path spends it
 *  before the wallet, at that provider and no other. */
export const keyCredit = (storage: StorageAdapter): Record<string, number> => {
  const sats: Record<string, number> = {};
  const recovering = recoveringTokens(storage.getCachedReceiveTokens());
  for (const key of storage.getAllApiKeys()) {
    if (key.refundPendingAt !== undefined || recovering.has(key.key)) continue;
    sats[key.baseUrl] = (sats[key.baseUrl] ?? 0) + keySats(key);
  }
  return sats;
};
