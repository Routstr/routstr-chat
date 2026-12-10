import type { Filter, NostrEvent } from "nostr-tools";
import type { Observable } from "rxjs";

/** A wallet as routing sees it: spendable sats per mint, and the mint it
 *  pays from first. */
export interface WalletView {
  balances: Record<string, number>;
  activeMint: string;
}

/** Where a request is paid: the provider, and the mint its token comes from. */
export interface RouteChoice {
  baseUrl: string;
  mintUrl: string;
}

/** The SDK's own choice for a model and a wallet, from the cache. */
export type Route = (
  modelId: string,
  wallet: WalletView
) => Promise<RouteChoice>;

/** The newest event at one replaceable address (kind, author, #d) whose
 *  signature checks out, as the author's relays send it, and each newer one
 *  after: the relay layer's watchLatest. */
export type WatchLatest = (
  author: string,
  filter: Filter
) => Observable<{ event: NostrEvent | null }>;
