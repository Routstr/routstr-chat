import {
  canonicalIdForModel,
  canonicalizeModelId,
  estimateCost,
  hasUsableTokenRates,
  resolveBasket,
  type MintDiscovery,
  type ModelManager,
  type ProviderManager,
} from "@routstr/sdk";
import type { DiscoveryAdapter } from "@routstr/sdk/discovery";
import type { Model } from "@/types/models";
import { Listings } from "./listings";
import { ModelLists, type ModelList } from "./lists";
import type { Route, RouteChoice, WalletView, WatchLatest } from "./ports";

/** A provider that serves a model, with the model as it lists it, and what the
 *  SDK's price basket costs there. */
export interface ProviderRoute {
  baseUrl: string;
  model: Model;
  cost: number;
}

type Room = { context?: number; maxOut?: number; draws: boolean };

/** One section of the picker ("Everyday", "Pictures"), its models best first. */
export interface Job {
  name: string;
  ids: string[];
}

export interface CatalogDeps {
  discoveryAdapter: DiscoveryAdapter;
  /** Already trusted by the deployment, independent of device choices. */
  extraProviders: string[];
  /** The SDK's disabled list before this device's choices. */
  reviewedOff(): string[];
  modelManager: ModelManager;
  providerManager: ProviderManager;
  mintDiscovery: Pick<MintDiscovery, "discoverMints">;
  /** The discovery cache is loaded from disk. */
  ready: Promise<unknown>;
  /** The model lists Ashen signs, by d tag, each with the copy built into
   *  the app: with Routstr's picks, all the open network offers. */
  lists: readonly ModelList[];
  /** Signed list events as relays send them. */
  watchLatest: WatchLatest;
  /** A remote routstrd node that pays, if any: then it is the only provider. */
  node(): string | undefined;
  torMode(): boolean;
  /** Calls `listener` when routing changes between passes: a provider
   *  cooling down after failures, or one turned on or off. */
  changes(listener: () => void): () => void;
  /** Provider choices on this device. */
  settings: Pick<Storage, "getItem" | "setItem">;
  route: Route;
}

/** Device choices, shared between tabs. */
export const PROVIDERS_OFF = "providers_off";
export const PROVIDERS_ON = "providers_on";

export interface CatalogSnapshot {
  models: Model[];
  /** No full list yet: none was saved from the last visit and the first pass has not ended
   *  (the providers that answered show meanwhile). A model or a tab missing now may still come. */
  loading: boolean;
  /** Providers that are off: by you, or by Routstr's reviews. Never ranked,
   *  never paid. */
  off: string[];
  /** Providers off by your choice alone, safe to restore together. */
  turnedOff: string[];
}

const REFRESH_EVERY_MS = 30 * 60 * 1000;

/**
 * Which providers exist and which models they serve, for the whole tab. Each
 * pass rewrites the SDK's cache wholesale, so passes run one at a time and a
 * pass that a newer one replaced while it waited never runs.
 */
// the SDK keys its caches by base URL, written with or without the closing slash
const bareOf = (baseUrl: string) => baseUrl.replace(/\/+$/, "");
function byBase<T>(all: Record<string, T>, baseUrl: string): T | undefined {
  const bare = bareOf(baseUrl);
  return all[baseUrl] ?? all[bare] ?? all[`${bare}/`];
}

export class CatalogService {
  private snapshot: CatalogSnapshot = {
    models: [],
    loading: true,
    off: [],
    turnedOff: [],
  };
  private listeners = new Set<() => void>();
  private chain: Promise<void> = Promise.resolve();
  private latest = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private unwatch: (() => void) | undefined;
  private listings: Listings | undefined;
  // a change in routing while a pass finds the providers' mints, which come one provider at a time
  private findingMints = false;
  private missed = false;
  private lists: ModelLists;
  private unwatchLists: (() => void) | undefined;
  // every model the providers serve, before the lists pick what is offered
  private served: Model[] = [];

  constructor(private deps: CatalogDeps) {
    this.lists = new ModelLists(deps.lists, deps.settings);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): CatalogSnapshot => this.snapshot;

