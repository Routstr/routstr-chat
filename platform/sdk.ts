// The SDK bundles its subpaths separately. Use one entry for runtime imports
// so the browser only downloads one copy of the client and its dependencies.
import {
  createDiscoveryAdapterFromStore,
  createIndexedDBDriver,
  createIndexedDBUsageTrackingDriver,
  createMemoryDriver,
  createMemoryUsageTrackingDriver,
  createSdkStore,
  createStorageAdapterFromStore,
  fetchAIResponse,
  getDefaultRequestLifecycleDriver,
  isTorContext,
  MintDiscovery,
  ModelManager,
  noopLogger,
  parseCoreError,
  ProviderManager,
  resolveRequestContext,
  RoutstrClient,
  type StorageAdapter,
  type WalletAdapter,
} from "@routstr/sdk";
import type { Route } from "@/features/catalog/ports";
import type { Sdk } from "@/features/payments/ports";

/** main's old SDK store on this device ("routstr-sdk", the SDK's default
 *  database): only its credit is read, to sweep it (features/keys/legacy). */
export const mainStoreDriver = () => createIndexedDBDriver();

/**
 * The Routstr SDK's routing state, built once per tab: where providers and
 * their models are cached, how they rank, and the usage log. Credentials are
 * not here: they live per account in the keys service. The discovery cache
 * has its own database, so nothing that writes it can touch credit.
 */
export function createSdk({ extraProviders }: { extraProviders: string[] }) {
  const browser = typeof window !== "undefined";
  const { store, hydrate } = createSdkStore({
    driver: browser
      ? writtenOnceQuiet(createIndexedDBDriver({ dbName: "routstr-chat-discovery" }))
      : createMemoryDriver(),
  });
  const discoveryAdapter = createDiscoveryAdapterFromStore(store);
  // main's usage log, so costs recorded there stay visible
  const usageTrackingDriver = browser
    ? createIndexedDBUsageTrackingDriver()
    : createMemoryUsageTrackingDriver();
  // Providers added by hand are trusted without a Routstr review, which an
  // offline test stack cannot have
  const ready = hydrate.then(() => {
    const enabled = discoveryAdapter.getManuallyEnabledProviders();
    const added = extraProviders.filter((url) => !enabled.includes(url));
    if (added.length) {
      discoveryAdapter.setManuallyEnabledProviders?.([...enabled, ...added]);
    }
  });
  const discovery = { includeProviderUrls: extraProviders, filterLocalNetworkUrls: true };
  const request: Sdk["request"] = (options, callbacks) =>
    fetchAIResponse(
      { ...discovery, ...options, discoveryAdapter, usageTrackingDriver, sdkStore: store },
      {
        ...callbacks,
        onBalanceUpdate: () => {},
        onTransactionUpdate: () => {},
      },
      { alertLevel: "min", logger: noopLogger }
    );
  const pictures: Sdk["pictures"] = async ({ body, signal, ...input }) => {
    const { client, baseUrl, mintUrl, selectedModel, pinnedProvider } = await resolveRequestContext({
      ...discovery,
      ...input,
      discoveryAdapter,
      usageTrackingDriver,
      sdkStore: store,
      logger: noopLogger,
    });
    const response = (await client.routeRequest({
      path: `/${IMAGES}`,
      method: "POST",
      body: { ...body, model: selectedModel.id },
      baseUrl,
      mintUrl,
      modelId: selectedModel.id,
      signal,
      pinnedProvider,
    })) as Response & { finalize?: () => Promise<number>; requestId?: string };
    const text = await response.text();
    // the key's new balance is written while the payment lock is still held
    const spent = await response.finalize?.();
    if (!response.ok) throw new Error(parseCoreError(text, response.status).message || `The provider answered ${response.status}.`);
    const { data } = JSON.parse(text) as { data?: { b64_json?: string; url?: string }[] };
    const urls = await Promise.all((data ?? []).flatMap((d) => (d.b64_json ? [`data:${pictureType(d.b64_json)};base64,${d.b64_json}`] : d.url ? [d.url] : [])).map(raster));
    const cost = response.headers.get("x-routstr-cost-msats");
    return { urls, sats: cost !== null ? Number(cost) / 1000 : spent || undefined, requestId: response.requestId };
  };
  // by request id alone: the log keeps the canonical model id, not the one picked
  const cost: Sdk["cost"] = async (requestId, since = Date.now() - 60_000) =>
    (await usageTrackingDriver.list({ after: since })).find(
      (entry) => entry.id === requestId
    )?.satsCost;
  // the request log the SDK keeps by default: its last attempt is the one
  // that answered, begun once paid
  const sentAt: Sdk["sentAt"] = async (requestId) =>
    (await getDefaultRequestLifecycleDriver().getTrace(requestId))?.attempts.at(-1)
      ?.startedAt;
  const modelManager = new ModelManager(discoveryAdapter, {
    ...discovery,
    logger: noopLogger,
  });
  const providerManager = new ProviderManager(
    discoveryAdapter,
    store,
    noopLogger
  );
  // the routing state only; a route is resolved without touching credit
  const noCredit = createStorageAdapterFromStore(
    createSdkStore({ driver: createMemoryDriver() }).store
  );
  /** Where the SDK pays a request for this model from a wallet holding these
   *  sats per mint: its own rule, read from the cache (never fetched). */
  const route: Route = async (modelId, wallet) => {
    const { baseUrl, mintUrl } = await resolveRequestContext({
      modelId,
      walletAdapter: {
        getBalances: async () => wallet.balances,
        getActiveMintUrl: () => wallet.activeMint,
        getMintUnits: () => ({}),
      } as unknown as WalletAdapter,
      storageAdapter: noCredit,
      discoveryAdapter,
      modelManager,
      providerManager,
      torMode: isTorContext(),
      logger: noopLogger,
    });
    return { baseUrl, mintUrl };
  };
  return {
    ready,
    discoveryAdapter,
    extraProviders,
    reviewedOff: () => store.getState().disabledProviders,
    route,
    // a list written again with the same entries (each pass writes the reviews) changes nothing
    changes: (listener: () => void) =>
      store.subscribe((now, before) => {
        if (ROUTING.some((key) => now[key] !== before[key] && JSON.stringify(now[key]) !== JSON.stringify(before[key]))) {
          listener();
        }
      }),
    modelManager,
    providerManager,
    mintDiscovery: new MintDiscovery(discoveryAdapter),
    request,
    pictures,
    cost,
    sentAt,
    usageTrackingDriver,
    torMode: isTorContext,
    client: (wallet: WalletAdapter, storage: StorageAdapter) =>
      new RoutstrClient(wallet, storage, discoveryAdapter, "min", "apikeys", {
        logger: noopLogger,
        usageTrackingDriver,
        sdkStore: store,
      }),
  };
}

