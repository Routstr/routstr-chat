import {
  getTokenMetadata,
  type MeltQuoteBolt11Response,
  type Proof,
} from "@cashu/cashu-ts";
import { WalletExecutor } from "@/features/book/executor";
import type { Journal } from "@/features/book/journal";
import { normalizeMintUrl } from "@/features/book/mint";
import type { MeltOutcome } from "@/features/book/settle";
import type { ActivityLog, Coin, CoinStore } from "./ports";

/** One account's money, for that account and no other, in whole sats. The one
 *  door chat and keys use: callers never touch coins. */
export interface Purse {
  /** Spendable sats per mint url. */
  balances(): Promise<Record<string, number>>;
  activeMint(): string;
  /** A fresh token worth `sats` from this account's coins at the mint. It stays
   *  this account's until `handoff` (the SDK storing it) resolves; without one
   *  it stays listed in the wallet until taken back or dismissed, so the money
   *  never lives only in the returned string. */
  send(
    mintUrl: string,
    sats: number,
    handoff?: (token: string) => Promise<void>,
    /** the provider the handoff gives it to, for Reclaim to ask */
    to?: string,
    /** a gift's own seed, whose coins its short link can rebuild (giftFromSeed); the change
     *  stays this account's as ever */
    seed?: Uint8Array
  ): Promise<string>;
  /** What a token of `sats` at the mint takes on top of `sats` in the mint's
   *  fees (its swap, and claiming the token, which the token carries), null
   *  when this account's coins there cannot make it, and the largest token
   *  they can make. Nothing is spent. */
  tokenFees(
    mintUrl: string,
    sats: number
  ): Promise<{ fee: number | null; most: number }>;
  /** A melt quote for a Lightning invoice at the mint, in a unit this
   *  account's coins there can pay it in. */
  quote(mintUrl: string, invoice: string): Promise<MeltQuoteBolt11Response>;
  /** Pays a Lightning invoice's melt quote from this account's coins at the
   *  mint. "pending" means the mint has not settled it yet: the coins stay out
   *  of the wallet and the book settles it later (and writes its activity). */
  pay(mintUrl: string, quote: MeltQuoteBolt11Response): Promise<MeltOutcome>;
  /** The sats the mint keeps, on top of the quote, for the coins paying it
   *  spends; null when the coins here cannot pay it with that fee. */
  payFee(mintUrl: string, quote: MeltQuoteBolt11Response): Promise<number | null>;
  /** A Lightning invoice for `sats` into this account's wallet at the mint.
   *  It is written down before it is returned, so the wallet claims it
   *  whenever it is paid, even if nobody waits for it any more. */
  deposit(
    mintUrl: string,
    sats: number
  ): Promise<{ request: string; quoteId: string; expiresAt?: number }>;
  /** Claims a paid deposit (a mint quote made for this account) into this
   *  account's wallet; resolves with the sats it gave, 0 when it was claimed
   *  already (here or elsewhere). Throws while the invoice is unpaid. */
  claim(mintUrl: string, quoteId: string): Promise<number>;
  /** Takes a token into this account's wallet. It is written down before its
   *  mint is asked: resolves once the wallet owns it, with the sats it gave,
   *  or `pending` (the token's sats) when the mint could not be reached; the
   *  wallet tries it again (retryPending). Throws only when nothing was kept
   *  (the mint refused it): the caller keeps its own record then. */
  take(token: string): Promise<{ sats: number; pending: boolean }>;
  /** As take: a token pasted or paid out to this account. */
  receive(token: string): Promise<{ sats: number; pending: boolean }>;
  /** Redeems a token another record still holds (an API key, an X-Cashu
   *  record): the mint first, and nothing kept when it fails, so that record
   *  stays the token's; throws RedeemError ("unreachable", "spent",
   *  "refused"). Resolves with the sats; the same token again resolves with
   *  them again and swaps nothing. Pasted tokens and payouts go through take. */
  redeem(token: string): Promise<number>;
  /** What a token says, without its mint: for a preview before receiving. */
  peek(token: string): { mint: string; sats: number };
  /** Tries again the tokens still waiting for their mint; resolves with the
   *  sats that landed. */
  retryPending(): Promise<number>;
  /** Runs when this account's coins may have changed: read balances again. */
  subscribe(listener: () => void): () => void;
}

export interface PurseDeps {
  coins: CoinStore;
  activity: ActivityLog;
  journal: Journal;
  locks?: LockManager;
}

const total = (proofs: Pick<Proof, "amount">[]) =>
  proofs.reduce((sum, p) => sum + p.amount, 0);

/** Whole sats: an msat amount is rounded down, never up, and a unit that is
 *  not bitcoin (usd, eur) is worth none. */
export const toSats = (amount: number, unit: string) =>
  unit === "sat" ? amount : unit === "msat" ? Math.floor(amount / 1000) : 0;

