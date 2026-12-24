import { afterEach, describe, expect, it, vi } from "vitest";
import { Subject } from "rxjs";
import type { NostrEvent } from "nostr-tools";
import { CatalogService, PROVIDERS_OFF, type CatalogDeps } from "../service";
import { KIND_MODEL_LIST, LISTS_AUTHOR, type ModelList } from "../lists";
import { MODEL_ID_MAPPINGS, noopLogger, ProviderManager } from "@routstr/sdk";
import { createDiscoveryAdapterFromStore, createMemoryDriver, createSdkStore } from "@routstr/sdk/storage";

const PUBLIC = "https://public.example/";
const NODE = "https://node.example/";
const model = (id: string) => ({ id }) as never;
// a model a provider lists with token prices, which routing can send to
const priced = (id: string) => ({ id, sats_pricing: { prompt: 1, completion: 2 } }) as never;

/** The SDK's discovery as the catalog uses it: a cache of models per provider. */
function setup(cache: Record<string, unknown[]> = {}) {
  let node: string | undefined;
  const discovery = {
    bases: [] as string[],
    stamped: null as number | null,
  };
  const modelManager = {
    matchProviderUrlsByLabels: vi.fn(async (_labels: string[], _urls: string[]) => ({
      matchedUrls: [] as string[],
    })),
    // like the SDK: a fresh public list, stamped now
    bootstrapProviders: vi.fn(async () => {
      discovery.bases = [PUBLIC];
      discovery.stamped = Date.now();
      return [PUBLIC];
    }),
    // like the SDK: a pass keeps only the providers it was given
    fetchModels: vi.fn(
      async (
        bases: string[],
        _force: boolean,
        progress?: (m: unknown[]) => void
      ) => {
        for (const key of Object.keys(cache))
          if (!bases.includes(key)) delete cache[key];
        for (const base of bases) cache[base] ??= [model(`${base}m`)];
        const models = bases.flatMap((base) => cache[base]);
        progress?.(models);
        return models;
      }
    ),
    getBaseUrls: () => discovery.bases,
  };
  // the store's provider lists: Routstr's reviews, and your own turns on and off
  const lists = {
    reviewed: [] as string[],
    off: [] as string[],
    on: [] as string[],
  };
  const stamps: Record<string, number> = {};
  const picks: string[] = [];
  // a chat list and a picture list, as built into the app, and the relays that send newer ones
  const modelLists: ModelList[] = [
    {
      d: "chat",
      builtIn: { at: 50, content: { models: ["glm-5.3", "gpt", "gone"], groups: [{ name: "Everyday", models: ["glm-5.3", "gpt", "gone"] }, { name: "Empty", models: ["gone"] }] } },
      section: (group) => group,
    },
    { d: "pictures", builtIn: { at: 50, content: { models: ["pic", "gpt"], groups: [{ name: "Best", models: ["pic", "gpt"] }] } }, section: () => "Pictures" },
  ];
  const relays = new Subject<{ event: NostrEvent | null }>();
  const changed = new Set<() => void>();
  const saved = new Map<string, string>();
  const deps = {
    extraProviders: [],
    reviewedOff: () => lists.reviewed,
    discoveryAdapter: {
      setDisabledProviders: (urls: string[]) => (lists.reviewed = urls),
      getDisabledProviders: () =>
        [...new Set([...lists.reviewed, ...lists.off])].filter(
          (url) => !lists.on.includes(url)
        ),
      getManuallyDisabledProviders: () => lists.off,
      setManuallyDisabledProviders: (urls: string[]) => (lists.off = urls),
      getManuallyEnabledProviders: () => lists.on,
      setManuallyEnabledProviders: (urls: string[]) => (lists.on = urls),
      setProviderLastUpdate: (url: string, at: number) => (stamps[url] = at),
      getCachedModels: () => cache,
      getCachedMints: () => ({ [PUBLIC]: ["https://mint.example"] }),
      getBaseUrlsList: () => discovery.bases,
      setBaseUrlsList: (urls: string[]) => (discovery.bases = urls),
      setBaseUrlsLastUpdate: (at: number) => (discovery.stamped = at),
      getBaseUrlsLastUpdate: () => discovery.stamped,
      getRoutstr21Models: () => picks,
    },
    modelManager,
    providerManager: {
      isOnCooldown: vi.fn(() => false),
      getModelIdMappings: () => MODEL_ID_MAPPINGS,
    },
    mintDiscovery: { discoverMints: vi.fn(async () => ({})) },
    ready: Promise.resolve(),
    lists: modelLists,
    watchLatest: () => relays,
    node: () => node,
    torMode: () => false,
    changes: (listener: () => void) => {
      changed.add(listener);
      return () => changed.delete(listener);
    },
    route: vi.fn(async () => ({ baseUrl: PUBLIC, mintUrl: "https://mint" })),
    settings: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    },
  } as unknown as CatalogDeps;
  return {
    catalog: new CatalogService(deps),
    modelManager,
    deps,
    cache,
    discovery,
    setNode: (url?: string) => (node = url),
    lists,
    stamps,
    picks,
    relays,
    saved,
    change: () => changed.forEach((listener) => listener()),
  };
}

