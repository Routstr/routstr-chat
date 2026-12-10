import type { NostrEvent } from "nostr-tools";
import type { Job } from "./service";
import type { WatchLatest } from "./ports";

/** Ashen's key, which signs the lists of models the open network offers here. */
export const LISTS_AUTHOR =
  "5a5fde9dce4ca6aade1703c473acd73b952502a666d3cf19e204f4664c30b8b8";
/** A curated model list: the shape of Routstr's own `routstr-21-models`. */
export const KIND_MODEL_LIST = 38423;

/** What a list says: its models, best first, and the groups they come in. */
export interface ListContent {
  models: string[];
  groups?: { name: string; models: string[] }[];
}

/** A list as Ashen signed it: when, and what it says. */
export interface Signed {
  at: number;
  content: ListContent;
}

/** One list, by its d tag, with the copy built into the app for when no
 *  relay has sent a newer one. */
export interface ModelList {
  d: string;
  builtIn: Signed;
  /** The picker section a group of the list shows in. Groups given the same
   *  section show as one; a model in no group shows with the picker's others. */
  section(group: string): string;
}

type Settings = Pick<Storage, "getItem" | "setItem">;
type Offer = { ids: string[]; jobs: Job[] };

const ids = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : null;

/** What a list offers: its models, and its groups by section. Null when it is
 *  not a list or lists no model. A group names only models the list has. */
function read(content: unknown, section: ModelList["section"]): Offer | null {
  if (!content || typeof content !== "object") return null;
  const { models, groups } = content as Record<string, unknown>;
  const all = ids(models);
  if (!all?.length) return null;
  const listed = new Set(all);
  const jobs = (Array.isArray(groups) ? groups : []).flatMap((group: unknown) => {
    const { name, models } = (group ?? {}) as Record<string, unknown>;
    const members = ids(models)?.filter((id) => listed.has(id));
    return typeof name === "string" && members ? [{ name: section(name), ids: members }] : [];
  });
  return { ids: all, jobs };
}

const parse = (text: string | null): unknown => {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
};

const storageKey = (d: string) => `model_list:${d}`;

// a signed copy as the picker offers it, or null when it is not one
function offerOf(list: ModelList, signed: unknown): (Offer & { at: number }) | null {
  const { at, content } = (signed ?? {}) as Partial<Signed>;
  if (typeof at !== "number") return null;
  const offer = read(content, list.section);
  return offer && { at, ...offer };
}

/**
 * The lists the open network offers, each the newest one Ashen signed: the
 * one this device kept from the last visit at once, a newer one as relays
 * send it, and the copy built into the app until one comes.
 */
export class ModelLists {
  // what each list offers, and when Ashen signed it
  private current = new Map<string, Offer & { at: number }>();

  constructor(
    private lists: readonly ModelList[],
    private settings: Settings
  ) {
    for (const list of lists) {
      const kept = offerOf(list, parse(settings.getItem(storageKey(list.d))));
      const builtIn = offerOf(list, list.builtIn) ?? { at: 0, ids: [], jobs: [] };
      // the copy kept from the last visit, unless an update of the app brought a newer one
      this.current.set(list.d, kept && kept.at > builtIn.at ? kept : builtIn);
    }
  }

  /** Every model the lists offer. */
  ids(): string[] {
    return this.lists.flatMap((list) => this.current.get(list.d)!.ids);
  }

  /** Every list's sections, in the order of the lists. */
  jobs(): Job[] {
    const sections = new Map<string, string[]>();
    for (const list of this.lists)
      for (const job of this.current.get(list.d)!.jobs) {
        const ids = sections.get(job.name);
        if (ids) ids.push(...job.ids);
        else sections.set(job.name, [...job.ids]);
      }
    return [...sections].map(([name, ids]) => ({ name, ids }));
  }

  /** Follows each list on the relays; calls `changed` when one is replaced. */
  watch(watchLatest: WatchLatest, changed: () => void): () => void {
    const subscriptions = this.lists.map((list) =>
      watchLatest(LISTS_AUTHOR, {
        kinds: [KIND_MODEL_LIST],
        authors: [LISTS_AUTHOR],
        "#d": [list.d],
      }).subscribe(({ event }) => {
        if (event && this.take(list, event)) changed();
      })
    );
    return () => subscriptions.forEach((subscription) => subscription.unsubscribe());
  }

  // a relay may answer with any event of the author's: only this list's, and only a newer one
  private take(list: ModelList, event: NostrEvent): boolean {
    const d = event.tags.find((tag) => tag[0] === "d")?.[1];
    if (event.kind !== KIND_MODEL_LIST || event.pubkey !== LISTS_AUTHOR || d !== list.d) return false;
    if (event.created_at <= this.current.get(list.d)!.at) return false;
    const content = parse(event.content);
    const offer = offerOf(list, { at: event.created_at, content });
    if (!offer) return false;
    this.current.set(list.d, offer);
    try {
      this.settings.setItem(storageKey(list.d), JSON.stringify({ at: event.created_at, content }));
    } catch (error) {
      // storage full: the list holds in this tab, and the relays send it again next visit
      console.warn("Could not keep the model list", error);
    }
    return true;
  }
}
