import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@/types/chat";
import { createAttachments } from "../attachments";
import type { StoredMessage } from "../ports";
import { ChatService } from "../service";
import {
  contents,
  FakeHistory,
  manualPay,
  passThroughAttachments,
} from "./fakes";

const model = { id: "m" };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let history: FakeHistory;
let provider: ReturnType<typeof manualPay>;
let attachments: ReturnType<typeof passThroughAttachments>;
let chat: ChatService;
let costs: { record: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn> };
let times: { record: ReturnType<typeof vi.fn> };

afterEach(() => vi.unstubAllGlobals());

const tabStorage = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};

beforeEach(() => {
  history = new FakeHistory();
  provider = manualPay();
  attachments = passThroughAttachments();
  costs = { record: vi.fn(async () => {}), set: vi.fn() };
  times = { record: vi.fn(async () => {}) };
  chat = new ChatService({
    history,
    attachments,
    pay: provider.pay,
    costs,
    times,
    tab: tabStorage(),
  });
});

async function exchange(question: string, answer: string) {
  const turn = await chat.send("c", question, model);
  await flush();
  provider.answer(answer);
  await turn.replies[0];
  await turn.settled;
}

describe("ChatService: saving before paying", () => {
  it("pays nothing when the question cannot be saved", async () => {
    history.failing = new Error("History is locked");

    await expect(chat.send("c", "hello", model)).rejects.toThrow(
      "History is locked"
    );

    expect(provider.pay).not.toHaveBeenCalled();
    expect(chat.asking("c")).toBe(false);
  });

  it("asks the provider only after the question is on disk", async () => {
    let onDisk = false;
    let onDiskWhenPaid: boolean | undefined;
    history.save.mockImplementationOnce(async (conversationId, message) => {
      await flush();
      onDisk = true;
      return { ...message, _eventId: `${conversationId}:q` };
    });
    provider.pay.mockImplementationOnce(() => {
      onDiskWhenPaid = onDisk;
      return [Promise.resolve()];
    });

    const turn = await chat.send("c", "hello", model);
    await turn.settled;

    expect(onDiskWhenPaid).toBe(true);
  });

  it("pays once for a double Enter", async () => {
    const first = chat.send("c", "hello", model);
    const second = chat.send("c", "hello", model);

    await expect(second).rejects.toThrow("already in progress");
    await first;
    await flush();
    expect(provider.pay).toHaveBeenCalledTimes(1);
    expect(history.saves).toHaveLength(1);
  });

  it("pays nothing when stopped while the question is being saved", async () => {
    const pending = chat.send("c", "hello", model);
    chat.stop("c");
    const turn = await pending;
    await turn.settled;

    expect(provider.pay).not.toHaveBeenCalled();
    expect(turn.runs[0].getSnapshot().phase).toBe("stopped");
    expect(await turn.replies[0]).toBeUndefined();
  });
});

describe("ChatService: a page that goes away mid-turn", () => {
  it("is known on the tab's next load, and only there, until a turn runs there again", async () => {
    const tab = tabStorage();
    const deps = { history, attachments, pay: provider.pay, costs, times, tab };
    const left = new ChatService(deps);
    await left.send("c", "hello", model);
    expect(left.cutOff("c")).toBe(false);

    chat = new ChatService(deps);
    expect(chat.cutOff("c")).toBe(true);
    expect(new ChatService({ ...deps, tab: tabStorage() }).cutOff("c")).toBe(false);
    await exchange("hello", "hi");
    expect(chat.cutOff("c")).toBe(false);
  });
});