afterEach(() => vi.useRealTimers());

describe("CatalogService", () => {
  it("shows the models providers serve, then finds their mints", async () => {
    const { catalog, deps } = setup();

    await catalog.refresh();

    expect(catalog.getSnapshot()).toEqual({
      models: [model(`${PUBLIC}m`)],
      loading: false,
      off: [],
      turnedOff: [],
    });
    expect(deps.mintDiscovery.discoverMints).toHaveBeenCalledWith([PUBLIC]);
  });

  it("tells which mints a provider takes, with or without its closing slash", () => {
    const { catalog } = setup();
    expect(catalog.mintsOf(PUBLIC)).toEqual(["https://mint.example"]);
    expect(catalog.mintsOf(PUBLIC.slice(0, -1))).toEqual([
      "https://mint.example",
    ]);
    expect(catalog.mintsOf("https://other.example/")).toEqual([]);
  });

  it("runs one pass at a time and skips a pass a newer one replaced", async () => {
    const { catalog, modelManager } = setup();
    let release!: () => void;
    modelManager.bootstrapProviders.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve([PUBLIC])))
    );

    const first = catalog.refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
    void catalog.refresh();
    const third = catalog.refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(modelManager.bootstrapProviders).toHaveBeenCalledTimes(1);

    release();
    await Promise.all([first, third]);
    expect(modelManager.bootstrapProviders).toHaveBeenCalledTimes(2);
  });

  it("makes the node the only provider while it pays", async () => {
    const { catalog, modelManager, setNode } = setup();
    setNode(NODE);

    await catalog.refresh();

    expect(modelManager.bootstrapProviders).not.toHaveBeenCalled();
    expect(modelManager.fetchModels).toHaveBeenCalledWith(
      [NODE],
      true,
      expect.any(Function)
    );
    expect(catalog.getSnapshot().models).toEqual([model(`${NODE}m`)]);
  });

  it("refetches after leaving node mode left the public lists pruned", async () => {
    const { catalog, modelManager, setNode } = setup();
    setNode(NODE);
    await catalog.refresh();

    setNode(undefined);
    await catalog.refresh();

    expect(modelManager.fetchModels).toHaveBeenLastCalledWith(
      [PUBLIC],
      true,
      expect.any(Function)
    );
    expect(catalog.getSnapshot().models).toEqual([model(`${PUBLIC}m`)]);
  });

  it("uses the fresh cache without refetching", async () => {
    const { catalog, modelManager } = setup({ [PUBLIC]: [model("cached")] });

    await catalog.refresh();

    expect(modelManager.fetchModels).toHaveBeenCalledWith(
      [PUBLIC],
      false,
      expect.any(Function)
    );
  });

  it("fetches for real once when every list came back empty", async () => {
    const { catalog, modelManager } = setup({ [PUBLIC]: [model("x")] });
    modelManager.fetchModels.mockImplementationOnce(async () => []);

    await catalog.refresh();

    expect(modelManager.fetchModels).toHaveBeenCalledTimes(2);
    expect(modelManager.fetchModels).toHaveBeenLastCalledWith(
      [PUBLIC],
      true,
      expect.any(Function)
    );
  });

  it("opens with the last visit's models that can still be routed", async () => {
    // b has no prices: no provider can be paid for it
    const { catalog, modelManager } = setup({
      [PUBLIC]: [priced("a"), model("b")],
    });
    modelManager.bootstrapProviders.mockImplementation(
      () => new Promise(() => {})
    );

    catalog.start();
    await Promise.resolve();
    await Promise.resolve();

    expect(catalog.getSnapshot()).toEqual({
      models: [priced("a")],
      loading: false,
      off: [],
      turnedOff: [],
    });
    catalog.dispose();
  });

  it("keeps the list it shows while a pass runs, and replaces it once the pass is done", async () => {
    const { catalog, modelManager } = setup({
      [PUBLIC]: [priced("a"), priced("b")],
    });
    let done!: () => void;
    // the first of the providers to answer, then the rest
    modelManager.fetchModels.mockImplementationOnce(async (_bases, _force, progress) => {
      progress?.([model("a")]);
      await new Promise<void>((resolve) => (done = resolve));
      return [model("a"), model("c")];
    });

    catalog.start();
    await vi.waitFor(() => expect(done).toBeDefined());
    expect(catalog.getSnapshot().models).toEqual([priced("a"), priced("b")]);

    done();
    await vi.waitFor(() =>
      expect(catalog.getSnapshot().models).toEqual([model("a"), model("c")])
    );
    catalog.dispose();
  });

  it("with no list saved, shows the first providers to answer and still loads until the pass ends", async () => {
    const { catalog, modelManager } = setup();
    let done!: () => void;
    modelManager.fetchModels.mockImplementationOnce(async (_bases, _force, progress) => {
      progress?.([model("a")]);
      await new Promise<void>((resolve) => (done = resolve));
      return [model("a"), model("c")];
    });

    catalog.start();
    await vi.waitFor(() => expect(done).toBeDefined());
    expect(catalog.getSnapshot()).toMatchObject({ models: [model("a")], loading: true });

    done();
    await vi.waitFor(() =>
      expect(catalog.getSnapshot()).toMatchObject({ models: [model("a"), model("c")], loading: false })
    );
    catalog.dispose();
  });

  it("keeps the list it has when a pass fails", async () => {
    const { catalog, modelManager } = setup();
    await catalog.refresh();
    vi.spyOn(console, "error").mockImplementation(() => {});
    modelManager.bootstrapProviders.mockRejectedValueOnce(new Error("offline"));

    await catalog.refresh();

    expect(catalog.getSnapshot()).toEqual({
      models: [model(`${PUBLIC}m`)],
      loading: false,
      off: [],
      turnedOff: [],
    });
  });

  it("refreshes every half hour until disposed", async () => {
    vi.useFakeTimers();
    const { catalog, modelManager } = setup();
    catalog.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(modelManager.bootstrapProviders).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(modelManager.bootstrapProviders).toHaveBeenCalledTimes(2);

    catalog.dispose();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(modelManager.bootstrapProviders).toHaveBeenCalledTimes(2);
  });

  it("loads a node's models before routing to it, and says when it cannot", async () => {
    const { catalog, modelManager, cache } = setup();

    await catalog.ensureNode(NODE);
    expect(cache[NODE]).toHaveLength(1);

    modelManager.fetchModels.mockImplementationOnce(async () => []);
    delete cache[NODE];
    await expect(catalog.ensureNode(NODE)).rejects.toThrow("node's models");
  });

  it("makes the node the only provider, stamped so leaving refetches", async () => {
    const { catalog, discovery } = setup();
    discovery.bases = [PUBLIC];

    await catalog.ensureNode(NODE);

    expect(discovery.bases).toEqual([NODE]);
    expect(discovery.stamped).toBe(0);
  });

  it("never routes public requests over the list node mode left behind", async () => {
    const { catalog, setNode } = setup();
    setNode(NODE);
    await catalog.ensureNode(NODE);
    expect(catalog.warm()).toBeDefined();

    setNode(undefined);
    expect(catalog.warm()).toBeUndefined();

    await catalog.refresh();
    expect(catalog.warm()).toBeDefined();
  });

  it("never routes public requests over a cache node mode left, until a public pass refetched", async () => {
    const { catalog, modelManager, setNode } = setup();
    await catalog.refresh();
    setNode(NODE);
    await catalog.refresh();
    setNode(undefined);
    expect(catalog.warm()).toBeUndefined();

    let release!: () => void;
    const fetchModels = modelManager.fetchModels.getMockImplementation()!;
    modelManager.fetchModels.mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (release = resolve));
      return fetchModels(...args);
    });
    const refreshing = catalog.refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(catalog.warm()).toBeUndefined();

    release();
    await refreshing;
    expect(catalog.warm()).toBeDefined();
  });

  it("lets the SDK route from the cache only once it holds models", async () => {
    const { catalog } = setup();
    expect(catalog.warm()).toBeUndefined();

    await catalog.refresh();

    expect(catalog.warm()).toMatchObject({ modelManager: expect.anything() });
  });
});

