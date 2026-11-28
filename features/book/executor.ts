import {
  getEncodedTokenV4,
  getTokenMetadata,
  HttpResponseError,
  OutputData,
  type OutputDataFactory,
  MeltQuoteState,
  Mint,
  MintOperationError,
  NetworkError,
  MintQuoteState,
  type MeltQuoteBolt11Response,
  type MintQuoteBolt11Response,
  type Proof,
  type SwapPreview,
  type Wallet,
} from "@cashu/cashu-ts";
import type { Journal } from "./journal";
import {
  assertRecoverable,
  forgetWallets,
  normalizeMintUrl,
  openWallet,
} from "./mint";
import {
  amountOf,
  saveOutputs,
  type MeltRecord,
  type MintRecord,
  type QuoteRecord,
  type ReceiveRecord,
  type SwapRecord,
} from "./records";
import {
  settleMelt,
  settleMint,
  settleSwap,
  type CommitProofs,
  type MeltOutcome,
} from "./settle";

export interface ExecutorDeps {
  /** pubkey of the account whose money this executor moves */
  owner: string;
  journal: Journal;
  /** stores proofs in this account's wallet, and refuses once another account is active */
  commitFor: (mintUrl: string) => CommitProofs;
  openWallet?: (mintUrl: string, unit?: string) => Promise<Wallet>;
  /** Web Locks; without them the executor refuses to move money */
  locks?: LockManager;
}

const newId = () => crypto.randomUUID();

// a bolt11 amount's multiplier, in tenths of a msat
const STEP = { "": 1e12, m: 1e9, u: 1e6, n: 1e3, p: 1 } as const;

/** The sats a Lightning invoice asks, read from its human-readable part; null when it names none. */
function invoiceSats(bolt11: string): number | null {
  const lower = bolt11.toLowerCase();
  const amount = /^ln[a-z]+?(\d+)([munp]?)$/.exec(lower.slice(0, lower.lastIndexOf("1")));
  return amount ? (Number(amount[1]) * STEP[amount[2] as keyof typeof STEP]) / 1e4 : null;
}

/** The coins to spend, or how to read them once this account's lock is held:
 *  coins read before it may already be spent by the operation ahead. */
type Coins = Proof[] | (() => Promise<Proof[]>);

export interface SendOptions {
  track?: boolean;
  includeFees?: boolean;
  handoff?: (token: string) => Promise<void>;
  /** the provider the handoff gives the token to, kept on its record */
  to?: string;
  /** A gift's own seed: the coins the token holds are made from it (NUT-13), so a link that
   *  holds only the seed can ask the mint for them again (NUT-09). The change stays random. */
  seed?: Uint8Array;
}

/** Outputs made from a seed at counters 0, 1, 2…, as a gift's coins are (NUT-13). */
function fromSeed(seed: Uint8Array): OutputDataFactory {
  let counter = 0;
  return (amount, keys) => OutputData.createSingleDeterministicData(amount, seed, counter++, keys.id);
}

// a request that failed may still be on its way to the mint: it gets this long
// to land before the mint is asked what became of it
const LOST_ANSWER_WAIT_MS = 2000;
const afterLostAnswer = () =>
  new Promise((resolve) => setTimeout(resolve, LOST_ANSWER_WAIT_MS));

// tokens and mint requests carry only what the other side needs: never what
// the store keeps next to a coin (its NIP-60 event, its owner)
const bare = (proofs: Proof[]) =>
  proofs.map(({ id, amount, secret, C }) => ({ id, amount, secret, C }));
const read = async (coins: Coins) =>
  typeof coins === "function" ? await coins() : coins;

// how long a mint gets to show it is there before a token for it waits
const REACH_MS = 10_000;
// NUT-00: the token's proofs were spent already
const SPENT = 11001;
// The codes that say a token's proofs can never be received: spent, not valid
// (10003, and nutshell's 10001), locked by conditions this wallet cannot meet
// (nutshell's 11000), of a keyset the mint does not know, or given twice. Any
// other refusal may pass (nutshell answers every unexpected failure with code 0)
const UNUSABLE = new Set([SPENT, 10001, 10003, 11000, 11007, 12001]);

/** A stored coin's unit (the coin store writes it); none on a bare proof. */
const unitOf = (proof: Proof) => (proof as { unit?: string }).unit;