describe("ChatService: a save that never finishes", () => {
  const never = () => new Promise<never>(() => {});

  it("gives up on a question's save after ten seconds, Stop or not, paying nothing", async () => {
    vi.useFakeTimers();
    try {
      history.save.mockImplementationOnce(never);
      const sending = chat.send("c", "hello", model);
      chat.stop("c");
      const failed = expect(sending).rejects.toThrow("the signer did not answer");
      await vi.advanceTimersByTimeAsync(10_000);
      await failed;
      expect(chat.asking("c")).toBe(false);
      expect(provider.pay).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on an answer's save after ten seconds and says so, until it lands", async () => {
    vi.useFakeTimers();
    try {
      const turn = await chat.send("c", "hello", model);
      await vi.advanceTimersByTimeAsync(0);
      let land = (_: StoredMessage) => {};
      history.save.mockImplementationOnce(() => new Promise((done) => (land = done)));
      provider.answer("hi");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await turn.replies[0]).toBeUndefined();
      expect(turn.runs[0].getSnapshot().unsaved).toMatch(/could not be saved: the signer did not answer/);
      expect(chat.asking("c")).toBe(false);
      const saved = { role: "assistant", content: "hi", _eventId: "late", _prevId: "q" };
      land(saved);
      await vi.advanceTimersByTimeAsync(0);
      expect(turn.runs[0].getSnapshot()).toMatchObject({ message: saved, unsaved: undefined });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ChatService: what the model is sent", () => {
  it("sends the branch on screen with the new question", async () => {
    await exchange("Q1", "A1");
    await chat.send("c", "Q2", model);
    await flush();

    expect(contents(provider.last.messages)).toEqual(["Q1", "A1", "Q2"]);
  });

  it("never sends an answer that was retried away", async () => {
    await exchange("Q1", "A1");

    const retry = await chat.retry("c", 1, model);
    await flush();
    expect(contents(provider.last.messages)).toEqual(["Q1"]);
    provider.answer("A1b");
    await retry.replies[0];
    expect(contents(history.branch("c"))).toEqual(["Q1", "A1b"]);

    await chat.send("c", "Q2", model);
    await flush();
    expect(contents(provider.last.messages)).toEqual(["Q1", "A1b", "Q2"]);
  });

  it("files a retried answer as a new version beside the old one", async () => {
    await exchange("Q1", "A1");
    const [question, old] = history.branch("c");

    const retry = await chat.retry("c", 1, model);
    await flush();
    provider.answer("A1b");
    const saved = await retry.replies[0];

    expect(saved?._prevId).toBe(question._eventId);
    expect(old._prevId).toBe(question._eventId);
  });

  it("keeps an edit a version of the old question when an old error note sits before it", async () => {
    history.seed("c", [
      { role: "user", content: "Q1" },
      { role: "system", content: "Uncaught Error: provider down" },
      { role: "user", content: "Q2" },
    ]);
    const old = history.branch("c")[1];

    const turn = await chat.edit("c", 1, "Q2b", model);
    await flush();

    expect(history.saves[0].message._prevId).toBe(old._prevId);
    expect(contents(provider.last.messages)).toEqual(["Q1", "Q2b"]);
    expect(turn.runs[0].getSnapshot().phase).not.toBe("failed");
  });

  it("sends an edited question without anything after it", async () => {
    await exchange("Q1", "A1");
    await exchange("Q2", "A2");

    await chat.edit("c", 2, "Q2b", model);
    await flush();

    expect(contents(provider.last.messages)).toEqual(["Q1", "A1", "Q2b"]);
    expect(contents(history.branch("c"))).toEqual(["Q1", "A1", "Q2b"]);
  });

  it("answers a question whose answer failed, without a second copy of it", async () => {
    const turn = await chat.send("c", "Q1", model);
    await flush();
    provider.last.callbacks.onMessageAppend({
      role: "system",
      content: "Uncaught Error: provider down",
    });
    provider.last.settle();
    await turn.replies[0];

    await chat.retry("c", 1, model);
    await flush();

    expect(contents(provider.last.messages)).toEqual(["Q1"]);
  });

  it("never sends a text-only model an image, nor keeps a question it cannot answer", async () => {
    const image = [
      { type: "text" as const, text: "what is this" },
      { type: "image_url" as const, image_url: { url: "data:x" } },
    ];
    await expect(
      chat.send("c", image, { id: "m", images: false })
    ).rejects.toThrow("reads text only");
    expect(history.save).not.toHaveBeenCalled();
    expect(chat.asking("c")).toBe(false);

    // asked earlier, then retried on a text-only model
    const first = await chat.send("c", image, model);
    await flush();
    provider.answer("a cat");
    await first.replies[0];
    const retried = await chat.retry("c", 1, { id: "m", images: false });
    await retried.replies[0];

    expect(provider.pay).toHaveBeenCalledTimes(1);
    expect(retried.runs[0].getSnapshot()).toMatchObject({
      phase: "failed",
      error: expect.stringContaining("reads text only"),
    });
  });

  it("leaves earlier images out for a text-only model, and says so", async () => {
    const image = [
      { type: "text" as const, text: "look" },
      { type: "image_url" as const, image_url: { url: "data:x" } },
    ];
    const first = await chat.send("c", image, model);
    await flush();
    provider.answer("a cat");
    await first.replies[0];

    const turn = await chat.send("c", "and now?", { id: "m", images: false });
    await flush();

    expect(provider.last.messages[0].content).toEqual([
      { type: "text", text: "look" },
    ]);
    expect(turn.runs[0].getSnapshot().warning).toContain("left out");
  });

  it("makes a picture from the question alone, never loading or warning of earlier pictures", async () => {
    const drawn = [{ type: "image_url" as const, image_url: { url: "data:image/png;base64,AA" } }];
    const first = await chat.send("c", "a cat", model);
    await flush();
    provider.last.callbacks.onMessageAppend({ role: "assistant", content: drawn });
    provider.last.settle();
    await first.replies[0];

    const painter = { id: "p", images: false, picture: { n: 1 } };
    const turn = await chat.send("c", "now in snow", painter);
    await flush();

    expect(contents(provider.last.messages)).toEqual(["now in snow"]);
    expect(turn.runs[0].getSnapshot().warning).toBeUndefined();
  });

  it("tells a chat model the person's instructions first, on a retry too, and a picture model never", async () => {
    history.told = "Answer like a pirate.";
    await exchange("Q1", "A1");
    expect(provider.last.messages[0]).toEqual({ role: "system", content: "Answer like a pirate." });

    history.told = "Be brief.";
    const retry = await chat.retry("c", 1, model);
    await flush();
    expect(provider.last.messages).toEqual([
      { role: "system", content: "Be brief." },
      { role: "user", content: "Q1" },
    ]);
    provider.answer("A1b");
    await retry.replies[0];

    await chat.send("c", "a ship", { id: "p", picture: { n: 1 } });
    await flush();
    expect(provider.last.messages).toEqual([{ role: "user", content: "a ship" }]);
  });

  it("says so when some attachments could not be loaded", async () => {
    vi.mocked(attachments.forRequest).mockResolvedValueOnce([
      { role: "user", content: [{ type: "text", text: "two files" }] },
    ]);
    const files = [
      { type: "text" as const, text: "two files" },
      { type: "file" as const, file: { url: "", storageId: "kept" } },
    ];

    const turn = await chat.send("c", files, model);
    await flush();

    expect(provider.pay).toHaveBeenCalledTimes(1);
    expect(turn.runs[0].getSnapshot().warning).toContain("left out");
  });

  it("saves a question without its inline files, and still sends them as attached", async () => {
    const kept = [
      { type: "image_url" as const, image_url: { url: "", storageId: "kept" } },
    ];
    vi.mocked(attachments.forSave).mockImplementationOnce(async (message) => ({
      ...message,
      content: kept,
    }));
    const image = [
      {
        type: "image_url" as const,
        image_url: { url: "data:image/png;base64,AA", storageId: "kept" },
      },
    ];

    await chat.send("c", image, model);
    await flush();

    expect(history.saves[0].message.content).toEqual(kept);
    const [sent] = vi.mocked(attachments.forRequest).mock.calls[0];
    expect(sent.at(-1)?.content).toEqual(image);
  });

  it("pays nothing and warns of nothing when stopped while files load", async () => {
    let loaded!: () => void;
    vi.mocked(attachments.forRequest).mockImplementationOnce(
      (history) =>
        new Promise((resolve) => {
          loaded = () =>
            resolve(history.map(({ role }) => ({ role, content: "" })));
        })
    );
    const turn = await chat.send("c", [{ type: "text", text: "see" }], model);
    await flush();

    chat.stop("c");
    loaded();
    await turn.settled;

    expect(provider.pay).not.toHaveBeenCalled();
    expect(turn.runs[0].getSnapshot()).toMatchObject({ phase: "stopped" });
    expect(turn.runs[0].getSnapshot().warning).toBeUndefined();
  });

  it("pays nothing when the question's attachments cannot be loaded", async () => {
    vi.mocked(attachments.forRequest).mockResolvedValueOnce([
      { role: "user", content: "" },
    ]);
    const file = [
      { type: "file" as const, file: { url: "", storageId: "gone" } },
    ];

    const turn = await chat.send("c", file, model);
    await turn.settled;

    expect(provider.pay).not.toHaveBeenCalled();
    expect(turn.runs[0].getSnapshot().error).toContain("could not be loaded");
  });
});

describe("ChatService: what a reply keeps", () => {
  it("saves a text-only reply's reasoning, sources and notes", async () => {
    chat = new ChatService({
      history,
      attachments: createAttachments({
        load: vi.fn(async () => undefined),
        store: vi.fn(async () => ({})),
        fromLink: vi.fn(async () => undefined),
      }),
      pay: provider.pay,
      costs,
      times,
      tab: tabStorage(),
    });
    const sourced = [
      {
        type: "text" as const,
        text: "See [1].",
        citations: ["https://a.example"],
        annotations: [
          {
            type: "url_citation" as const,
            start_index: 4,
            end_index: 7,
            url: "https://a.example",
            title: "A",
          },
        ],
      },
    ];

    // SDK 0.4.9 hands a text-only reply over as a bare string
    let turn = await chat.send("c", "why?", model);
    await flush();
    provider.last.callbacks.onThinkingUpdate("Weighing BDHKE.");
    provider.answer("Because.");
    await turn.replies[0];
    // a fixed SDK hands its sources over in the text part
    turn = await chat.send("c", "source?", model);
    await flush();
    provider.last.callbacks.onMessageAppend({
      role: "assistant",
      content: sourced,
    });
    provider.last.settle();
    await turn.replies[0];

    const replies = history.saves.filter((s) => s.message.role === "assistant");
    expect(replies.map((s) => s.message.content)).toEqual([
      [{ type: "text", text: "Because.", thinking: "Weighing BDHKE." }],
      sourced,
    ]);
  });
});

describe("ChatService: files", () => {
  const IMAGE = "data:image/png;base64,iVBORw0KGgo=";

  it("keeps no file bytes in history or in the finished run", async () => {
    const files = {
      load: vi.fn(async () => IMAGE),
      store: vi.fn(async () => ({ storageId: "kept" })),
      fromLink: vi.fn(async () => undefined),
    };
    chat = new ChatService({
      history,
      attachments: createAttachments(files),
      pay: provider.pay,
      costs,
      times,
      tab: tabStorage(),
    });
    const question = [
      { type: "text" as const, text: "draw it again" },
      { type: "image_url" as const, image_url: { url: IMAGE, storageId: "q" } },
    ];

    const turn = await chat.send("c", question, model);
    await flush();
    provider.last.callbacks.onMessageAppend({
      role: "assistant",
      content: [{ type: "image_url", image_url: { url: IMAGE } }],
    });
    provider.last.settle();
    await turn.replies[0];

    expect(JSON.stringify(history.saves)).not.toContain("data:");
    expect(JSON.stringify(turn.runs[0].getSnapshot())).not.toContain("data:");
  });

  // a save that waits on a file server until Stop
  const slowUntilStopped = (message: Message, signal: AbortSignal) =>
    new Promise<Message>((resolve) =>
      signal.addEventListener("abort", () => resolve(message))
    );

  it("saves the answer at once when Stop ends a slow upload", async () => {
    vi.mocked(attachments.forSave)
      .mockImplementationOnce(async (message) => message)
      .mockImplementationOnce(slowUntilStopped);
    const turn = await chat.send("c", "draw a cat", model);
    await flush();
    provider.answer("a cat");
    await flush();
    expect(chat.asking("c")).toBe(true);

    chat.stop("c");

    expect(await turn.replies[0]).toMatchObject({ content: "a cat" });
    expect(chat.asking("c")).toBe(false);
  });

  it("pays nothing when Stop ends a slow upload of the question", async () => {
    vi.mocked(attachments.forSave).mockImplementationOnce(slowUntilStopped);
    const asking = chat.send("c", "draw a cat", model);
    await flush();

    chat.stop("c");
    const turn = await asking;
    await Promise.all([turn.replies[0], turn.settled]);

    expect(history.saves).toHaveLength(1);
    expect(provider.pay).not.toHaveBeenCalled();
    expect(chat.asking("c")).toBe(false);
  });
});

describe("ChatService: answer and payment are separate", () => {
  it("saves the answer while the payment is still settling", async () => {
    const turn = await chat.send("c", "Q1", model);
    await flush();
    provider.last.callbacks.onMessageAppend({
      role: "assistant",
      content: "A1",
    });

    const saved = await turn.replies[0];

    expect(saved?.content).toBe("A1");
    expect(chat.busy()).toBe(true);
    expect(chat.asking("c")).toBe(false);
    provider.last.settle();
    await turn.settled;
    await flush();
    expect(chat.busy()).toBe(false);
  });

  it("finishes paying when the answer cannot be saved", async () => {
    const turn = await chat.send("c", "Q1", model);
    await flush();
    history.failing = new Error("signer refused");
    provider.answer("A1");

    expect(await turn.replies[0]).toBeUndefined();
    await turn.settled;
    expect(turn.runs[0].getSnapshot().unsaved).toContain("signer refused");
    expect(chat.asking("c")).toBe(false);
  });

  it("keeps the answer when the payment cannot finish", async () => {
    const turn = await chat.send("c", "Q1", model);
    await flush();
    provider.last.callbacks.onMessageAppend({
      role: "assistant",
      content: "A1",
    });
    provider.last.fail(new Error("disk full"));

    expect((await turn.replies[0])?.content).toBe("A1");
    await turn.settled;
    expect(turn.runs[0].getSnapshot().warning).toContain("disk full");
  });

  it("keeps what arrived before Stop", async () => {
    const turn = await chat.send("c", "Q1", model);
    await flush();
    provider.last.callbacks.onStreamingUpdate("half an");

    chat.stop("c");

    expect(await turn.replies[0]).toMatchObject({ content: "half an", _ended: "stopped" });
    expect(provider.last.signal.aborted).toBe(true);
  });

  it("keeps the words before an error, said to have broken off, and no error", async () => {
    const turn = await chat.send("c", "Q1", model);
    await flush();
    provider.last.callbacks.onStreamingUpdate("The answer is ");
    provider.last.callbacks.onMessageAppend({
      role: "system",
      content: "Uncaught Error: Insufficient balance",
    });
    provider.last.settle();

    expect(await turn.replies[0]).toMatchObject({ content: "The answer is ", _ended: "cut" });
    expect(history.saves.map((s) => s.message.content)).toEqual(["Q1", "The answer is "]);
    expect(turn.runs[0].getSnapshot().error).toContain("Insufficient balance");
  });

  it("saves nothing for a failure before any words", async () => {
    const turn = await chat.send("c", "Q1", model);
    await flush();
    provider.last.callbacks.onStreamingUpdate("\n\n");
    provider.last.callbacks.onMessageAppend({ role: "system", content: "Uncaught Error: no" });
    provider.last.settle();

    expect(await turn.replies[0]).toBeUndefined();
    expect(history.saves).toHaveLength(1);
  });
});

describe("ChatService: what a reply cost", () => {
  it("records the cost by reply event id once the payment settled", async () => {
    const turn = await chat.send("c", "Q1", { id: "m1" });
    await flush();
    provider.last.callbacks.onMessageAppend({
      role: "assistant",
      content: "A1",
    });
    const saved = await turn.replies[0];
    expect(costs.record).not.toHaveBeenCalled();

    provider.last.callbacks.onRequestId?.("req-7");
    provider.last.settle();
    await turn.settled;
    await flush();

    expect(costs.record).toHaveBeenCalledWith(saved!._eventId, "req-7", expect.any(Number));
    expect(times.record).toHaveBeenCalledWith(
      saved!._eventId,
      expect.objectContaining({ endedAt: expect.any(Number) }),
      "req-7"
    );
  });

  it("records nothing for a turn without a saved answer", async () => {
    const warn = vi.spyOn(console, "warn");
    const turn = await chat.send("c", "Q1", model);
    await flush();
    provider.last.callbacks.onRequestId?.("req-7");
    provider.last.callbacks.onMessageAppend({
      role: "system",
      content: "Uncaught Error: down",
    });
    provider.last.settle();
    await turn.settled;
    await flush();

    expect(costs.record).not.toHaveBeenCalled();
    expect(times.record).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("ChatService: several models at once", () => {
  const other = { id: "o" };

  it("pays every model in one call, files each answer as a version of the question, and goes on from the first", async () => {
    history.told = "Be brief.";
    const turn = await chat.send("c", "Q1", model, other);
    await flush();

    expect(provider.pay).toHaveBeenCalledTimes(1);
    expect(provider.pay.mock.calls[0][0].map((r) => r.model.id)).toEqual(["m", "o"]);
    expect(provider.calls.map((c) => c.messages[0])).toEqual([0, 1].map(() => ({ role: "system", content: "Be brief." })));
    provider.calls[0].callbacks.onMessageAppend({ role: "assistant", content: "from m" });
    provider.calls[0].callbacks.onRequestId?.("req-m");
    provider.calls[0].settle();
    await turn.replies[0];
    // one answer is in, the other is still coming: the conversation stays held
    expect(chat.asking("c")).toBe(true);
    provider.calls[1].callbacks.onMessageAppend({ role: "assistant", content: "from o" });
    provider.calls[1].callbacks.onRequestId?.("req-o");
    provider.calls[1].settle();
    const [mine, theirs] = await Promise.all(turn.replies);

    expect(chat.asking("c")).toBe(false);
    const question = history.saves[0];
    expect(question.message.role).toBe("user");
    expect([mine?._modelId, theirs?._modelId]).toEqual(["m", "o"]);
    expect(mine?._prevId).toBe(theirs?._prevId);
    expect(contents(provider.calls[0].messages)).toEqual(contents(provider.calls[1].messages));
    expect(history.branch("c").at(-1)?._eventId).toBe(mine?._eventId);
    // each answer has its own cost and its own times
    await flush();
    const ids = [[mine?._eventId, "req-m"], [theirs?._eventId, "req-o"]];
    expect(costs.record.mock.calls.map(([reply, request]) => [reply, request])).toEqual(ids);
    expect(times.record.mock.calls.map(([reply, , request]) => [reply, request])).toEqual(ids);
  });

  it("keeps the words of a model that breaks off, and goes on from a whole answer", async () => {
    const turn = await chat.send("c", "Q1", model, other);
    await flush();
    provider.calls[0].callbacks.onStreamingUpdate("half");
    provider.calls[1].callbacks.onMessageAppend({ role: "assistant", content: "from o" });
    provider.calls[1].settle();
    await turn.replies[1];
    provider.calls[0].fail(new Error("network error"));
    const [half, whole] = await Promise.all(turn.replies);

    expect(half).toMatchObject({ content: "half", _ended: "cut", _modelId: "m" });
    expect(history.branch("c").at(-1)?._eventId).toBe(whole?._eventId);
  });

  it("goes on from the answer that was whole when Stop ended the others", async () => {
    const turn = await chat.send("c", "Q1", model, other);
    await flush();
    provider.calls[0].callbacks.onStreamingUpdate("half");
    provider.calls[1].callbacks.onMessageAppend({ role: "assistant", content: "from o" });
    provider.calls[1].settle();
    await turn.replies[1];
    chat.stop("c");
    provider.calls[0].settle();
    await Promise.all(turn.replies);

    expect(history.branch("c").at(-1)?.content).toBe("from o");
  });

  it("keeps the other answers when one model fails", async () => {
    const turn = await chat.send("c", "Q1", model, other);
    await flush();
    provider.calls[0].fail(new Error("Insufficient balance"));
    provider.calls[1].callbacks.onMessageAppend({ role: "assistant", content: "from o" });
    provider.calls[1].settle();
    const [failed, answered] = await Promise.all(turn.replies);

    expect(failed).toBeUndefined();
    expect(turn.runs[0].getSnapshot().error).toContain("Insufficient balance");
    expect(answered?.content).toBe("from o");
  });

  it("goes on from the answer that came when another model's provider refused, asked again too", async () => {
    const refusal = { role: "assistant" as const, content: "Your request was denied due to content filtering." };
    const turn = await chat.send("c", "Q1", model, other);
    await flush();
    provider.calls[0].callbacks.onMessageAppend(refusal);
    provider.calls[0].settle();
    provider.calls[1].callbacks.onMessageAppend({ role: "assistant", content: "from o" });
    provider.calls[1].settle();
    await Promise.all(turn.replies);
    const quoting = { role: "assistant" as const, content: "It means: denied due to content filtering." };
    const answers = [refusal, quoting, refusal];
    for (const [i, answer] of answers.entries()) {
      const again = await chat.retry("c", 1, model);
      await flush();
      provider.calls[2 + i].callbacks.onMessageAppend(answer);
      provider.calls[2 + i].settle();

      expect((await again.replies[0])?.content).toBe(answer === refusal ? undefined : quoting.content);
      expect(history.branch("c").at(-1)?.content).toBe(i ? quoting.content : "from o");
    }
  });

  it("keeps a refusal that is the only answer, never as a whole one, and the words before one", async () => {
    const refusal = { role: "assistant" as const, content: "Your request was denied due to content filtering." };
    const turn = await chat.send("c", "Q1", model);
    await flush();
    provider.calls[0].callbacks.onThinkingUpdate("some reasoning");
    provider.calls[0].callbacks.onMessageAppend(refusal);
    provider.calls[0].settle();
    await turn.replies[0];
    const switched = await chat.retry("c", 1, other);
    await flush();
    provider.calls[1].callbacks.onMessageAppend(refusal);
    provider.calls[1].settle();

    expect(await turn.replies[0]).toMatchObject({ ...refusal, _ended: "cut" });
    expect(await switched.replies[0]).toMatchObject({ ...refusal, _ended: "cut" });

    const midway = await chat.retry("c", 1, model);
    await flush();
    provider.calls[2].callbacks.onStreamingUpdate("some words");
    provider.calls[2].callbacks.onMessageAppend(refusal);
    provider.calls[2].settle();

    expect(await midway.replies[0]).toMatchObject({ content: "some words", _ended: "cut" });
    expect(midway.runs[0].getSnapshot().error).toBe(refusal.content);

    const again = await chat.retry("c", 1, model);
    await flush();
    provider.calls[3].callbacks.onMessageAppend(refusal);
    provider.calls[3].settle();

    expect(await again.replies[0]).toBeUndefined();
    expect(history.branch("c").at(-1)?.content).toBe("some words");
  });

  it("stops every model at Stop, keeping what arrived", async () => {
    const turn = await chat.send("c", "Q1", model, other);
    await flush();
    provider.calls[0].callbacks.onStreamingUpdate("half");
    await flush();
    chat.stop("c");
    provider.calls.forEach((call) => call.settle());
    const replies = await Promise.all(turn.replies);

    expect(provider.calls.every((call) => call.signal.aborted)).toBe(true);
    expect(replies.map((r) => r?.content)).toEqual(["half", undefined]);
  });
});

describe("ChatService: which chat is answering", () => {
  it("is the one asked last, until its answer is saved, then the one before", async () => {
    expect(chat.answering()).toBeNull();
    const first = await chat.send("a", "one", model);
    const second = await chat.send("b", "two", model);
    await flush();
    expect(chat.answering()).toBe("b");

    provider.answer("done");
    await second.replies[0];
    expect(chat.answering()).toBe("a");

    provider.calls[0].callbacks.onMessageAppend({ role: "assistant", content: "x" });
    provider.calls[0].settle();
    await first.replies[0];
    expect(chat.answering()).toBeNull();
  });
});

describe("ChatService: watching a conversation", () => {
  it("follows each new run of the conversation, and only its own", async () => {
    vi.stubGlobal("requestAnimationFrame", (flush: () => void) => flush());
    const listener = vi.fn();
    const unwatch = chat.watch("c", listener);

    const first = await chat.send("c", "Q1", model);
    expect(listener).toHaveBeenCalled();
    await flush();
    listener.mockClear();
    provider.last.callbacks.onStreamingUpdate("A");
    expect(listener).toHaveBeenCalled();
    provider.answer("A1");
    await first.replies[0];

    listener.mockClear();
    await chat.send("other", "Q", model);
    await flush();
    provider.last.callbacks.onStreamingUpdate("not mine");
    expect(listener).not.toHaveBeenCalled();

    await chat.send("c", "Q2", model);
    await flush();
    listener.mockClear();
    provider.last.callbacks.onStreamingUpdate("B");
    expect(listener).toHaveBeenCalled();

    unwatch();
    listener.mockClear();
    provider.last.callbacks.onStreamingUpdate("B more");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("ChatService: account lifetime", () => {
  it("starts nothing after it is disposed", async () => {
    chat.dispose();

    await expect(chat.send("c", "hello", model)).rejects.toThrow("no longer");
    await expect(chat.retry("c", 0, model)).rejects.toThrow("no longer");
    expect(history.save).not.toHaveBeenCalled();
  });

  it("stops every reply and waits until each is saved and paid", async () => {
    const a = await chat.send("a", "Qa", model);
    const b = await chat.send("b", "Qb", model);
    await flush();
    provider.calls[0].callbacks.onStreamingUpdate("partial a");

    let done = false;
    const stopped = chat.stopAll().then(() => (done = true));
    await flush();
    expect(done).toBe(false);
    provider.calls.forEach((call) => call.settle());
    await stopped;

    expect((await a.replies[0])?.content).toBe("partial a");
    expect(await b.replies[0]).toBeUndefined();
    expect(chat.busy()).toBe(false);
  });

  it("runs turns of different conversations side by side", async () => {
    await chat.send("a", "Qa", model);
    await chat.send("b", "Qb", model);
    await flush();

    expect(provider.pay).toHaveBeenCalledTimes(2);
    expect(chat.asking("a") && chat.asking("b")).toBe(true);
  });
});