  /** Shows what the last visit cached, then refreshes, then keeps it fresh. */
  start(): void {
    void this.deps.ready.then(() => {
      this.applyProviders();
      this.seed();
    });
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_EVERY_MS);
    // the same models, ranked again: once a pass has all its providers' mints, not once per provider
    this.unwatch = this.deps.changes(this.changed);
    // a newer list offers other models
    this.unwatchLists = this.lists.watch(this.deps.watchLatest, this.changed);
  }

  private changed = (): void => {
    if (this.findingMints) this.missed = true;
    else this.rankAgain();
  };

  private rankAgain(): void {
    this.set({ ...this.snapshot, models: [...this.served] });
  }

  dispose(): void {
    clearInterval(this.timer);
    this.unwatch?.();
    this.unwatchLists?.();
  }

  /** A normal switch can undo a device choice but cannot override a review. */
  setProviderOn(baseUrl: string, on: boolean): void {
    const url = `${bareOf(baseUrl)}/`;
    const { off, enabled } = this.providerChoices();
    this.saveProviders(
      on ? off.filter((u) => u !== url) : [...new Set([...off, url])],
      on ? enabled : enabled.filter((u) => u !== url),
      on ? [url] : []
    );
  }

  // The SDK's manual override also skips negative reviews. Only allow an
  // individual opt-in when no node advertising this address is flagged.
  private async flagged(urls: string[]) {
    const { matchedUrls } = await this.deps.modelManager.matchProviderUrlsByLabels(
      ["avoid", "suspicious", "blacklisted", "removed"],
      urls
    );
    return matchedUrls;
  }

  async allowProvider(url: string): Promise<boolean> {
    if ((await this.flagged([url])).length) return false;
    const { off, enabled } = this.providerChoices();
    this.saveProviders(
      off.filter((u) => u !== url),
      [...new Set([...enabled, url])],
      [url]
    );
    return true;
  }

  /** Restore only providers you turned off. Reviews still apply. */
  allProvidersOn(): void {
    const { off, enabled } = this.providerChoices();
    this.saveProviders([], enabled, off);
  }

  reloadProviders(): void {
    this.applyProviders();
    void this.refresh();
  }

  private savedProviders(key: string, fallback: string[] = []): string[] {
    try {
      const list: unknown = JSON.parse(this.deps.settings.getItem(key) ?? "null");
      if (Array.isArray(list)) return list.filter((u) => typeof u === "string");
    } catch {
      // Fall back to the SDK's saved choices.
    }
    return fallback;
  }

  private providerChoices() {
    const off = this.savedProviders(PROVIDERS_OFF);
    const trusted = this.deps.discoveryAdapter.getManuallyEnabledProviders();
    // Older tabs only write the off list. Off must also revoke an earlier
    // approval before "Restore approved" clears that list.
    const enabled = this.savedProviders(PROVIDERS_ON, [...trusted]).filter((url) => !off.includes(url));
    return { off, enabled };
  }

  private saveProviders(off: string[], on: string[], backOn: string[]): void {
    this.storeChoices(off, on);
    for (const url of backOn) {
      this.deps.discoveryAdapter.setProviderLastUpdate(url, 0);
    }
    void this.refresh();
  }

  private storeChoices(off: string[], on: string[]): void {
    try {
      this.deps.settings.setItem(PROVIDERS_ON, JSON.stringify(on));
      this.deps.settings.setItem(PROVIDERS_OFF, JSON.stringify(off));
    } catch (error) {
      console.warn("Could not keep your provider choices", error);
    }
    this.applyProviders({ off, enabled: on });
  }

  private applyProviders({ off, enabled } = this.providerChoices()): void {
    const adapter = this.deps.discoveryAdapter;
    const previous = adapter.getManuallyEnabledProviders();
    const revoked = previous.filter((url) => !enabled.includes(url));
    // The SDK skips manually enabled providers during review. Keep a revoked
    // one off even if "Restore" is pressed before the next review arrives.
    if (revoked.length) {
      adapter.setDisabledProviders?.([...new Set([...this.deps.reviewedOff(), ...revoked])]);
    }
    adapter.setManuallyDisabledProviders?.(off);
    if (revoked.length || enabled.length !== previous.length) {
      adapter.setManuallyEnabledProviders?.(enabled);
    }
  }

  /** Runs after every pass already queued; resolves when this one is done. */
  refresh(): Promise<void> {
    const pass = ++this.latest;
    this.chain = this.chain.then(() =>
      pass === this.latest ? this.load() : undefined
    );
    return this.chain;
  }

  /** The models Routstr recommends, best first, by the ids the list has them
   *  under: a provider may list a pick by another of its ids
   *  ("z-ai-glm-5-3-flash" for "glm-5.3-flash"). */
  picks(): string[] {
    return this.listedAs(this.snapshot.models)(this.deps.discoveryAdapter.getRoutstr21Models());
  }

  /** The lists' jobs, each by the ids the providers list its models under. */
  jobs(): Job[] {
    const listed = this.listedAs(this.snapshot.models);
    // a model under its first job only
    const seen = new Set<string>();
    return this.lists
      .jobs()
      .map((job) => ({ name: job.name, ids: listed(job.ids).filter((id) => !seen.has(id) && seen.add(id)) }))
      .filter((job) => job.ids.length);
  }

  /** Reads ids against these models: each by the id they list it under, once,
   *  and none they do not list. */
  private listedAs(models: Model[]): (wanted: readonly string[]) => string[] {
    const mappings = this.deps.providerManager.getModelIdMappings();
    const ids = new Set(models.map((m) => m.id));
    const byCanon = new Map(
      models.map((m) => [canonicalIdForModel(m as unknown as Parameters<typeof canonicalIdForModel>[0], mappings), m.id])
    );
    return (wanted) => [
      ...new Set(
        wanted.map((id) => (ids.has(id) ? id : byCanon.get(canonicalizeModelId(id, mappings)))).filter((id): id is string => !!id)
      ),
    ];
  }

  /** The providers the last discovery found. */
  providers(): string[] {
    return this.deps.discoveryAdapter.getBaseUrlsList();
  }

  /** Every provider the last discovery found is off: by you, or by a review. */
  allOff(): boolean {
    const off = new Set(this.snapshot.off.map(bareOf));
    const found = this.providers();
    return found.length > 0 && found.every((url) => off.has(bareOf(url)));
  }

  /** The mints a provider takes, as the last discovery found them. */
  mintsOf(baseUrl: string): string[] {
    return byBase(this.deps.discoveryAdapter.getCachedMints(), baseUrl) ?? [];
  }

  /** What one message to this model may cost, as the SDK sizes its payment
   *  for a request with these messages (pricedRequest): their words and
   *  files, the model's longest reply and the node's own gate, never over its
   *  max_cost. Null messages (a file of unknown size): the most the SDK asks
   *  of any request. 0 when the model has no price. */
  need(
    model: Model,
    messages: unknown[] | null,
    maxTokens?: number,
    picture?: { n: number; resolution?: string; quality?: string },
    references: unknown[] = []
  ): number {
    // the body fetchAIResponse sends, with the search tool it adds for OpenAI's
    // models, or a picture request's count, size, quality and your pictures,
    // which carries no messages
    const body = picture
      ? { model: model.id, ...picture, ...(references.length > 0 && { input_references: references }) }
      : {
          model: model.id,
          messages,
          stream: true,
          ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
          ...(model.name?.startsWith("OpenAI:") ? { tools: [{ type: "web_search" }] } : {}),
        };
    return this.deps.providerManager.getRequiredSatsForModel(
      model as unknown as Parameters<ProviderManager["getRequiredSatsForModel"]>[0],
      picture ? [] : (messages ?? []),
      messages && !picture ? maxTokens : undefined,
      messages || picture ? body : {}
    );
  }

  /** The highest picture-token price any node lists for each model: older
   *  nodes list none, yet charge a picture all the same. */
  pictureRates(): Record<string, number> {
    const rates: Record<string, number> = {};
    for (const models of Object.values(this.deps.discoveryAdapter.getCachedModels())) {
      for (const model of models as unknown as Model[]) {
        const rate = model.sats_pricing?.image_output;
        if (rate && rate > (rates[model.id] ?? 0)) rates[model.id] = rate;
      }
    }
    return rates;
  }

  /** The smallest context, and the smallest longest reply, any node names for
   *  each model under any of its ids (a send may go to any of them), and
   *  whether any lists it as making pictures. */
  rooms(): Record<string, Room> {
    const rooms: Record<string, Room> = {};
    const byModel: Record<string, Room> = {};
    const off = new Set(this.deps.discoveryAdapter.getDisabledProviders());
    this.listed().each((base, listed, id) => {
      if (off.has(base)) return;
      const model = listed as unknown as Model;
      const room = (rooms[model.id] = byModel[id] ??= { draws: false });
      if (model.architecture?.output_modalities?.includes("image")) room.draws = true;
      const context = model.top_provider?.context_length || model.context_length;
      const maxOut = model.top_provider?.max_completion_tokens;
      if (context) room.context = Math.min(room.context ?? context, context);
      if (maxOut) room.maxOut = Math.min(room.maxOut ?? maxOut, maxOut);
    });
    return rooms;
  }

  /** The discovery cache, indexed; read again only when the SDK writes a new one. */
  private listed(): Listings {
    const cache = this.deps.discoveryAdapter.getCachedModels();
    const mappings = this.deps.providerManager.getModelIdMappings();
    if (this.listings?.cache !== cache || this.listings.mappings !== mappings) {
      this.listings = new Listings(cache, mappings);
    }
    return this.listings;
  }

  /** Providers that serve this model, cheapest first: the SDK's own ranking
   *  (getProviderPriceRankingForModel: on, not cooling down, on this network,
   *  with token prices, by what its price basket costs, then by URL), read from
   *  the index instead of a scan of every provider's list. */
  routes(modelId: string): ProviderRoute[] {
    const { discoveryAdapter, providerManager } = this.deps;
    const onion = this.deps.torMode();
    const off = new Set(discoveryAdapter.getDisabledProviders());
    const basket = resolveBasket();
    return this.listed()
      .find(modelId)
      .filter(
        ({ base, model }) =>
          !off.has(base) &&
          base.includes(".onion") === onion &&
          hasUsableTokenRates(model.sats_pricing) &&
          !providerManager.isOnCooldown(base, modelId)
      )
      .map(({ base, model }) => ({
        baseUrl: base,
        model: model as unknown as Model,
        cost: estimateCost(model.sats_pricing, basket).total,
      }))
      .sort((a, b) => a.cost - b.cost || a.baseUrl.localeCompare(b.baseUrl));
  }

  /** Where a send of this model is paid, by the SDK's own rule: the cheapest
   *  provider that takes a mint holding sats, else the cheapest. Undefined
   *  while the list is not in, or when no provider serves it. */
  async goesTo(
    modelId: string,
    wallet: WalletView
  ): Promise<RouteChoice | undefined> {
    if (!this.warm()) return undefined;
    try {
      return await this.deps.route(modelId, wallet);
    } catch {
      return undefined;
    }
  }

  /** The providers discovery found, whatever their routing state. */
  knownProviders(): string[] {
    return this.deps.discoveryAdapter.getBaseUrlsList();
  }

  /** What a provider itself lists, whatever its routing state. */
  listing(baseUrl: string): Model[] {
    return (byBase(this.deps.discoveryAdapter.getCachedModels(), baseUrl) ?? []) as unknown as Model[];
  }

  /** A pin to a provider that dropped out is priced at its own listing. */
  listedAt(baseUrl: string, modelId: string): Model | undefined {
    return this.listing(baseUrl).find((model) => model.id === modelId);
  }

  /** The managers once their cache holds models: the SDK then routes from
   *  the cache instead of discovering on its own first. */
  warm() {
    const { modelManager, providerManager, discoveryAdapter } = this.deps;
    const cached = discoveryAdapter.getCachedModels();
    // Only a cache made for this mode: after node mode the cache holds only
    // the node's models until a public pass has refetched, and the list a node
    // request leaves is stamped 0. Routing a public send there would pay the node.
    const forThisMode =
      (this.deps.node() || discoveryAdapter.getBaseUrlsLastUpdate()) &&
      modelManager.getBaseUrls().some((base) => cached[base]?.length);
    return forThisMode ? { modelManager, providerManager } : undefined;
  }

  /** In node mode routing reads only the cache: the node's models must be in
   *  it, and the node must be a provider there, or the SDK discovers on its
   *  own and turns the unreviewed node off. */
  async ensureNode(url: string): Promise<void> {
    const { modelManager, discoveryAdapter } = this.deps;
    // The node is the only provider; stamped stale, so leaving node mode
    // discovers the public ones again
    if (!discoveryAdapter.getBaseUrlsList().includes(url)) {
      discoveryAdapter.setBaseUrlsList([url]);
      discoveryAdapter.setBaseUrlsLastUpdate(0);
    }
    if (discoveryAdapter.getCachedModels()[url]?.length) return;
    await modelManager.fetchModels([url], true);
    if (!discoveryAdapter.getCachedModels()[url]?.length) {
      throw new Error("Could not load the node's models.");
    }
  }

  // runs before the first pass can show anything: start() orders it so
  private seed(): void {
    const byId = new Map<string, Model | null>();
    this.listed().each((_, listed) => {
      const model = listed as unknown as Model;
      // a model nobody can serve right now would show as loaded but never route
      if (!byId.has(model.id)) byId.set(model.id, this.routes(model.id).length ? model : null);
    });
    const models = [...byId.values()].filter((m): m is Model => !!m);
    if (models.length) this.set({ models, loading: false });
  }

  private async load(): Promise<void> {
    const { modelManager, discoveryAdapter, mintDiscovery } = this.deps;
    await this.deps.ready;
    const node = this.deps.node();
    try {
      // The SDK otherwise contacts even disabled providers for their lists.
      // Keep the directory intact for Settings and query only those in use.
      const found = node ? [node] : await modelManager.bootstrapProviders(this.deps.torMode());
      // A later review can revoke a previous opt-in. Check all choices in
      // one pass and leave the normal startup path alone.
      const choices = discoveryAdapter.getManuallyEnabledProviders().filter(
        (url) => !this.deps.extraProviders.includes(url)
      );
      if (!node && choices.length) {
        const flagged = await this.flagged(choices);
        if (flagged.length) {
          const current = this.providerChoices();
          this.storeChoices(current.off, current.enabled.filter((u) => !flagged.includes(u)));
        }
      }
      const active = () => {
        if (node) return found;
        const off = new Set(discoveryAdapter.getDisabledProviders());
        return found.filter((url) => !off.has(url));
      };
      const bases = active();
      if (!bases.length) return this.set({ models: [], loading: false });
      // a switch in or out of node mode left these lists pruned but fresh
      const cached = discoveryAdapter.getCachedModels();
      const stale = !bases.some((base) => cached[base]?.length);
      // A list already shown (the last visit's) stays until the pass is done: shown as each
      // provider answers, it would shrink to the first one's models and grow back
      const first = !this.snapshot.models.length;
      const show = (models: unknown[]) => {
        if (first && models.length)
          this.set({ models: models as Model[], loading: true });
      };
      let models = await modelManager.fetchModels(bases, stale, show);
      // Models were lost while their timestamps survived, so every pass would
      // serve the empty cache as fresh: fetch once for real
      if (!models.length)
        models = await modelManager.fetchModels(bases, true, show);
      this.set({ models: models as unknown as Model[], loading: false });
      this.findingMints = true;
      try {
        // A user can turn a provider off while the model list is loading.
        const remaining = active();
        if (remaining.length) await mintDiscovery.discoverMints(remaining);
      } finally {
        this.findingMints = false;
        if (this.missed) this.rankAgain();
        this.missed = false;
      }
    } catch (error) {
      console.error("Could not load the model list", error);
      this.set({ models: this.served, loading: false });
    }
  }

  private set(snapshot: Omit<CatalogSnapshot, "off" | "turnedOff">): void {
    // the open network offers the lists and Routstr's picks; a node of your own, everything it serves
    this.served = snapshot.models;
    const wanted = [...this.lists.ids(), ...this.deps.discoveryAdapter.getRoutstr21Models()];
    const offered = new Set(this.deps.node() ? [] : this.listedAs(snapshot.models)(wanted));
    this.snapshot = {
      ...snapshot,
      models: offered.size ? snapshot.models.filter((m) => offered.has(m.id)) : snapshot.models,
      off: this.deps.discoveryAdapter.getDisabledProviders(),
      turnedOff: this.deps.discoveryAdapter.getManuallyDisabledProviders().filter(
        (url) => !this.deps.reviewedOff().includes(url)
      ),
    };
    this.listeners.forEach((listener) => listener());
  }
}