/** The coins one wallet can spend: cashu-ts picks only among its own unit's. */
const inUnit = (proofs: Proof[], unit: string) =>
  proofs.filter((p) => (unitOf(p) ?? unit) === unit);

/** What a token holds. One in a unit that is not bitcoin (usd, eur) is refused
 *  before it is written down or swapped: no screen could count or spend it. */
const readToken = (token: string) => {
  const meta = getTokenMetadata(token);
  if (meta.unit !== "sat" && meta.unit !== "msat") {
    throw new Error(`This token is in ${meta.unit}. The wallet takes only sats.`);
  }
  return meta;
};

/** Whole sats of these coins in `unit`. */
const worth = (proofs: Proof[], unit: string) => {
  const sum = inUnit(proofs, unit).reduce((s, p) => s + p.amount, 0);
  return unit === "msat" ? Math.floor(sum / 1000) : unit === "sat" ? sum : 0;
};

/** How a payment ended. `spent` is what a paid melt took for good, in the
 *  quote's unit: its coins less the change (0 unless it is paid). */
export interface Payment {
  state: MeltOutcome;
  fee: number;
  change: Proof[];
  spent: number;
}

/** Why a redeem took nothing in: its mint could not be reached (try again
 *  later), the mint says the token is spent, or it refused it otherwise. */
