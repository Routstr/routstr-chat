import type { Message } from "@/types/chat";
import type {
  ApiMessage,
  Attachments,
  ChatHistory,
  ChatModel,
  Pay,
  StoredMessage,
} from "./ports";
import type { ReplyCosts, ReplyTimes } from "./costs";
import { instructed } from "./question";
import { RequestRun, type Transport } from "./run";

const ROOT_ID = "0".repeat(64);
// a signer that never answers must not hold a turn: main gave up after 5 s
const SAVE_WAIT_MS = 10_000;

interface ChatDeps {
  history: ChatHistory;
  attachments: Attachments;
  pay: Pay;
  costs: Pick<ReplyCosts, "record" | "set">;
  times: Pick<ReplyTimes, "record">;
  /** This tab's own storage (sessionStorage): the turns it has open outlive its page, so a
   *  reload knows which one the page left (a reload, a phone closing the tab). */
  tab: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Web Locks: each open turn is held while its page lives, so a copy of this tab (which copies
   *  its storage) tells a turn still running in the tab it copied from one a page left. */
  locks?: Pick<LockManager, "request">;
}

const ASKING = "chat_asking:";
const askingLock = (turn: string) => `routstr-chat-asking:${turn}`;

export interface Turn {
  run: RequestRun;
  /** The answer on disk, or undefined when no words arrived or it could not be
   *  saved (the run keeps it then). */
  reply: Promise<StoredMessage | undefined>;
  /** The payment finished: the account's payment lock is released. */
  settled: Promise<void>;
}

const mediaCount = (messages: (Message | ApiMessage)[]) =>
  messages.reduce(
    (n, m) =>
      n +
      (Array.isArray(m.content)
        ? m.content.filter((part) => part.type !== "text").length
        : 0),
    0
  );

/**
 * Send, edit and retry for one account. The question is on disk before
 * anything is paid, the model is sent only the branch on screen, and the
 * answer is saved as soon as it ends, while the payment settles on its own.
 */
export class ChatService {
  private runs = new Map<string, RequestRun>();
  /** Conversations with a turn between its first step and its saved answer. */
  private claims = new Map<string, AbortController>();
  /** Lets go of the lock each open turn holds. */
  private holding = new Map<string, () => void>();
  /** A turn this tab's storage names, checked once: its page is known gone. */
  private left = new Map<string, boolean>();
  private open = new Set<Promise<unknown>>();
  private listeners = new Set<() => void>();
  private disposed = false;

  constructor(private deps: ChatDeps) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getRun = (conversationId: string): RequestRun | undefined =>
    this.runs.get(conversationId);

  /** Calls `listener` when this conversation's run changes or a new run
   *  replaces it. */
  watch(conversationId: string, listener: () => void): () => void {
    let run = this.getRun(conversationId);
    let unwatchRun = run?.subscribe(listener);
    const unsubscribe = this.subscribe(() => {
      if (this.getRun(conversationId) === run) return;
      unwatchRun?.();
      run = this.getRun(conversationId);
      unwatchRun = run?.subscribe(listener);
      listener();
    });
    return () => {
      unwatchRun?.();
      unsubscribe();
    };
  }

  /** A turn of this conversation has not saved its answer yet. */
  asking = (conversationId: string): boolean => this.claims.has(conversationId);

  /** The conversation whose turn started last, until it has saved its answer. */
  answering = (): string | null => [...this.claims.keys()].at(-1) ?? null;

  /** A turn of this account has not finished paying yet. */
  busy = (): boolean => this.open.size > 0;

  /** This tab's page went away with a turn of this conversation open, and no turn has run
   *  there since. */
  cutOff = (conversationId: string): boolean => {
    if (this.claims.has(conversationId)) return false;
    let turn: string | null;
    try {
      turn = this.deps.tab.getItem(ASKING + conversationId);
    } catch {
      return false;
    }
    if (turn === null) return false;
    const locks = this.deps.locks;
    if (!locks) return true;
    const id = turn;
    if (!this.left.has(id)) {
      this.left.set(id, false);
      // its lock free: the page that asked went away; held: it still answers, in another tab
      void locks.request(askingLock(id), { ifAvailable: true }, (lock) => {
        if (!lock) return;
        this.left.set(id, true);
        this.notify();
      });
    }
    return this.left.get(id)!;
  };