describe("CatalogService.listedAt", () => {
  it("gives what one provider lists for a model, even when it no longer routes it", () => {
    const { catalog, cache } = setup();
    cache[PUBLIC] = [model("a"), model("b")];

    expect(catalog.listedAt(PUBLIC, "b")?.id).toBe("b");
    expect(catalog.listedAt(PUBLIC, "c")).toBeUndefined();
    expect(catalog.listedAt("https://gone.example/", "a")).toBeUndefined();
  });
});

describe("CatalogService.pictureRates", () => {
  it("gives the highest picture-token price any node lists for each model", () => {
    const { catalog, cache } = setup();
    const priced = (id: string, image_output?: number) =>
      ({ id, sats_pricing: { prompt: 0, completion: 0, ...(image_output ? { image_output } : {}) } }) as never;
    cache[PUBLIC] = [priced("banana"), priced("words")];
    cache["https://newer.example/"] = [priced("banana", 0.0395)];

    expect(catalog.pictureRates()).toEqual({ banana: 0.0395 });
  });
});

describe("CatalogService.rooms", () => {
  // Codex, 10-14: zai-org-glm-5 allows 99,000 output tokens at one node and 32,000 at another; a
  // send sized for the first went to the second
  it("gives each model the smallest context and longest reply any node lists for it", () => {
    const { catalog, cache } = setup();
    const listed = (id: string, context: number, maxOut?: number) =>
      ({ id, context_length: context, top_provider: { context_length: context, max_completion_tokens: maxOut } }) as never;
    cache[PUBLIC] = [listed("glm", 202_752, 99_000), listed("open", 128_000)];
    cache["https://other.example/"] = [listed("glm", 202_752, 32_000), listed("open", 128_000, 100_000)];

    expect(catalog.rooms().glm).toEqual({ context: 202_752, maxOut: 32_000, draws: false });
    // a node that names no longest reply leaves the one another node names
    expect(catalog.rooms().open?.maxOut).toBe(100_000);
  });

  // the SDK routes "deepseek-v4-1-flash" to a node listing "deepseek-v4.1-flash" as well
  it("counts every node listing the model under another of its ids", () => {
    const { catalog, cache } = setup();
    cache[PUBLIC] = [{ id: "deepseek-v4-1-flash", context_length: 1_048_576 } as never];
    cache["https://other.example/"] = [
      { id: "deepseek-v4.1-flash", context_length: 131_072, top_provider: { max_completion_tokens: 32_768 } } as never,
    ];

    expect(catalog.rooms()["deepseek-v4-1-flash"]).toEqual({ context: 131_072, maxOut: 32_768, draws: false });
  });

  it("says when any node lists the model as making pictures", () => {
    const { catalog, cache } = setup();
    cache[PUBLIC] = [{ id: "banana", architecture: { output_modalities: ["image", "text"] } } as never];

    expect(catalog.rooms().banana.draws).toBe(true);
  });
});

