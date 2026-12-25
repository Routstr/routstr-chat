import { describe, expect, it, vi } from "vitest";
import { ReplyCosts, ReplyTimes } from "../costs";
import { memoryStorage } from "./fakes";

const price = (sats?: number) => vi.fn(async () => sats);

describe("ReplyCosts", () => {
  it("records a reply's cost from the usage log, by reply event id", async () => {
    const storage = memoryStorage();
    const lookup = price(3.2);
    const costs = new ReplyCosts(storage, "sats_spent_by_event:alice", lookup);

    await costs.record("reply-1", "req-1", 5_000);

    // looked up as far back as the request was sent: a slower model may have held the payment
    expect(lookup).toHaveBeenCalledWith("req-1", 5_000);
    expect(costs.getSnapshot()).toEqual({ "reply-1": 3.2 });
    expect(JSON.parse(storage.getItem("sats_spent_by_event:alice")!)).toEqual({
      "reply-1": 3.2,
    });
  });

  it("records nothing when the usage log has no entry", async () => {
    const costs = new ReplyCosts(
      memoryStorage(),
      "sats_spent_by_event:alice",
      price(undefined)
    );

    await costs.record("reply-1", "req-1");

    expect(costs.getSnapshot()).toStrictEqual({});
  });

  it("reads what is already stored for this account only", () => {
    const storage = memoryStorage();
    storage.setItem("sats_spent_by_event:alice", '{"e1":2}');
    storage.setItem("sats_spent_by_event:bob", '{"e2":5}');

    expect(
      new ReplyCosts(
        storage,
        "sats_spent_by_event:alice",
        price()
      ).getSnapshot()
    ).toEqual({ e1: 2 });
  });

  it("keeps another tab's costs when it writes its own", async () => {
    const storage = memoryStorage();
    const tabA = new ReplyCosts(storage, "sats_spent_by_event:alice", price(1));
    const tabB = new ReplyCosts(storage, "sats_spent_by_event:alice", price(2));

    await tabA.record("from-a", "r");
    await tabB.record("from-b", "r");

    expect(JSON.parse(storage.getItem("sats_spent_by_event:alice")!)).toEqual({
      "from-a": 1,
      "from-b": 2,
    });
  });

  it("tells the screen when a cost arrives", async () => {
    const costs = new ReplyCosts(
      memoryStorage(),
      "sats_spent_by_event:alice",
      price(1)
    );
    const listener = vi.fn();
    costs.subscribe(listener);

    await costs.record("reply-1", "req-1");

    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("ReplyTimes", () => {
  const took = { startedAt: 1000, firstAt: 2500, endedAt: 9000 };

  it("records when the node that answered got the request, from the SDK's request log", async () => {
    const sentAt = vi.fn(async () => 1800);
    const times = new ReplyTimes(memoryStorage(), "reply_times:alice", sentAt);

    await times.record("reply-1", took, "req-1");

    expect(sentAt).toHaveBeenCalledWith("req-1");
    expect(times.getSnapshot()).toEqual({
      "reply-1": { ...took, sentAt: 1800, requestId: "req-1" },
    });
  });

  it("keeps the times already shown as they are when a new reply's arrive", async () => {
    const times = new ReplyTimes(memoryStorage(), "reply_times:alice", async () => undefined);
    await times.record("reply-1", took, "req-1");
    const shown = times.getSnapshot()["reply-1"];

    await times.record("reply-2", took, "req-2");

    expect(times.getSnapshot()["reply-1"]).toBe(shown);
  });

  it("keeps the newest thousand replies, so this browser's storage stays small", async () => {
    const storage = memoryStorage();
    const times = new ReplyTimes(storage, "reply_times:alice", async () => undefined);
    for (let i = 0; i <= 1000; i++) await times.record(`reply-${i}`, took);

    const kept = JSON.parse(storage.getItem("reply_times:alice")!);
    expect(Object.keys(kept)).toHaveLength(1000);
    expect(kept["reply-0"]).toBeUndefined();
    expect(times.getSnapshot()["reply-1000"]).toBeDefined();
  });
});