export class RedeemError extends Error {
  constructor(
    readonly reason: "unreachable" | "spent" | "refused",
    cause: unknown
  ) {
    super(
      `The token was not redeemed (${reason}): ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    );
    this.name = "RedeemError";
  }
}

/**
 * Claims a paid quote's coins. Its record turns into a `mint` record holding
 * the exact outputs before the mint is asked, so a lost answer is restored,
 * here or by recovery; the coins are stored before the record goes. Throws
 * when the coins could not be stored yet (they wait in the book).
 */
export async function claimPaid(
  wallet: Wallet,
  record: QuoteRecord,
  quote: Pick<MintQuoteBolt11Response, "amount">,
  commit: CommitProofs,
  journal: Journal
): Promise<Proof[]> {
  const preview = await wallet.prepareMint(
    "bolt11",
    quote.amount,
    record.quoteId,
    { keysetId: wallet.keysetId }
  );
  const base = {
    v: 1 as const,
    id: record.id,
    owner: record.owner,
    mintUrl: record.mintUrl,
    unit: wallet.unit,
    createdAt: record.createdAt,
  };
  const claim: MintRecord = {
    ...base,
    kind: "mint",
    keysetId: preview.keysetId,
    quoteId: record.quoteId,
    amount: quote.amount,
    outputs: saveOutputs(preview.outputData),
  };
  journal.put(claim);
  let proofs: Proof[];
  try {
    proofs = await wallet.completeMint(preview);
  } catch (error) {
    console.error("Mint request did not complete:", error);
    await afterLostAnswer();
    const restored = await settleMint(wallet, claim, commit, journal).catch(
      () => null
    );
    if (restored?.length) return restored;
    throw error;
  }
  try {
    journal.put({ ...base, kind: "landed", proofs });
  } catch (error) {
    // storage full: the mint record stays, and recovery restores the coins
    console.error("Could not write the coins down yet:", error);
  }
  try {
    await commit(proofs, []);
  } catch (error) {
    // the coins wait in the book, and recovery stores them once it can
    throw new Error(
      "Deposit claimed, but storing the funds failed - they will be restored automatically. " +
        (error instanceof Error ? error.message : String(error))
    );
  }
  journal.remove(record.id);
  return proofs;
}

/** One operation per account at a time, in every tab; recovery waits for it. */
export const walletLock = (owner: string) => `routstr-chat-wallet:${owner}`;

/** A token's take holds its record until it ends, in every tab. */
const receiveLock = (id: string) => `routstr-chat-receive:${id}`;

/**
 * Moves one account's money. Every mint call that spends or creates coins is
 * written to the journal first, and the coins it returns are written down
 * before anything else is awaited, so a lost answer, a closed tab or a sign
 * out in between leaves a record the recovery host settles for this account.
 * Each operation holds the account's wallet lock from start to end.
 */
export class WalletExecutor {
  constructor(private readonly deps: ExecutorDeps) {}

  /**
   * A melt quote for this Lightning invoice, in the unit of these coins that
   * can pay it: the mint's default (msat when it offers it), else another
   * unit they hold there that covers it (a sat token taken where msat is the
   * default). Asked outside the lock: pay reads the coins again under it.
   */
  async quote(
    mintUrl: string,
    invoice: string,
    coins: Coins
  ): Promise<MeltQuoteBolt11Response> {
    const url = normalizeMintUrl(mintUrl);
    const proofs = await read(coins);
    const covers = (quote: MeltQuoteBolt11Response, unit: string) =>
      amountOf(inUnit(proofs, unit)) >= quote.amount + quote.fee_reserve;
    const wallet = await this.open(url);
    const quote = await wallet.createMeltQuoteBolt11(invoice);
    if (covers(quote, wallet.unit)) return quote;
    for (const unit of new Set(proofs.map(unitOf))) {
      // another bitcoin unit only: what Send shows and checks is in sats
      if (unit === wallet.unit || (unit !== "sat" && unit !== "msat")) continue;
      const other = await (
        await this.open(url, unit)
      ).createMeltQuoteBolt11(invoice);
      if (covers(other, unit)) return other;
    }
    return quote;
  }

  /** Pays a Lightning melt quote from these coins of the wallet. */
  pay(
    mintUrl: string,
    quote: MeltQuoteBolt11Response,
    coins: Coins
  ): Promise<Payment> {
    return this.locked(mintUrl, async () =>
      this.payLocked(mintUrl, quote, await read(coins))
    );
  }

  /** What paying this melt quote takes from these coins beyond its amount
   *  and fee reserve: the mint's fees for the coins spent, in the quote's
   *  unit, by the selection pay makes. Null when the coins cannot pay it
   *  with those fees. Nothing is spent. */
  async payFee(
    mintUrl: string,
    quote: MeltQuoteBolt11Response,
    coins: Coins
  ): Promise<number | null> {
    const wallet = await this.open(mintUrl, quote.unit);
    const proofs = bare(inUnit(await read(coins), wallet.unit));
    const amount = quote.amount + (quote.fee_reserve || 0);
    try {
      const pick = await this.payPick(wallet, mintUrl, amount, proofs);
      const taken = "exact" in pick
        ? amountOf(pick.exact)
        : amountOf(pick.swap.inputs) - (pick.swap.keepOutputs ?? []).reduce((s, o) => s + o.blindedMessage.amount, 0);
      return taken - amount;
    } catch {
      return null;
    }
  }

  /** The coins that pay `amount` to a melt, mint fees included: some that
   *  already make it exactly, or else a swap that makes them. */
  private async payPick(
    wallet: Wallet,
    mintUrl: string,
    amount: number,
    proofs: Proof[]
  ): Promise<{ exact: Proof[] } | { swap: SwapPreview }> {
    if (amountOf(proofs) < amount) {
      throw new Error(`Not enough funds on mint ${mintUrl}`);
    }
    try {
      const exact = wallet.sendOffline(amount, proofs, {
        includeFees: true,
        exactMatch: true,
      }).send;
      if (amountOf(exact) === amount + wallet.getFeesForProofs(exact)) {
        return { exact };
      }
    } catch {
      // no exact selection
    }
    return { swap: await wallet.prepareSwapToSend(amount, proofs, { includeFees: true }) };
  }

  private async payLocked(
    mintUrl: string,
    quote: MeltQuoteBolt11Response,
    proofs: Proof[]
  ): Promise<Payment> {
    const { journal, owner } = this.deps;
    const wallet = await this.open(mintUrl, quote.unit);
    // only coins in the quote's unit pay it
    proofs = bare(inUnit(proofs, wallet.unit));
    const commit = this.deps.commitFor(mintUrl);
    const fee = quote.fee_reserve || 0;
    const amount = quote.amount + fee;
    const pick = await this.payPick(wallet, mintUrl, amount, proofs);
    const swapped =
      "exact" in pick
        ? undefined
        : await this.swap(wallet, mintUrl, pick.swap, proofs, commit);
    const send = swapped?.send ?? ("exact" in pick ? pick.exact : []);

    const preview = await wallet.prepareMelt("bolt11", quote, send);
    const melt: MeltRecord = {
      v: 1,
      kind: "melt",
      id: newId(),
      owner,
      mintUrl,
      unit: wallet.unit,
      createdAt: Date.now(),
      keysetId: preview.keysetId,
      quoteId: quote.quote,
      inputs: send,
      blanks: saveOutputs(preview.outputData),
    };
    journal.put(melt);
    if (swapped) {
      // the swap's coins for the melt go straight into it, never into the wallet
      await commit(swapped.keep, []);
      journal.remove(swapped.id);
    } else {
      await commit([], send);
    }
    let answer;
    // the mint refusing it is an answer too: then the request ran
    let answered = false;
    try {
      answer = await wallet.completeMelt(preview);
      answered = true;
    } catch (error) {
      console.error("Melt request did not complete:", error);
      answered = error instanceof MintOperationError;
      await afterLostAnswer();
    }
    if (answer?.quote.state === MeltQuoteState.PAID) {
      const change = answer.change;
      try {
        journal.put({
          ...this.held(melt.id, mintUrl, wallet),
          kind: "landed",
          proofs: change,
        });
      } catch (error) {
        // storage full: the melt record stays, and recovery restores the change
        console.error("Could not write the change down yet:", error);
      }
      // paid either way: change that fails to store now is stored by recovery
      await commit(change, []).then(
        () => journal.remove(melt.id),
        (error) => console.error("Could not store the change yet:", error)
      );
      const spent = amountOf(send) - amountOf(change);
      return { state: "paid", fee, change, spent };
    }
    // UNPAID, PENDING or no answer: only the mint's own states decide
    const settled = await settleMelt(
      wallet,
      melt,
      commit,
      journal,
      answered
    ).catch(() => ({ state: "pending" as const, change: [], spent: 0 }));
    return { ...settled, fee };
  }

  /**
   * Makes a token worth `sats` from these proofs of the wallet. A tracked
   * token stays listed until the person reclaims or dismisses it. `handoff`
   * is how the SDK stores a token it was given: the token stays listed until
   * that resolves, so if it never does the person can still reclaim it.
   */
  send(
    mintUrl: string,
    sats: number,
    coins: Coins,
    options: SendOptions = {}
  ): Promise<string> {
    return this.locked(mintUrl, async () =>
      this.sendLocked(mintUrl, sats, await read(coins), options)
    );
  }

  /**
   * What a token of `sats` takes from these coins on top of `sats`: the
   * mint's fee for the swap that makes it, and the fee for claiming it, which
   * the token carries so whoever claims it gets all of `sats`. `fee` is null
   * when these coins cannot make it; `most` is the largest token they can.
   * Nothing is asked of the mint once its keys are in, and nothing is spent.
   */
  async tokenFees(
    mintUrl: string,
    sats: number,
    coins: Coins
  ): Promise<{ fee: number | null; most: number }> {
    const proofs = await read(coins);
    const fee = async (wallet: Wallet, n: number) => {
      const amount = wallet.unit === "msat" ? n * 1000 : n;
      try {
        const { inputs, keepOutputs } = await wallet.prepareSwapToSend(
          amount,
          bare(inUnit(proofs, wallet.unit)),
          { keysetId: wallet.keysetId, includeFees: true }
        );
        const kept = (keepOutputs ?? []).reduce((s, o) => s + o.blindedMessage.amount, 0);
        const taken = amountOf(inputs) - kept - amount;
        return wallet.unit === "msat" ? Math.ceil(taken / 1000) : taken;
      } catch {
        return null;
      }
    };
    const wallet = await this.sendWallet(mintUrl, proofs, sats);
    // the fees only grow with the amount: the largest token is searched for
    let lo = 0;
    let hi = worth(proofs, wallet.unit);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if ((await fee(wallet, mid)) === null) hi = mid - 1;
      else lo = mid;
    }
    return { fee: sats > 0 ? await fee(wallet, sats) : 0, most: lo };
  }

  /** The wallet a token of `sats` is made with: the mint may hold coins of
   *  more than one unit (a sat token taken where msat is the default), so the
   *  default's, else a unit that covers it. */
  private async sendWallet(mintUrl: string, proofs: Proof[], sats: number) {
    const wallet = await this.open(mintUrl);
    if (worth(proofs, wallet.unit) >= sats) return wallet;
    const other = [...new Set(proofs.map(unitOf))].find(
      (unit) => unit && worth(proofs, unit) >= sats
    );
    return other ? this.open(mintUrl, other) : wallet;
  }

  private async sendLocked(
    mintUrl: string,
    sats: number,
    proofs: Proof[],
    options: SendOptions
  ): Promise<string> {
    const { journal } = this.deps;
    const wallet = await this.sendWallet(mintUrl, proofs, sats);
    proofs = bare(inUnit(proofs, wallet.unit));
    const commit = this.deps.commitFor(mintUrl);
    const amount = wallet.unit === "msat" ? sats * 1000 : sats;
    // a token is always swapped fresh, never coins the wallet already held
    const preview = await wallet.prepareSwapToSend(
      amount,
      proofs,
      {
        keysetId: wallet.keysetId,
        includeFees: options.includeFees ?? true,
      },
      options.seed
        ? { send: { type: "factory", factory: fromSeed(options.seed) } }
        : undefined
    );
    const { id, keep, send } = await this.swap(
      wallet,
      mintUrl,
      preview,
      proofs,
      commit
    );
    await commit(keep, []);
    const token = getEncodedTokenV4({
      mint: mintUrl,
      proofs: bare(send),
      unit: wallet.unit,
    });
    if (options.track || options.handoff) {
      const held = this.held(id, mintUrl, wallet);
      journal.put({
        ...held,
        kind: "token",
        token,
        amount,
        ...(options.to ? { baseUrl: options.to } : {}),
      });
    } else {
      journal.remove(id);
    }
    if (options.handoff) {
      await options.handoff(token);
      journal.remove(id);
    }
    return token;
  }

  /**
   * Receives a token into the wallet. With `requirePersisted` it throws when
   * the new proofs could not be stored yet (they are kept and stored later).
   */
  receive(
    token: string,
    options: { requirePersisted?: boolean } = {}
  ): Promise<Proof[]> {
    return this.locked(getTokenMetadata(token).mint, () =>
      this.receiveLocked(token, options)
    );
  }

  /**
   * Redeems a token another record still holds (an API key, an X-Cashu
   * record): the mint is asked first and nothing is written down for the
   * token, so on any failure the caller keeps its own record, and RedeemError
   * says why. The swap itself is written down as ever: coins the mint signed
   * are restored even after a crash.
   */
  async redeem(token: string): Promise<{ proofs: Proof[]; unit: string }> {
    if (!this.deps.locks) {
      throw new Error(
        "This browser cannot safely coordinate payments across tabs."
      );
    }
    const { mint, unit = "sat" } = getTokenMetadata(token);
    if (!(await this.reachable(normalizeMintUrl(mint)))) {
      throw new RedeemError("unreachable", "the mint did not answer");
    }
    try {
      return {
        proofs: await this.locked(mint, () => this.receiveLocked(token, {})),
        unit,
      };
    } catch (error) {
      throw new RedeemError(
        error instanceof MintOperationError
          ? error.code === SPENT
            ? "spent"
            : "refused"
          : error instanceof NetworkError || error instanceof HttpResponseError
            ? "unreachable"
            : "refused",
        error
      );
    }
  }

  /**
   * Takes a token into the wallet. It is written down first, before any
   * network step, so a token whose mint cannot be reached stays in the book
   * and is tried again (retryReceives); the same token twice is one record.
   * Resolves once the wallet owns it: the coins it gave, or pending. Throws
   * only when nothing was kept: the mint refused it (spent, invalid) or the
   * record could not be written.
   */
  async take(
    token: string
  ): Promise<{ proofs: Proof[]; unit: string; pending: boolean }> {
    const { locks } = this.deps;
    if (!locks) {
      throw new Error(
        "This browser cannot safely coordinate payments across tabs."
      );
    }
    const record = this.holdReceive(token);
    return locks.request(receiveLock(record.id), async () => {
      // a mint that does not answer never holds the account's lock
      if (!(await this.reachable(record.mintUrl))) {
        return { proofs: [], unit: record.unit ?? "sat", pending: true };
      }
      return this.locked(record.mintUrl, () => this.landReceive(record));
    });
  }

  /** Tries every token this account still holds to receive; resolves with
   *  what landed. One the mint refuses (spent, invalid) is dropped. */
  async retryReceives(): Promise<{ proofs: Proof[]; unit: string }[]> {
    const landed: { proofs: Proof[]; unit: string }[] = [];
    const { journal, owner, locks } = this.deps;
    if (!locks) return landed;
    // each mint asked once a round, however many of its tokens wait
    const answers = new Map<string, Promise<boolean>>();
    for (const record of journal.list(owner)) {
      if (record.kind !== "receive") continue;
      if (!answers.has(record.mintUrl)) {
        answers.set(record.mintUrl, this.reachable(record.mintUrl));
      }
      if (!(await answers.get(record.mintUrl))) continue;
      // one its take is still on is left to that take; taken in meanwhile
      // (by the take that wrote it, another round or tab): done
      const got = await locks
        .request(receiveLock(record.id), { ifAvailable: true }, (free) =>
          free
            ? this.locked(record.mintUrl, async () =>
                journal.list(owner).some((r) => r.id === record.id)
                  ? this.landReceive(record)
                  : null
              )
            : null
        )
        .catch((error) => {
          console.error("A waiting token was refused:", error);
          return null;
        });
      if (got?.proofs.length) landed.push(got);
    }
    return landed;
  }

  /** The mint answers at all, within REACH_MS: asked outside the lock. */
  private async reachable(mintUrl: string): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        new Mint(mintUrl).getInfo(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("no answer")), REACH_MS);
        }),
      ]);
      return true;
    } catch (error) {
      console.error(`${mintUrl} could not be reached; its token waits:`, error);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The token's record: a new one for its proofs no waiting token holds yet
   *  (those land with the token that holds them), or the one already holding
   *  them all. */
  private holdReceive(token: string): ReceiveRecord {
    const { journal, owner } = this.deps;
    const { mint, unit, incompleteProofs } = readToken(token);
    const waiting = journal
      .list(owner)
      .filter((r): r is ReceiveRecord => r.kind === "receive");
    const held = new Set(waiting.flatMap((r) => r.secrets));
    const fresh = incompleteProofs.filter((p) => !held.has(p.secret));
    if (incompleteProofs.length && !fresh.length) {
      return waiting.find((r) =>
        r.secrets.includes(incompleteProofs[0].secret)
      )!;
    }
    const secrets = fresh.map((p) => p.secret);
    const amount = fresh.reduce((sum, p) => sum + p.amount, 0);
    const record: ReceiveRecord = {
      v: 1,
      kind: "receive",
      id: newId(),
      owner,
      mintUrl: normalizeMintUrl(mint),
      unit,
      createdAt: Date.now(),
      token,
      amount,
      secrets,
    };
    journal.put(record);
    return record;
  }

  private async landReceive(
    record: ReceiveRecord
  ): Promise<{ proofs: Proof[]; unit: string; pending: boolean }> {
    const unit = record.unit ?? "sat";
    const { journal, owner } = this.deps;
    // a retry, here or in another tab, settled it while this one waited:
    // taken in, or found spent. Which is not known here, so nothing is
    // claimed; asked again, the mint's answer says
    if (!journal.list(owner).some((r) => r.id === record.id)) {
      throw new Error(
        "This token was settled elsewhere meanwhile; try again to see how"
      );
    }
    try {
      const proofs = await this.receiveLocked(record.token, {}, record.secrets);
      journal.remove(record.id);
      this.takenBack(record.secrets);
      return { proofs, unit, pending: false };
    } catch (error) {
      // only the mint saying the proofs are unusable ends it: any other
      // refusal, no network, a proxy's page or a reply that makes no sense
      // keep the token for later
      if (error instanceof MintOperationError && UNUSABLE.has(error.code)) {
        journal.remove(record.id);
        throw error;
      }
      console.error("The token could not be received yet; it waits:", error);
      forgetWallets(record.mintUrl);
      return { proofs: [], unit, pending: true };
    }
  }

  /** Takes off the list the tokens this account made whose proofs it just
   *  took back in: nobody can claim them now. One that does not read stays. */
  private takenBack(secrets: string[]): void {
    const { journal, owner } = this.deps;
    const taken = new Set(secrets);
    const back = (token: string) => {
      try {
        const { incompleteProofs } = getTokenMetadata(token);
        return incompleteProofs.length > 0 && incompleteProofs.every((p) => taken.has(p.secret));
      } catch {
        return false;
      }
    };
    for (const r of journal.list(owner)) {
      if (r.kind === "token" && back(r.token)) journal.remove(r.id);
    }
  }

  /** Swaps the token's proofs into the wallet, or only those of `secrets`
   *  (the rest belong to another waiting token's record). */
  private async receiveLocked(
    token: string,
    options: { requirePersisted?: boolean },
    secrets?: string[]
  ): Promise<Proof[]> {
    const { mint, unit } = readToken(token);
    const mintUrl = normalizeMintUrl(mint);
    // in the token's unit: a mint that also counts msat still takes sat tokens
    const wallet = await this.open(mintUrl, unit);
    const commit = this.deps.commitFor(mintUrl);
    const decoded = wallet.decodeToken(token);
    const preview = await wallet.prepareSwapToReceive(
      secrets
        ? {
            ...decoded,
            proofs: decoded.proofs.filter((p) => secrets.includes(p.secret)),
          }
        : decoded
    );
    const { id, keep } = await this.swap(wallet, mintUrl, preview, [], commit);
    try {
      await commit(keep, []);
      this.deps.journal.remove(id);
    } catch (error) {
      if (options.requirePersisted) {
        throw new Error(
          "Token redeemed, but storing the funds failed - they will be restored automatically. " +
            (error instanceof Error ? error.message : String(error))
        );
      }
      console.error("Could not store the received proofs yet:", error);
    }
    return keep;
  }

  /**
   * Claims the coins of a paid deposit (NUT-04 mint quote `quoteId`), in the
   * quote's unit. The outputs are written down before the mint is asked, so a
   * lost answer is restored, here or by recovery. Resolves with no coins when
   * the quote was already issued with nothing of ours left to restore (claimed
   * earlier, or by another tab or device); throws while it is unpaid.
   */
  async claim(
    mintUrl: string,
    quoteId: string
  ): Promise<{ proofs: Proof[]; unit: string }> {
    const url = normalizeMintUrl(mintUrl);
    // an unpaid invoice is asked about every few seconds: never under the
    // account's lock, so a slow mint never holds up a payment
    const quote = await new Mint(url).checkMintQuoteBolt11(quoteId);
    if (
      quote.state === MintQuoteState.UNPAID &&
      !this.leftClaim(url, quoteId)
    ) {
      throw new Error("Invoice has not been paid yet");
    }
    return this.locked(url, () => this.claimLocked(url, quoteId));
  }

  private leftClaim(mintUrl: string, quoteId: string) {
    return this.deps.journal
      .list(this.deps.owner)
      .find(
        (r): r is MintRecord =>
          r.kind === "mint" && r.mintUrl === mintUrl && r.quoteId === quoteId
      );
  }

  private async claimLocked(
    mintUrl: string,
    quoteId: string
  ): Promise<{ proofs: Proof[]; unit: string }> {
    const { journal, owner } = this.deps;
    let wallet = await this.open(mintUrl);
    const quote = await wallet.checkMintQuoteBolt11(quoteId);
    if (quote.unit && quote.unit !== wallet.unit) {
      wallet = await this.open(mintUrl, quote.unit);
    }
    const commit = this.deps.commitFor(mintUrl);
    const left = this.leftClaim(mintUrl, quoteId);
    if (left) {
      const proofs = await settleMint(wallet, left, commit, journal);
      if (!proofs) throw new Error("The mint has not settled this deposit yet");
      return { proofs, unit: wallet.unit };
    }
    if (quote.state === MintQuoteState.UNPAID) {
      throw new Error("Invoice has not been paid yet");
    }
    const made = journal
      .list(owner)
      .find(
        (r): r is QuoteRecord =>
          r.kind === "quote" && r.mintUrl === mintUrl && r.quoteId === quoteId
      );
    if (quote.state === MintQuoteState.ISSUED) {
      if (made) journal.remove(made.id);
      return { proofs: [], unit: wallet.unit };
    }
    // a quote made before quotes were written down gets its record now
    const record = made ?? {
      ...this.held(newId(), mintUrl, wallet),
      kind: "quote" as const,
      quoteId,
      amount: quote.amount,
    };
    const proofs = await claimPaid(wallet, record, quote, commit, journal);
    return { proofs, unit: wallet.unit };
  }

  /**
   * A new deposit: a mint quote for `sats`, asked in the mint's unit (msat
   * when it offers it), written down before its invoice is returned, so it is
   * claimed whenever it is paid, even if nobody waits for it any more.
   */
  async deposit(
    mintUrl: string,
    sats: number
  ): Promise<{ request: string; quoteId: string; expiresAt?: number }> {
    const url = normalizeMintUrl(mintUrl);
    const wallet = await this.open(url);
    // the wallet opens in msat when the mint offers it, else sat
    const amount = wallet.unit === "msat" ? sats * 1000 : sats;
    const quote = await wallet.createMintQuote(amount).catch((error) => {
      forgetWallets(url);
      throw error;
    });
    // a connected wallet pays what the invoice says, not what was asked
    const asks = invoiceSats(quote.request);
    if (asks === null || asks > sats) {
      throw new Error(
        `The mint asked ${asks === null ? "an open amount" : `${asks.toLocaleString()} sats`} for ${sats.toLocaleString()} sats, so nothing was paid.`
      );
    }
    const expiresAt = quote.expiry ? quote.expiry * 1000 : undefined;
    this.deps.journal.put({
      ...this.held(newId(), url, wallet),
      kind: "quote",
      quoteId: quote.quote,
      amount,
      expiresAt,
    });
    return { request: quote.request, quoteId: quote.quote, expiresAt };
  }

  /**
   * One swap, written down before the mint call. `ours` are the wallet's
   * proofs the preview chose from (none when receiving): the inputs among
   * them leave the wallet first, and the ones the swap left untouched are not
   * returned again. The new proofs come back already held in the journal under
   * the returned id, until the caller stores them; a received token whose
   * answer was lost comes back already stored, from the mint's restore.
   */
  private async swap(
    wallet: Wallet,
    mintUrl: string,
    preview: SwapPreview,
    ours: Proof[],
    commit: CommitProofs
  ): Promise<{ id: string; keep: Proof[]; send: Proof[] }> {
    const { journal, owner } = this.deps;
    const record: SwapRecord = {
      v: 1,
      kind: "swap",
      id: newId(),
      owner,
      mintUrl,
      unit: wallet.unit,
      createdAt: Date.now(),
      keysetId: preview.keysetId,
      inputs: preview.inputs,
      outputs: saveOutputs([
        ...(preview.sendOutputs ?? []),
        ...(preview.keepOutputs ?? []),
      ]),
      ...(ours.length ? {} : { incoming: true as const }),
    };
    journal.put(record);
    if (ours.length) await commit([], preview.inputs);
    let answer;
    try {
      answer = await wallet.completeSwap(preview);
    } catch (error) {
      // no answer is not "no swap": settle from what the mint holds
      await afterLostAnswer();
      const restored = await settleSwap(
        wallet,
        record,
        commit,
        journal,
        error instanceof MintOperationError
      ).catch(() => null);
      // a token received: the coins the mint signed for it are ours, so it went through
      if (!ours.length && restored?.length) {
        return { id: record.id, keep: restored, send: [] };
      }
      throw error;
    }
    const fresh = (proofs: Proof[]) =>
      proofs.filter((p) => !ours.some((q) => q.secret === p.secret));
    const keep = fresh(answer.keep);
    const send = fresh(answer.send);
    journal.put({
      ...this.held(record.id, mintUrl, wallet),
      kind: "landed",
      proofs: [...keep, ...send],
    });
    return { id: record.id, keep, send };
  }

  private held(id: string, mintUrl: string, wallet: Wallet) {
    const { owner } = this.deps;
    const unit = wallet.unit;
    return { v: 1 as const, id, owner, mintUrl, unit, createdAt: Date.now() };
  }

  /** Runs under the account's lock; a failure at `mintUrl` may be its
   *  keysets changing, so its wallet is opened anew next time. */
  private async locked<T>(
    mintUrl: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const locks = this.deps.locks;
    if (!locks) {
      throw new Error(
        "This browser cannot safely coordinate payments across tabs."
      );
    }
    return locks
      .request(walletLock(this.deps.owner), operation)
      .catch((error) => {
        forgetWallets(mintUrl);
        throw error;
      });
  }

  /** A mint that cannot say what became of a lost answer is not used: no guessing. */
  private async open(mintUrl: string, unit?: string) {
    const wallet = await (this.deps.openWallet ?? openWallet)(mintUrl, unit);
    assertRecoverable(wallet, mintUrl);
    return wallet;
  }
}