/** Spendable sats per mint: each unit's coins added up first, then rounded. */
export function balancesOf(coins: Coin[]): Record<string, number> {
  const byMint = new Map<string, Map<string, number>>();
  for (const coin of coins) {
    const units = byMint.get(coin.mintUrl) ?? new Map<string, number>();
    units.set(coin.unit, (units.get(coin.unit) ?? 0) + coin.amount);
    byMint.set(coin.mintUrl, units);
  }
  return Object.fromEntries(
    [...byMint].map(([mintUrl, units]) => [
      mintUrl,
      [...units].reduce((sum, [unit, amount]) => sum + toSats(amount, unit), 0),
    ])
  );
}

/** What a token says, without asking its mint: for a preview before receiving. */
export function peek(token: string): { mint: string; sats: number } {
  const { mint, amount, unit } = getTokenMetadata(token);
  return { mint: normalizeMintUrl(mint), sats: toSats(amount, unit) };
}

// tokens redeemed in this tab, by account and proofs: asked again, the same
// sats (the mint would call the proofs spent now)
const redeemed = new Map<string, Promise<number>>();

/** The purse of `owner`: every move goes through the wallet book. */
export function createPurse(
  owner: string,
  { coins, activity, journal, locks }: PurseDeps
): Purse {
  // the money moved either way: a log that cannot write never turns that into a failure
  const note = (entry: { direction: "in" | "out"; sats: number }) => {
    try {
      activity.record(owner, entry);
    } catch (error) {
      console.error("Could not write the activity:", error);
    }
  };
  const executor = new WalletExecutor({
    owner,
    journal,
    locks,
    commitFor: (mintUrl) => (add, remove) =>
      coins.change(owner, mintUrl, add, remove),
  });
  const purse: Purse = {
    balances: async () => balancesOf(await coins.coins(owner)),
    activeMint: () => coins.activeMint(owner),
    send: async (mintUrl, sats, handoff, to, seed) => {
      const token = await executor.send(
        mintUrl,
        sats,
        () => coins.coins(owner, mintUrl),
        { handoff, track: !handoff, to, seed }
      );
      note({ direction: "out", sats });
      return token;
    },
    tokenFees: (mintUrl, sats) =>
      executor.tokenFees(mintUrl, sats, () => coins.coins(owner, mintUrl)),
    quote: (mintUrl, invoice) =>
      executor.quote(mintUrl, invoice, () => coins.coins(owner, mintUrl)),
    pay: async (mintUrl, quote) => {
      const { state, spent } = await executor.pay(mintUrl, quote, () =>
        coins.coins(owner, mintUrl)
      );
      if (spent) note({ direction: "out", sats: toSats(spent, quote.unit) });
      return state;
    },
    payFee: async (mintUrl, quote) => {
      const fee = await executor.payFee(mintUrl, quote, () => coins.coins(owner, mintUrl));
      return fee === null ? null : quote.unit === "msat" ? Math.ceil(fee / 1000) : fee;
    },
    deposit: (mintUrl, sats) => executor.deposit(mintUrl, sats),
    claim: async (mintUrl, quoteId) => {
      const { proofs, unit } = await executor.claim(mintUrl, quoteId);
      const sats = toSats(total(proofs), unit);
      if (sats) note({ direction: "in", sats });
      return sats;
    },
    take: async (token) => {
      const { proofs, unit, pending } = await executor.take(token);
      if (pending) return { sats: peek(token).sats, pending };
      const sats = toSats(total(proofs), unit);
      note({ direction: "in", sats });
      // its mint answers: tokens still waiting are tried again
      void purse
        .retryPending()
        .catch((error) =>
          console.error("Could not try the waiting tokens:", error)
        );
      return { sats, pending };
    },
    receive: (token) => purse.take(token),
    redeem: (token) => {
      const secrets = getTokenMetadata(token).incompleteProofs.map(
        (p) => p.secret
      );
      const key = [owner, ...secrets.sort()].join(" ");
      let sats = redeemed.get(key);
      if (!sats) {
        sats = executor.redeem(token).then(({ proofs, unit }) => {
          const got = toSats(total(proofs), unit);
          note({ direction: "in", sats: got });
          return got;
        });
        redeemed.set(key, sats);
        // nothing was taken in: the next call asks the mint again
        sats.catch(() => redeemed.delete(key));
      }
      return sats;
    },
    peek,
    retryPending: async () => {
      let sats = 0;
      for (const got of await executor.retryReceives()) {
        const landed = toSats(total(got.proofs), got.unit);
        note({ direction: "in", sats: landed });
        sats += landed;
      }
      return sats;
    },
    subscribe: (listener) => coins.subscribe(owner, listener),
  };
  return purse;
}