describe("CatalogService: providers you turn on and off", () => {
  const B = "https://b.example/";
  const kept = (saved: Map<string, string>) =>
    JSON.parse(saved.get(PROVIDERS_OFF) ?? "[]");

  it("keeps one you turn off on this device, and turned back on it is asked for its models again", async () => {
    const { catalog, lists, stamps, saved, modelManager } = setup();

    catalog.setProviderOn("https://b.example", false);
    expect(kept(saved)).toEqual([B]);
    expect(lists.off).toEqual([B]);

    catalog.setProviderOn(B, true);
    expect(kept(saved)).toEqual([]);
    expect(lists.off).toEqual([]);
    expect(stamps[B]).toBe(0);
    await vi.waitFor(() =>
      expect(modelManager.bootstrapProviders).toHaveBeenCalled()
    );
  });

  it("never overrides a Routstr review that keeps one off", () => {
    const { catalog, lists } = setup();
    lists.reviewed = [B];

    catalog.setProviderOn(B, false);
    catalog.setProviderOn(B, true);

    expect(lists.on).toEqual([]);
  });

  it("keeps an off provider in Settings without fetching its models or mints until allowed", async () => {
    const { catalog, lists, modelManager, deps } = setup();
    lists.reviewed = [PUBLIC];
    await catalog.refresh();
    expect(catalog.providers()).toEqual([PUBLIC]);
    expect(modelManager.fetchModels).not.toHaveBeenCalled();
    expect(deps.mintDiscovery.discoverMints).not.toHaveBeenCalled();

    await catalog.allowProvider(PUBLIC);
    await catalog.refresh();
    expect(modelManager.fetchModels).toHaveBeenCalledWith([PUBLIC], true, expect.any(Function));
    expect(deps.mintDiscovery.discoverMints).toHaveBeenCalledWith([PUBLIC]);
  });

  it("does not repeat discovery for a provider configured at build time", async () => {
    const { catalog, lists, modelManager, deps } = setup();
    deps.extraProviders = [PUBLIC];
    lists.on = [PUBLIC];
    await catalog.refresh();
    expect(modelManager.matchProviderUrlsByLabels).not.toHaveBeenCalled();
    expect(modelManager.fetchModels).toHaveBeenCalledWith([PUBLIC], true, expect.any(Function));
  });

  it("keeps a flagged provider off even after a user previously allowed it", async () => {
    const { catalog, lists, modelManager, deps } = setup();
    lists.reviewed = [PUBLIC];
    modelManager.matchProviderUrlsByLabels.mockResolvedValue({ matchedUrls: [PUBLIC] });
    expect(await catalog.allowProvider(PUBLIC)).toBe(false);
    expect(lists.on).toEqual([]);
    expect(modelManager.matchProviderUrlsByLabels).toHaveBeenCalledWith(
      expect.arrayContaining(["avoid", "blacklisted", "suspicious", "removed"]), [PUBLIC]
    );

    // A new review after the original choice must revoke it before discovery.
    lists.on = [PUBLIC];
    lists.reviewed = [];
    await catalog.refresh();
    expect(deps.discoveryAdapter.getDisabledProviders()).toContain(PUBLIC);
    expect(modelManager.fetchModels).not.toHaveBeenCalled();
  });

  it("allows only the chosen provider, follows another tab and needs consent again after off", async () => {
    const { catalog, lists, stamps, deps } = setup();
    lists.reviewed = [PUBLIC, B];
    await catalog.allowProvider(B);
    expect(deps.discoveryAdapter.getDisabledProviders()).toEqual([PUBLIC]);
    expect(stamps[B]).toBe(0);

    const other = setup();
    other.lists.reviewed = [PUBLIC, B];
    other.deps.settings = deps.settings;
    other.catalog.reloadProviders();
    expect(other.lists.on).toEqual([B]);

    // The SDK omits allowed providers from its next review result.
    lists.reviewed = [PUBLIC];
    catalog.setProviderOn(B, false);
    other.catalog.reloadProviders();
    expect(other.lists.on).toEqual([]);
    catalog.allProvidersOn();
    expect(deps.discoveryAdapter.getDisabledProviders()).toContain(B);
  });

  it("does not restore trust revoked by a tab still running the old app", async () => {
    const { catalog, lists, saved, deps } = setup();
    lists.reviewed = [B];
    await catalog.allowProvider(B);
    // Older tabs only write the off list.
    saved.set(PROVIDERS_OFF, JSON.stringify([B]));
    catalog.reloadProviders();
    expect(lists.on).toEqual([]);

    catalog.allProvidersOn();
    expect(deps.discoveryAdapter.getDisabledProviders()).toContain(B);
  });

  it("a provider trusted by hand (a test stack's) is trusted no longer once turned off", () => {
    const { catalog, lists } = setup();
    lists.on = [B];

    catalog.setProviderOn(B, false);

    expect(lists.on).toEqual([]);
    expect(lists.off).toEqual([B]);
  });

  it("all on brings back the ones you turned off", () => {
    const { catalog, lists, saved } = setup();
    catalog.setProviderOn(B, false);

    catalog.allProvidersOn();

    expect(kept(saved)).toEqual([]);
    expect(lists.off).toEqual([]);
  });

  it("follows the list another tab changed", () => {
    const { catalog, lists, saved } = setup();
    saved.set(PROVIDERS_OFF, JSON.stringify([B]));

    catalog.reloadProviders();

    expect(lists.off).toEqual([B]);
  });

  it("ranks the same models again when a provider cools down or is turned off, and says which are off", async () => {
    const { catalog, lists, change } = setup();
    catalog.start();
    await vi.waitFor(() => expect(catalog.getSnapshot().loading).toBe(false));
    const before = catalog.getSnapshot();

    lists.reviewed = [B];
    change();

    const after = catalog.getSnapshot();
    expect(after.models).not.toBe(before.models);
    expect(after.models).toEqual(before.models);
    expect(after.off).toEqual([B]);
    expect(after.turnedOff).toEqual([]);
    catalog.dispose();
  });
});