const IMAGES = "v1/images/generations";

/** What routing reads from the store besides the model lists. */
const ROUTING = [
  "providersOnCooldown",
  "disabledProviders",
  "manuallyDisabledProviders",
  "manuallyEnabledProviders",
  // a route worked out before the mints were in may take none the wallet holds
  "mintsFromAllProviders",
] as const;

type Driver = ReturnType<typeof createIndexedDBDriver>;
// every provider's model list, kept as one value, and when each was fetched
const MODEL_LISTS = new Set(["modelsFromAllProviders", "lastModelsUpdate"]);

/**
 * The SDK writes every provider's model list again (8 MB with all of them) each
 * time one provider answers, and once more at the end of every pass, changed or
 * not. Those two keys reach the disk once the answers stop, or as the page
 * goes, and only when a list is not the one the disk has; every other key is
 * written as it comes.
 */
function writtenOnceQuiet(driver: Driver, quietMs = 2000): Driver {
  const due = new Map<string, unknown>();
  const stored = new Map<string, unknown>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // the same lists, provider for provider (a pass copies the map, never a list it kept)
  const same = (a: unknown, b: unknown) => {
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return a === b;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => (a as never)[k] === (b as never)[k]);
  };
  const flush = () => {
    clearTimeout(timer);
    // the lists before the times they were fetched at: the disk never holds new times with old lists
    for (const key of MODEL_LISTS) {
      const value = due.get(key);
      if (!due.has(key) || same(value, stored.get(key))) continue;
      stored.set(key, value);
      void driver.setItem(key, value);
    }
    due.clear();
  };
  addEventListener("pagehide", flush);
  return {
    getItem: async (key, fallback) => {
      if (due.has(key)) return due.get(key) as typeof fallback;
      const value = await driver.getItem(key, fallback);
      if (MODEL_LISTS.has(key)) stored.set(key, value);
      return value;
    },
    setItem: (key, value) => {
      if (!MODEL_LISTS.has(key)) return driver.setItem(key, value);
      due.set(key, value);
      clearTimeout(timer);
      timer = setTimeout(flush, quietMs);
      return Promise.resolve();
    },
    removeItem: (key) => {
      due.delete(key);
      stored.delete(key);
      return driver.removeItem(key);
    },
  };
}

const pictureType = (b64: string) =>
  b64.startsWith("/9j/") ? "image/jpeg" : b64.startsWith("UklGR") ? "image/webp" : b64.startsWith("PHN2Zy") ? "image/svg+xml" : "image/png";

/** A vector picture drawn into a PNG, as the app keeps and shows raster pictures only. */
async function raster(url: string): Promise<string> {
  if (!url.startsWith("data:image/svg+xml")) return url;
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || 1024;
    canvas.height = img.naturalHeight || 1024;
    canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return url;
  }
}