  send(
    conversationId: string,
    content: Message["content"],
    model: ChatModel
  ): Promise<Turn> {
    const at = this.deps.history.branch(conversationId).length;
    return this.ask(conversationId, at, content, model);
  }

  /** The edited question becomes a new version of the one at `depth`. */
  edit(
    conversationId: string,
    depth: number,
    content: Message["content"],
    model: ChatModel
  ): Promise<Turn> {
    return this.ask(conversationId, depth, content, model);
  }

  /** A new answer becomes a new version of the one at `depth`. */
  async retry(
    conversationId: string,
    depth: number,
    model: ChatModel
  ): Promise<Turn> {
    const claim = this.claim(conversationId);
    const branch = this.deps.history.branch(conversationId);
    return this.answer(
      conversationId,
      claim,
      model,
      branch.slice(0, depth),
      parentAt(branch, depth)
    );
  }

  /** Stops the turn of this conversation, keeping what arrived. */
  stop(conversationId: string): void {
    this.claims.get(conversationId)?.abort();
    this.runs.get(conversationId)?.stop();
  }

  /** Stops every turn and resolves once each one has saved what arrived and
   *  finished paying, so a switch of account can wait for it. */
  async stopAll(): Promise<void> {
    for (const id of this.claims.keys()) this.stop(id);
    await Promise.all(this.open);
  }

  /** The account is no longer the one in use: nothing new starts. */
  dispose(): void {
    this.disposed = true;
    for (const id of this.claims.keys()) this.stop(id);
  }

  private async ask(
    conversationId: string,
    depth: number,
    content: Message["content"],
    model: ChatModel
  ): Promise<Turn> {
    // never kept: no answer can come from this model
    if (model.images === false && hasImage(content)) {
      throw new Error(TEXT_ONLY);
    }
    const claim = this.claim(conversationId);
    const branch = this.deps.history.branch(conversationId);
    let question: StoredMessage;
    try {
      const kept = await this.deps.attachments.forSave(
        { role: "user", content },
        claim.signal
      );
      const late = new AbortController();
      question = await saving(
        this.deps.history.save(
          conversationId,
          { ...kept, _prevId: parentAt(branch, depth) },
          late.signal
        ),
        () => late.abort()
      );
    } catch (error) {
      this.release(conversationId);
      throw error;
    }
    // sent as attached: nothing is read back, and a file this device could
    // not keep still goes out once
    return this.answer(
      conversationId,
      claim,
      model,
      [...branch.slice(0, depth), { ...question, content }],
      question._eventId
    );
  }

  private answer(
    conversationId: string,
    claim: AbortController,
    model: ChatModel,
    history: Message[],
    parentId: string
  ): Turn {
    const run = new RequestRun(parentId);
    if (claim.signal.aborted) run.stop();
    this.runs.set(conversationId, run);
    const settled = run.start(this.transport(history, model));
    const reply = run.ended
      .then(() => this.saveReply(conversationId, run, parentId, model, claim))
      .finally(() => this.release(conversationId));
    const turn = Promise.all([settled, reply]);
    this.open.add(turn);
    turn.finally(() => {
      this.open.delete(turn);
      this.notify();
    });
    // the usage log has the real cost once the payment settled
    void turn
      .then(([, saved]) => {
        const { requestId, sats, took } = run.getSnapshot();
        if (saved && took) {
          this.deps.times
            .record(saved._eventId, took, requestId)
            .catch((error) => console.warn("Could not record how a reply came", error));
        }
        if (saved && sats !== undefined) return this.deps.costs.set(saved._eventId, sats);
        if (saved && requestId) {
          return this.deps.costs.record(saved._eventId, requestId);
        }
      })
      .catch((error) =>
        console.warn("Could not record what a reply cost", error)
      );
    this.notify();
    return { run, reply, settled };
  }

  private transport(history: Message[], model: ChatModel): Transport {
    return async (callbacks, signal) => {
      // a picture is made from the question alone: its words and its pictures
      const asked = model.picture
        ? history.slice(-1)
        : [...instructed(this.deps.history.instructions()), ...history];
      const sent =
        model.images === false
          ? withoutImages(asked, callbacks.onWarning)
          : asked;
      const messages = await this.deps.attachments.forRequest(sent, signal);
      if (signal.aborted) return;
      checkAttachments(sent, messages, callbacks.onWarning);
      await this.deps.pay({ messages, model }, callbacks, signal);
    };
  }

