import { NEVER } from "rxjs";
import chatModels from "@/features/catalog/chat-models.json";
import imageModels from "@/features/catalog/image-models.json";
import type { WatchLatest } from "@/features/catalog/ports";
import { CatalogService, PROVIDERS_OFF, PROVIDERS_ON } from "@/features/catalog/service";
import type { Sdk } from "@/features/payments/ports";
import { createSdk } from "@/platform/sdk";

/** Providers, models and the SDK pieces payments use, once per tab. */
export function createRouting(options: {
  /** The remote routstrd node that pays, if any. */
  node(): string | undefined;
  /** Providers to add to discovery, for local test stacks. */
  extraProviders: string[];
  /** Where the model lists come from; none: the copies built into the app. */
  watchLatest?: WatchLatest;
}) {
  const sdk = createSdk(options);
  const browser = typeof window !== "undefined";
  const catalog = new CatalogService({
    ...sdk,
    lists: [
      { d: "routstr-chat-models", builtIn: chatModels, section: (group) => group },
      // the picker holds chat and picture models alike: pictures as one section, uncensored ones apart
      { d: "routstr-image-models", builtIn: imageModels, section: (group) => (group === "Uncensored" ? "Uncensored pictures" : "Pictures") },
    ],
    watchLatest: options.watchLatest ?? (() => NEVER),
    node: options.node,
    settings: browser
      ? window.localStorage
      : { getItem: () => null, setItem: () => {} },
  });
  // The same provider choices apply in every tab.
  if (browser) {
    window.addEventListener("storage", (event) => {
      if (event.key === PROVIDERS_OFF || event.key === PROVIDERS_ON) catalog.reloadProviders();
    });
  }
  const payments: Sdk = {
    request: sdk.request,
    pictures: sdk.pictures,
    client: sdk.client,
    cost: sdk.cost,
    sentAt: sdk.sentAt,
    warm: () => catalog.warm(),
    ensureNode: (url) => catalog.ensureNode(url),
    torMode: sdk.torMode,
  };
  return { catalog, payments, usage: sdk.usageTrackingDriver };
}
