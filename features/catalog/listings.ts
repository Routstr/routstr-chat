import { canonicalIdForModel, canonicalizeModelId, type ProviderManager } from "@routstr/sdk";

type Listed = Parameters<typeof canonicalIdForModel>[0];
type Mappings = ReturnType<ProviderManager["getModelIdMappings"]>;

interface Provider {
  base: string;
  models: Listed[];
  /** each model's canonical id, in list order */
  canon: string[];
  byId: Map<string, Listed>;
  byCanon: Map<string, Listed>;
}

/**
 * The discovery cache read once: each provider's models by id and by canonical
 * id. The SDK finds a model in a provider's list by scanning the list
 * (findModelForId); for every model on every provider that is millions of
 * steps, each time the catalogue is ranked. Here a lookup is two map reads
 * with the same answer: the first model listed under that id, else the first
 * listed under another of its ids.
 */
export class Listings {
  private providers: Provider[];

  constructor(
    readonly cache: Record<string, Listed[]>,
    readonly mappings: Mappings
  ) {
    this.providers = Object.entries(cache).map(([base, models]) => {
      const canon = models.map((m) => canonicalIdForModel(m, mappings));
      const byId = new Map<string, Listed>();
      const byCanon = new Map<string, Listed>();
      models.forEach((m, i) => {
        if (!byId.has(m.id)) byId.set(m.id, m);
        if (!byCanon.has(canon[i])) byCanon.set(canon[i], m);
      });
      return { base, models, canon, byId, byCanon };
    });
  }

  /** Every provider that lists this model, in cache order, with the model as
   *  it lists it: findModelForId on each provider's list. */
  find(modelId: string): { base: string; model: Listed }[] {
    // the ranking asks for the canonical id, which findModelForId canonicalises again
    const id = canonicalizeModelId(modelId, this.mappings);
    const canon = canonicalizeModelId(id, this.mappings);
    return this.providers.flatMap(({ base, byId, byCanon }) => {
      const model = byId.get(id) ?? byCanon.get(canon);
      return model ? [{ base, model }] : [];
    });
  }

  /** Each provider's models with their canonical ids. */
  each(fn: (base: string, model: Listed, canon: string) => void): void {
    for (const { base, models, canon } of this.providers) models.forEach((m, i) => fn(base, m, canon[i]));
  }
}