  private async saveReply(
    conversationId: string,
    run: RequestRun,
    parentId: string,
    model: ChatModel,
    claim: AbortController
  ): Promise<StoredMessage | undefined> {
    const { message } = run.getSnapshot();
    if (!message) return undefined;
    try {
      // Stop ends a slow file upload; the copy on this device is kept
      const kept = await this.deps.attachments.forSave(message, claim.signal);
      const save = this.deps.history.save(conversationId, {
        ...kept,
        _prevId: parentId,
        _modelId: model.id,
      });
      // one that lands after the wait counts too
      save.then((saved) => run.saved(saved), () => {});
      return await saving(save);
    } catch (error) {
      run.notSaved(
        { ...message, _modelId: model.id },
        `The answer could not be saved: ${error instanceof Error ? error.message : String(error)}`
      );
      return undefined;
    }
  }

  // Claimed before the first await: a second Enter must never pay twice
  private claim(conversationId: string): AbortController {
    if (this.disposed) throw new Error("This account is no longer in use.");
    if (this.claims.has(conversationId)) {
      throw new Error("A reply is already in progress in this conversation.");
    }
    const claim = new AbortController();
    this.claims.set(conversationId, claim);
    this.mark(conversationId, true);
    this.notify();
    return claim;
  }

  private release(conversationId: string): void {
    this.claims.delete(conversationId);
    this.mark(conversationId, false);
    this.notify();
  }

  private mark(conversationId: string, open: boolean): void {
    this.holding.get(conversationId)?.();
    this.holding.delete(conversationId);
    try {
      if (!open) return this.deps.tab.removeItem(ASKING + conversationId);
      const turn = crypto.randomUUID();
      this.deps.tab.setItem(ASKING + conversationId, turn);
      let letGo = () => {};
      const held = new Promise<void>((done) => (letGo = done));
      void this.deps.locks?.request(askingLock(turn), () => held);
      this.holding.set(conversationId, letGo);
    } catch {
      // storage blocked: a page that goes away mid-turn is not known on the next load
    }
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }
}

/** A save, given up after SAVE_WAIT_MS. Stop does not end it: what was
 *  written is kept. It may still land later unless `giveUp` stops it; the
 *  turn is not held for it. */
function saving<T>(save: Promise<T>, giveUp?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      giveUp?.();
      reject(new Error("the signer did not answer"));
    }, SAVE_WAIT_MS);
    save.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** The parent of a new version at `depth`: the replaced message's own
 *  parent, or the message before it when the turn adds a new one. */
function parentAt(branch: StoredMessage[], depth: number): string {
  return branch[depth]?._prevId ?? branch[depth - 1]?._eventId ?? ROOT_ID;
}

const TEXT_ONLY =
  "This model reads text only. Remove the image or pick a model that sees images.";
const isImage = (part: { type: string }) => part.type === "image_url";
const hasImage = (content: Message["content"]) =>
  Array.isArray(content) && content.some(isImage);

/** A text-only model is never sent an image: the question's own image
 *  stops the turn, older ones are left out. */
function withoutImages(
  history: Message[],
  warn: (text: string) => void
): Message[] {
  const question = history.at(-1);
  if (question && hasImage(question.content)) throw new Error(TEXT_ONLY);
  if (!history.some((m) => hasImage(m.content))) return history;
  warn("This model reads text only, so earlier images were left out.");
  return history.map((m) =>
    Array.isArray(m.content)
      ? { ...m, content: m.content.filter((part) => !isImage(part)) }
      : m
  );
}

/** Nothing is paid for a question whose attachments are all missing. */
function checkAttachments(
  history: Message[],
  messages: ApiMessage[],
  warn: (text: string) => void
): void {
  const last = messages.at(-1);
  if (
    Array.isArray(history.at(-1)?.content) &&
    typeof last?.content === "string" &&
    !last.content.trim()
  ) {
    throw new Error(
      "This message's attachments could not be loaded, so it was not sent."
    );
  }
  if (mediaCount(messages) < mediaCount(history)) {
    warn("Some attachments could not be loaded and were left out.");
  }
}