describe("CatalogService.goesTo", () => {
  const wallet = {
    balances: { "https://mint": 10 },
    activeMint: "https://mint",
  };

  it("says nothing until the list is in, then the SDK's own choice", async () => {
    const { catalog, deps } = setup();
    expect(await catalog.goesTo("m", wallet)).toBeUndefined();

    await catalog.refresh();

    expect(await catalog.goesTo("m", wallet)).toEqual({
      baseUrl: PUBLIC,
      mintUrl: "https://mint",
    });
    expect(deps.route).toHaveBeenCalledWith("m", wallet);
  });

  it("says nothing when no provider serves the model", async () => {
    const { catalog, deps } = setup();
    await catalog.refresh();
    vi.mocked(deps.route).mockRejectedValueOnce(
      new Error("No providers found")
    );

    expect(await catalog.goesTo("m", wallet)).toBeUndefined();
  });
});

describe("CatalogService.routes", () => {
  const A = "https://a.example/";
  const B = "https://b.example/";
  const OFF = "https://off.example/";
  const ONION = "http://node.onion/";
  const COOL = "https://cool.example/";
  const listed = (id: string, prompt?: number, completion = prompt) =>
    ({ id, ...(prompt === undefined ? {} : { sats_pricing: { prompt, completion } }) }) as never;

  // a listing with what the SDK's ranking skips and breaks ties on: a model under two of its ids on
  // one provider, prices missing or unusable, a provider turned off, one on Tor, one cooling down
  async function sdk(tor = false) {
    const { store, hydrate } = createSdkStore({ driver: createMemoryDriver() });
    await hydrate;
    const discoveryAdapter = createDiscoveryAdapterFromStore(store);
    discoveryAdapter.setCachedModels({
      [A]: [listed("glm-5.3", 2, 4), listed("z-ai-glm-5-3", 1), listed("gpt", 1), listed("free"), listed("bad", -1)],
      [B]: [listed("z-ai-glm-5-3", 1, 2), listed("gpt", 1), listed("kimi", 3)],
      [OFF]: [listed("gpt", 0.5)],
      [ONION]: [listed("gpt", 0.1), listed("glm-5.3", 0.1)],
      [COOL]: [listed("gpt", 2), listed("kimi", 1)],
    });
    discoveryAdapter.setDisabledProviders!([OFF]);
    const providerManager = new ProviderManager(discoveryAdapter, store, noopLogger);
    providerManager.markFailed(COOL, "test", "gpt");
    const catalog = new CatalogService({ discoveryAdapter, providerManager, torMode: () => tor, lists: [] } as unknown as CatalogDeps);
    return { catalog, providerManager };
  }

  it("ranks the providers of every model as the SDK's own ranking does", async () => {
    for (const tor of [false, true]) {
      const { catalog, providerManager } = await sdk(tor);
      for (const id of ["glm-5.3", "z-ai-glm-5-3", "gpt", "kimi", "free", "bad", "none"]) {
        const sdkRanking = providerManager
          .getProviderPriceRankingForModel(id, { torMode: tor })
          .map(({ baseUrl, model, cost }) => ({ baseUrl, model, cost }));
        expect(catalog.routes(id), `${id}${tor ? " on Tor" : ""}`).toEqual(sdkRanking);
      }
    }
  });
});

describe("CatalogService.picks", () => {
  it("names each pick by the id the list has it under, and leaves out picks nobody serves", async () => {
    const { catalog, picks } = setup({ [PUBLIC]: [model("z-ai-glm-5-3"), model("gpt")] });
    await catalog.refresh();
    picks.push("glm-5.3", "gpt", "gone");

    expect(catalog.picks()).toEqual(["z-ai-glm-5-3", "gpt"]);
  });

  it("with the model lists, are all the open network offers; with none of their models served, or on a node of your own, every model shows", async () => {
    const { catalog, picks, setNode, cache } = setup({ [PUBLIC]: [model("z-ai-glm-5-3"), model("gpt"), model("pic"), model("other")] });
    const offered = async () => (await catalog.refresh(), catalog.getSnapshot().models.map((m) => m.id));
    picks.push("gpt");
    expect(await offered()).toEqual(["z-ai-glm-5-3", "gpt", "pic"]);
    expect(catalog.jobs()).toEqual([{ name: "Everyday", ids: ["z-ai-glm-5-3", "gpt"] }, { name: "Pictures", ids: ["pic"] }]);
    expect(catalog.picks()).toEqual(["gpt"]);

    picks.splice(0, picks.length, "gone");
    cache[PUBLIC] = [model("one"), model("two")];
    expect(await offered()).toEqual(["one", "two"]);

    cache[PUBLIC] = [model("gpt"), model("other")];
    setNode(PUBLIC);
    expect(await offered()).toEqual(["gpt", "other"]);
  });

  // a list event as the relay layer passes it on, its signature checked
  const list = (d: string, at: number, content: unknown, more: Partial<NostrEvent> = {}) =>
    ({ event: { kind: KIND_MODEL_LIST, pubkey: LISTS_AUTHOR, created_at: at, tags: [["d", d]], content: JSON.stringify(content), id: "", sig: "", ...more } });

  it("follow the newest list Ashen signs at once, and keep it for the next visit, unless the app brings a newer copy", async () => {
    const { catalog, deps, relays, saved } = setup({ [PUBLIC]: [model("z-ai-glm-5-3"), model("pic"), model("other")] });
    const offered = () => catalog.getSnapshot().models.map((m) => m.id);
    catalog.start();
    await vi.waitFor(() => expect(catalog.getSnapshot().loading).toBe(false));
    expect(offered()).toEqual(["z-ai-glm-5-3", "pic"]);

    relays.next(list("chat", 100, { models: ["other"], groups: [{ name: "Smartest", models: ["other"] }] }));
    expect(offered()).toEqual(["pic", "other"]);
    expect(catalog.jobs()).toEqual([{ name: "Smartest", ids: ["other"] }, { name: "Pictures", ids: ["pic"] }]);

    // an older copy, another author's, another kind, a list that names no model: the newest holds
    relays.next(list("chat", 99, { models: ["gpt"] }));
    relays.next(list("chat", 101, { models: ["gpt"] }, { pubkey: "f".repeat(64) }));
    relays.next(list("chat", 101, { models: ["gpt"] }, { kind: 30000 }));
    relays.next(list("chat", 101, { models: [] }));
    relays.next({ event: { ...list("chat", 101, {}).event, content: "not json" } });
    expect(offered()).toEqual(["pic", "other"]);

    catalog.dispose();
    const next = new CatalogService(deps);
    expect(next.jobs()).toEqual([]);
    await next.refresh();
    expect(next.jobs()).toEqual([{ name: "Smartest", ids: ["other"] }, { name: "Pictures", ids: ["pic"] }]);
    expect(JSON.parse(saved.get("model_list:chat")!).at).toBe(100);

    const updated = new CatalogService({ ...deps, lists: deps.lists.map((l) => ({ ...l, builtIn: { ...l.builtIn, at: 200 } })) });
    await updated.refresh();
    expect(updated.jobs()).toEqual([{ name: "Everyday", ids: ["z-ai-glm-5-3"] }, { name: "Pictures", ids: ["pic"] }]);
  });

  it("a newer list after a pass that failed still offers any model served", async () => {
    const { catalog, modelManager, relays } = setup({ [PUBLIC]: [model("z-ai-glm-5-3"), model("pic"), model("other")] });
    catalog.start();
    await vi.waitFor(() => expect(catalog.getSnapshot().loading).toBe(false));
    vi.spyOn(console, "error").mockImplementation(() => {});
    modelManager.bootstrapProviders.mockRejectedValueOnce(new Error("offline"));
    await catalog.refresh();

    // a model in no group is offered, with the picker's other models
    relays.next(list("chat", 100, { models: ["other"] }));
    expect(catalog.getSnapshot().models.map((m) => m.id)).toEqual(["pic", "other"]);
    expect(catalog.jobs()).toEqual([{ name: "Pictures", ids: ["pic"] }]);
    catalog.dispose();
  });
});

describe("CatalogService: ranking again", () => {
  it("happens once a pass has all its providers' mints, not once for each provider's", async () => {
    const { catalog, deps, change } = setup();
    vi.mocked(deps.mintDiscovery.discoverMints).mockImplementation(async () => {
      change();
      change();
      change();
      return {} as never;
    });
    const shown: unknown[] = [];
    catalog.subscribe(() => shown.push(catalog.getSnapshot().models));

    catalog.start();
    await vi.waitFor(() => expect(shown).toHaveLength(3));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // the first providers' list, the pass's, then the same models once more
    expect(shown).toHaveLength(3);
    expect(shown[2]).not.toBe(shown[1]);
    expect(shown[2]).toEqual(shown[1]);
    catalog.dispose();
  });
});
