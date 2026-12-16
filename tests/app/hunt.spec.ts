// Money bugs hunted the way a person would cause them, on the real app, the kit's real core
// and mints. Every check ends on the mint's answer: what the wallet shows must be money.
import type { BrowserContext, Page } from "@playwright/test";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { expect, test } from "./fixtures";
import { v2 } from "./drivers/v2";
import { seedAccounts, seedKitProvider } from "./seed";
import { PROVIDER_ALIAS } from "../kit/net";
import type { KitClient } from "../kit/client";
import { ProviderManager } from "@routstr/sdk";
import { topUpFor } from "../../features/payments/view";
import type { Model } from "../../types/models";

const newKey = () => nip19.nsecEncode(generateSecretKey());
// each paid reply costs well under a sat: core charges at most one per reply
const TINY = "[kit:usage=10,10]";

/** A browser that used to pay each reply with a separate token. */
const legacyPaymentChoice = (context: BrowserContext) =>
  context.addInitScript(() =>
    localStorage.setItem("spendMode", JSON.stringify("x-cashu"))
  );

/** Opens the app on a seeded account (seedAccounts first) with `sats` from the kit mint. */
async function funded(
  page: Page,
  kit: KitClient,
  appUrl: string,
  sats: number
) {
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.receive(page, await kit.mintToken(sats));
  await v2.useMint(page, kit.env.mintUrl);
}

/**
 * After Return in the wallet, `start` less at most a sat per paid reply is in the wallet, the
 * same after a reload, and all of it redeems at the mint. Returns it.
 */
async function addsUp(
  page: Page,
  kit: KitClient,
  start: number,
  replies: number
): Promise<number> {
  await expect
    .poll(
      async () => {
        await v2.returnCredit(page);
        return v2.balance(page);
      },
      { timeout: 60_000 }
    )
    .toBeGreaterThanOrEqual(start - replies);
  const left = await v2.balance(page);
  expect(left).toBeLessThanOrEqual(start);
  await page.reload();
  await v2.ready(page);
  await expect
    .poll(() => v2.balance(page).catch(() => -1), { timeout: 30_000 })
    .toBe(left);
  await v2.useMint(page, kit.env.mintUrl);
  expect(await kit.redeem(await v2.makeToken(page, left))).toBe(left);
  return left;
}

for (const profile of ["fresh browser", "old per-request preference"] as const)
  test(`send, stop, try again and edit: the sats add up after Return and a reload (${profile})`, async ({
    page,
    context,
    kit,
    appUrl,
  }) => {
    if (profile === "old per-request preference") await legacyPaymentChoice(context);
    await seedAccounts(context, [newKey()]);
    await funded(page, kit, appUrl, 300);

    await v2.send(page, `${TINY} one`);
    await v2.waitReplyText(page, "Echo: one");
    await v2.waitIdle(page);

    // stopped while the provider is still working on it, then asked again
    await v2.send(page, `[kit:slow=4000] ${TINY} two`);
    await v2.stop(page);
    await v2.waitIdle(page);
    await page.getByRole("button", { name: "Try again" }).last().click();
    await v2.waitReplyText(page, "Echo: two");
    await v2.waitIdle(page);

    // the first message edited and sent again: a new version, paid again
    const mine = page.locator("article.rd-me").first();
    await mine.hover();
    await mine.getByRole("button", { name: "Edit", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Edit your message" })
      .fill(`${TINY} one again`);
    await page
      .locator(".rd-edit")
      .getByRole("button", { name: "Send" })
      .click();
    await v2.waitReplyText(page, "Echo: one again");
    await v2.waitIdle(page);

    // four requests reached the provider (the stopped one too)
    await addsUp(page, kit, 300, 4);
  });

for (const profile of ["fresh browser", "old per-request preference"] as const)
  test(`a reload in the middle of a reply loses no sats (${profile})`, async ({
    page,
    context,
    kit,
    appUrl,
  }) => {
    if (profile === "old per-request preference") await legacyPaymentChoice(context);
    await seedAccounts(context, [newKey()]);
    await funded(page, kit, appUrl, 300);
    const before = (await kit.upstream.requests()).length;
    await v2.send(page, `[kit:slow=4000] ${TINY} cut short`);
    // paid and on its way to the provider
    await expect
      .poll(async () => (await kit.upstream.requests()).length, {
        timeout: 30_000,
      })
      .toBeGreaterThan(before);
    await page.reload();
    await v2.ready(page);
    // whatever the reply was paid with comes back, less a sat at most
    await addsUp(page, kit, 300, 1);
  });

test("a reply running while you switch accounts pays from the account that sent it", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  const [a, b] = [newKey(), newKey()];
  await seedAccounts(context, [a, b]);
  // B holds 50 of its own first
  await v2.open(page, appUrl);
  await v2.switchAccount(page);
  await v2.receive(page, await kit.mintToken(50));
  await v2.switchAccount(page);
  await funded(page, kit, appUrl, 300);

  await v2.send(page, `[kit:slow=4000] ${TINY} from A`);
  await v2.switchAccount(page); // to B, mid-reply
  // B's own money never moves, while A's reply runs and after
  for (let i = 0; i < 8; i++) {
    expect(await v2.balance(page).catch(() => 50)).toBe(50);
    await page.waitForTimeout(500);
  }
  await v2.useMint(page, kit.env.mintUrl);
  expect(await kit.redeem(await v2.makeToken(page, 50))).toBe(50);

  // back on A: its reply was paid from A, and A's sats add up
  await v2.switchAccount(page);
  await addsUp(page, kit, 300, 1);
});

test("two tabs on one account agree on the balance after one of them sends", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await funded(page, kit, appUrl, 300);
  const other = await context.newPage();
  await v2.open(other, appUrl);
  await expect
    .poll(() => v2.balance(other).catch(() => -1), { timeout: 30_000 })
    .toBe(300);

  await v2.send(page, `${TINY} from the first tab`);
  await v2.waitReplyText(page, "Echo: from the first tab");
  await v2.waitIdle(page);
  // settled in the first tab: the credit is back, a sat at most is gone
  await expect
    .poll(
      async () => {
        await v2.returnCredit(page);
        return v2.balance(page);
      },
      { timeout: 60_000 }
    )
    .toBeGreaterThanOrEqual(299);
  const here = await v2.balance(page);

  // the other tab, reloaded, shows the same
  await other.reload();
  await v2.ready(other);
  await expect
    .poll(() => v2.balance(other).catch(() => -1), { timeout: 30_000 })
    .toBe(here);
  await addsUp(other, kit, 300, 1);
});

// the first top-up lands at a mint the provider about to be paid takes (the kit's core takes
// only the kit mint), so the held message can pay from it: with a model chosen, and with
// nothing chosen, where the app's own pick is made for the sats about to land
for (const chosen of [true, false])
test(`first run${chosen ? "" : ", nothing chosen"}: 100 sats by Lightning, then the held message sends`, async ({
  page,
  kit,
  appUrl,
}) => {
  await v2.open(page, appUrl);
  if (chosen) await seedKitProvider(page, kit.coreUrl, "kit-cheap");

  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill(`${TINY} my first message`);
  await page
    .getByRole("main")
    .getByRole("button", { name: "Send", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Try 100 sats" })
  ).toBeVisible();
  // Lightning, 100: the kit's FakeWallet pays the invoice at once
  await page.getByRole("radio", { name: "Lightning" }).click();
  await page.locator('.pa-amt[data-n="100"]').click();

  // the sats land and the held message goes, once
  await v2.waitReplyText(page, "Echo: my first message");
  await v2.waitIdle(page);
  await expect(page.locator("article.rd-me")).toHaveCount(1);

  // and the 100 less the reply is money, at the kit mint
  await expect
    .poll(
      async () => {
        await v2.returnCredit(page);
        return v2.balance(page);
      },
      { timeout: 60_000 }
    )
    .toBeGreaterThanOrEqual(99);
  const left = await v2.balance(page);
  expect(await kit.redeem(await v2.makeToken(page, left))).toBe(left);
});

// paying in a wallet app can reload the tab on a phone: the held message comes back and still
// sends by itself, once
test("a held message outlives a reload of the tab and sends once the sats land", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await funded(page, kit, appUrl, 1);
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill(`${TINY} held over a reload`);
  await page.getByRole("main").getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".pa-view").first()).toBeVisible();

  await page.reload();
  await v2.ready(page);
  await expect(composer).toHaveValue(`${TINY} held over a reload`);
  await v2.receive(page, await kit.mintToken(100));
  await v2.waitReplyText(page, "Echo: held over a reload");
  await v2.waitIdle(page);
  await expect(page.locator("article.rd-me")).toHaveCount(1);
});

// a copy of a tab (the browser copies its sessionStorage) keeps a held message's words, but only
// the tab that held it sends it: one message, paid once
test("a copied tab keeps a held message's words but never sends it a second time", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await funded(page, kit, appUrl, 1);
  const composer = (p: Page) => p.getByRole("textbox", { name: "Message" });
  await composer(page).fill(`${TINY} held once`);
  await page.getByRole("main").getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".pa-view").first()).toBeVisible();

  const draft = await page.evaluate(() => sessionStorage.getItem("draft"));
  const copy = await context.newPage();
  await copy.addInitScript((d) => {
    if (d && !sessionStorage.getItem("draft")) sessionStorage.setItem("draft", d);
  }, draft);
  await v2.open(copy, appUrl);
  await expect(composer(copy)).toHaveValue(`${TINY} held once`);

  await v2.receive(copy, await kit.mintToken(100));
  await v2.waitReplyText(page, "Echo: held once");
  await copy.waitForTimeout(5_000);
  // the copy never sent it: its words are still in its box
  await expect(composer(copy)).toHaveValue(`${TINY} held once`);
});

// a message held for sats belongs to the chat it was written in: another chat opened before the
// sats land is never sent it, and nothing is paid for it
test("a held message is never sent into another chat opened before the sats land", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await funded(page, kit, appUrl, 100);
  await v2.send(page, `${TINY} the first chat`);
  await v2.waitReplyText(page, "Echo: the first chat");
  await v2.waitIdle(page);
  // the wallet emptied, so the next message waits for sats
  await v2.returnCredit(page);
  await v2.makeToken(page, await v2.balance(page));

  const rail = page.getByRole("complementary", { name: "Chats and wallet" });
  await rail.getByRole("button", { name: /^New chat/ }).click();
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill(`${TINY} held in a new chat`);
  await page.getByRole("main").getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".pa-view").first()).toBeVisible();

  await page.getByRole("navigation", { name: "Chats" }).locator(".sb-row", { hasText: "the first chat" }).locator(".sb-go").click();
  const asked = (await kit.upstream.requests()).length;
  await v2.receive(page, await kit.mintToken(100));
  await page.waitForTimeout(5_000);
  expect((await kit.upstream.requests()).length).toBe(asked);
  await expect(page.locator("article.rd-me")).toHaveCount(1);
  await expect(composer).toHaveValue(`${TINY} held in a new chat`);
});

// on a phone the pay card lets you change the amount while the mint still makes the invoice: the
// invoice asked first and made last never takes the newer one's place, and its sats landing never
// say the newer amount was received (nor send the held message on it); refused last, its error
// never stands over the newer one
for (const late of ["made", "refused"] as const)
test(`an invoice asked before a newer one never shows, or counts as received, in its place (${late} last)`, async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await funded(page, kit, appUrl, 1);
  await page.setViewportSize({ width: 390, height: 844 });
  const quotes = `${kit.env.mintUrl.replace(/\/$/, "")}/v1/mint/quote/bolt11`;
  // the mint answers for the first invoice only when let go; the kit pays every invoice at once,
  // so the newer one is told unpaid, as a real one is until someone pays it
  let letGo = () => {};
  const held = new Promise<void>((go) => (letGo = go));
  const made: string[] = [];
  await page.route(quotes, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    made.push(body.quote);
    if (made.length === 1) await held;
    if (made.length > 1 && made[0] === body.quote && late === "refused")
      return route.fulfill({ status: 400, json: { detail: "Refused", code: 20000 } });
    await route.fulfill({ response, json: body });
  });
  await page.route(`${quotes}/*`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: body.quote === made[1] ? { ...body, state: "UNPAID" } : body });
  });

  await page.getByRole("textbox", { name: "Message" }).fill(`${TINY} paid for once`);
  await page.getByRole("main").getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("radio", { name: "Lightning" }).click();
  const amounts = page.locator(".pa-amt[data-n]:not([aria-disabled])");
  const [first, second] = [await amounts.nth(0).getAttribute("data-n"), await amounts.nth(1).getAttribute("data-n")];
  await amounts.nth(0).click();
  // still being made: another amount instead
  await page.getByRole("button", { name: "Change amount" }).click();
  await page.locator(`.pa-amt[data-n="${second}"]`).click();
  await expect.poll(() => made.length).toBe(2);
  const asked = (await kit.upstream.requests()).length;

  letGo();
  await page.waitForTimeout(6_000);
  await expect(page.locator(".pa-amount-n")).toHaveText(Number(second).toLocaleString("en-US"));
  await expect(page.locator(".pa-inv[data-paid]")).toHaveCount(0);
  await expect(page.locator(".pa-inv[data-error]")).toHaveCount(0);
  expect((await kit.upstream.requests()).length).toBe(asked);
  expect(first).not.toBe(second);
});

// a draft's words come back after a reload of the tab (Settings promises it for Reload now),
// for the account that wrote them only
test("a draft comes back after a reload, and stays with its account", async ({
  page,
  context,
  appUrl,
}) => {
  await seedAccounts(context, [newKey(), newKey()]);
  await v2.open(page, appUrl);
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill("half a thought");
  await page.reload();
  await v2.ready(page);
  await expect(composer).toHaveValue("half a thought");

  await v2.switchAccount(page);
  await expect(composer).toHaveValue("");
});

// main's old shared credit is the account main had signed in (the first v2 opened with on
// this device), as main's coins are: another account that opens first never takes it
test("main's old provider credit goes to main's account, not to another that opens first", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  const [other, mains] = [newKey(), newKey()];
  const mainsPubkey = getPublicKey(nip19.decode(mains).data as Uint8Array);
  await seedAccounts(context, [other, mains]);
  await context.addInitScript((pubkey) => {
    if (!localStorage.getItem("cashu_op:main-owner")) {
      localStorage.setItem("cashu_op:main-owner", pubkey);
    }
  }, mainsPubkey);
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  // main left a token at the kit's core as a key, in its own shared store
  const key = await kit.mintToken(20);
  await page.evaluate(
    ({ entry }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("routstr-sdk");
        open.onupgradeneeded = () => open.result.createObjectStore("sdk_storage");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("sdk_storage", "readwrite");
          tx.objectStore("sdk_storage").put(JSON.stringify([entry]), "api_keys");
          tx.oncomplete = () => (open.result.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
    { entry: { baseUrl: kit.coreUrl, key, balance: 0, reserved: 0, lastUsed: null } }
  );
  await page.reload();
  await v2.ready(page);
  // the other account's automatic refund runs at open: it leaves main's credit alone
  await page.waitForTimeout(8_000);
  expect(await v2.balance(page)).toBe(0);

  await v2.switchAccount(page);
  await expect.poll(() => v2.balance(page).catch(() => 0), { timeout: 30_000 }).toBeGreaterThanOrEqual(19);
  const left = await v2.balance(page);
  await v2.useMint(page, kit.env.mintUrl);
  expect(await kit.redeem(await v2.makeToken(page, left))).toBe(left);
});

/** Puts `sats` of credit in a key of the account's at `baseUrl` (main's key store, the SDK's
 *  format), used just now so no automatic return takes it, then reloads. */
async function holdAt(page: Page, nsec: string, baseUrl: string, sats: number) {
  const pubkey = getPublicKey(nip19.decode(nsec).data as Uint8Array);
  const db = `routstr-chat-payments:${pubkey}:direct`;
  // the app makes the store when the account opens: write into it, never make it
  await page.waitForFunction(
    async (db) => (await indexedDB.databases()).some((d) => d.name === db),
    db,
    { timeout: 30_000 }
  );
  await page.evaluate(
    ({ db, entry }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(db);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("sdk_storage", "readwrite");
          tx.objectStore("sdk_storage").put(JSON.stringify([entry]), "api_keys");
          tx.oncomplete = () => (open.result.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
    { db, entry: { baseUrl, key: "sk-held", balance: sats, reserved: 0, lastUsed: Date.now() } }
  );
  await page.reload();
  await v2.ready(page);
}

/** The first deposit the SDK makes for `text`, the only message of a new chat, to a kit model:
 *  its own price rule over the core's own listing, the request as the app sends it. */
async function firstDeposit(kit: KitClient, id: string, text: string): Promise<number> {
  const { data } = (await (await fetch(`${kit.coreUrl}v1/models`)).json()) as { data: Model[] };
  const model = data.find((m) => m.id === id)!;
  const messages = [{ role: "user", content: text }];
  const need = new ProviderManager({} as never).getRequiredSatsForModel(model as never, messages, undefined, {
    model: id,
    messages,
    stream: true,
  });
  return topUpFor(need, null).now;
}

/** Whether the picker marks the kit's model as needing more sats; closes it again. */
async function cheapIsShort(page: Page): Promise<boolean> {
  await page.getByRole("button", { name: /^Model: Kit Cheap\./ }).click();
  const row = page.getByRole("option", { name: /Kit Cheap/ });
  await expect(row).toBeVisible();
  const short = (await row.getAttribute("data-short")) !== null;
  await page.keyboard.press("Escape");
  await expect(row).toBeHidden();
  return short;
}

// on the API-key path a provider spends the credit it holds for you before the wallet, so the
// picker and the send count it for messages to that provider, and for no other
test("credit a provider holds pays for messages to it, and only to it", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  const nsec = newKey();
  await seedAccounts(context, [nsec]);
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");

  // 500 sats at a provider that does not serve the model, nothing in the wallet
  await holdAt(page, nsec, "http://elsewhere.localhost/", 500);
  expect(await cheapIsShort(page)).toBe(true);
  await v2.send(page, `${TINY} held message`);
  await expect(
    page.getByRole("heading", { name: "Add a few sats to send" })
  ).toBeVisible();
  await expect(page.locator("article.rd-me")).toHaveCount(0);

  // sats land: the held message goes to the kit's core, whose key keeps the rest of its deposit
  await v2.receive(page, await kit.mintToken(300));
  await v2.waitReplyText(page, "Echo: held message");
  await v2.waitIdle(page);
  // the first paid reply on a key only this browser holds asks to keep it safe
  await page.getByRole("button", { name: "Later", exact: true }).click();

  // the wallet keeps less than any first deposit: short alone, but enough with the core's credit
  const keep = 1;
  await v2.useMint(page, kit.env.mintUrl);
  const left = await v2.balance(page);
  expect(await kit.redeem(await v2.makeToken(page, left - keep))).toBe(left - keep);
  await expect.poll(() => v2.balance(page)).toBe(keep);
  expect(await cheapIsShort(page)).toBe(false);

  // and the send agrees: it goes, paid by the core's credit, the wallet untouched
  await v2.send(page, `${TINY} paid by the credit`);
  await v2.waitReplyText(page, "Echo: paid by the credit");
  await v2.waitIdle(page);
  await expect(page.locator("article.rd-me")).toHaveCount(2);
  expect(await v2.balance(page)).toBe(keep);
});

// the picker and the send ask for what the SDK's payment really takes: a wallet holding just its
// first deposit sends, and the deposit is all it takes
test("a wallet holding just the first deposit sends, and the deposit is all it takes", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  const text = `${TINY} just enough`;
  const deposit = await firstDeposit(kit, "kit-echo", text);
  await seedAccounts(context, [newKey()]);
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-echo");
  await v2.receive(page, await kit.mintToken(deposit));
  await v2.useMint(page, kit.env.mintUrl);

  await v2.send(page, text);
  await v2.waitReplyText(page, "Echo: just enough");
  await v2.waitIdle(page);
  await expect.poll(() => v2.balance(page)).toBe(0);
});

test("an old per-request preference still uses an API key and the same deposit estimate", async ({ page, context, kit, appUrl }) => {
  await legacyPaymentChoice(context);
  const text = `${TINY} one reply`;
  const deposit = await firstDeposit(kit, "kit-echo", text);
  await seedAccounts(context, [newKey()]);
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-echo");
  await v2.receive(page, await kit.mintToken(deposit));
  await v2.useMint(page, kit.env.mintUrl);

  // Check header presence only. Both credentials are bearer money.
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/chat/completions"));
  await v2.send(page, text);
  await v2.waitReplyText(page, "Echo: one reply");
  await v2.waitIdle(page);
  const headers = (await sent).headers();
  expect(Boolean(headers.authorization)).toBe(true);
  expect(Boolean(headers["x-cashu"])).toBe(false);
  await expect.poll(() => v2.balance(page)).toBe(0);
  await addsUp(page, kit, deposit, 1);
});

// the SDK pays a provider from one mint it takes: sats at a mint the kit's core does not take
// cannot pay it, so Send asks for sats that can, and nothing is sent to fail; sats that land at
// the kit mint send the held message
test("sats at a mint the provider does not take: Send asks for usable sats, then sends", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.receive(page, await kit.mintToken(100, { otherMint: true }));

  await v2.send(page, `${TINY} from the right mint`);
  await expect(page.getByRole("heading", { name: "Top up to send" })).toBeVisible();
  await expect(page.getByText(/none of it is at a mint .* takes/)).toBeVisible();
  await expect(page.locator("article.rd-me")).toHaveCount(0);

  await v2.receive(page, await kit.mintToken(100));
  await v2.waitReplyText(page, "Echo: from the right mint");
  await expect(page.getByText("Not enough sats for this reply.")).toHaveCount(0);
});

// with nothing chosen the app picks the costliest model what can pay covers, and a key's credit
// counts where that model's message goes
test("with nothing chosen, credit a provider holds counts toward the model the app picks", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await v2.open(page, appUrl);
  await v2.receive(page, await kit.mintToken(300));
  await v2.useMint(page, kit.env.mintUrl);
  const chip = page.getByRole("main").getByRole("button", { name: /^Model: / });
  await expect(chip).toHaveAccessibleName(/^Model: Kit Echo\./);
  const text = `${TINY} first`;
  const deposit = await firstDeposit(kit, "kit-echo", text);
  await v2.send(page, text);
  await v2.waitReplyText(page, "Echo: first");
  await v2.waitIdle(page);

  // The composer is ready before the payment finishes. Check the actual
  // deposit before withdrawing all but one sat from the wallet.
  const keep = 1;
  const left = 300 - deposit;
  await expect.poll(() => v2.balance(page)).toBe(left);
  expect(await kit.redeem(await v2.makeToken(page, left - keep))).toBe(left - keep);
  await expect.poll(() => v2.balance(page)).toBe(keep);
  await page.reload();
  await v2.ready(page);
  await expect(chip).toHaveAccessibleName(/^Model: Kit Echo\./);
});

// the model you chose leaves the list (its provider stopped serving it, or did not answer a
// refresh): Send asks you to choose again rather than paying a model you never chose
test("a chosen model that leaves the list is not swapped for another", async ({ page, context, kit, appUrl }) => {
  let gone = false;
  await context.route(/\/v1\/models(\?|$)/, async (route) => {
    const url = route.request().url();
    const res = await route.fetch({ url: url.startsWith(PROVIDER_ALIAS) ? kit.coreUrl + url.slice(PROVIDER_ALIAS.length) : url });
    const body = (await res.json()) as { data: { id: string }[] };
    if (gone) body.data = body.data.filter((m) => m.id !== "kit-cheap");
    await route.fulfill({ response: res, json: body });
  });
  await page.clock.install();
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.fund(page, appUrl, await kit.mintToken(300));
  const chip = page.getByRole("main").getByRole("button", { name: /^(Model: .*|Choose a model)$/ });
  await expect(chip).toHaveAccessibleName(/^Model: Kit Cheap\./);

  // the list is refreshed every half hour
  gone = true;
  await page.clock.fastForward("31:00");
  await expect(chip).toHaveAccessibleName("Choose a model");
  const before = (await kit.upstream.requests()).length;
  await page.getByRole("textbox", { name: "Message" }).fill(`${TINY} hello`);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Choose a model" })).toBeVisible();
  expect((await kit.upstream.requests()).length).toBe(before);
  expect(await page.evaluate(() => localStorage.getItem("lastUsedModel"))).toContain("kit-cheap@@");
});

// a token whose mint does not answer is kept in the wallet and said to be waiting, never called
// received, by Add and by a ?cashu= link alike; the next load tries it again and it lands
test("a token whose mint does not answer is kept and said so, then lands once it answers", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await funded(page, kit, appUrl, 50);
  const [byAdd, byLink] = [await kit.mintToken(40), await kit.mintToken(30)];
  const mint = `${new URL(kit.env.mintUrl).origin}/**`;
  await page.route(mint, (route) => route.abort("connectionrefused"));

  await page.getByRole("button", { name: /^Open wallet\./ }).first().click();
  await page.getByRole("region", { name: "Wallet", exact: true }).getByRole("button", { name: "Add", exact: true }).click();
  const add = page.getByRole("region", { name: "Add funds", exact: true });
  await add.getByRole("tab", { name: "Cashu token" }).click();
  await add.getByRole("textbox", { name: "Cashu token" }).fill(byAdd);
  await add.getByRole("button", { name: /^Receive [\d,]+ sats$/ }).click();
  await expect(add.getByText(/^Kept\. Its mint did not answer yet/)).toBeVisible();
  await expect(add.getByText("Added to your wallet")).toBeHidden();

  await page.goto(`${appUrl}/?cashu=${encodeURIComponent(byLink)}`);
  await v2.ready(page);
  await expect(page.getByText("Kept 30 sats. They land when the mint answers.")).toBeVisible();
  expect(await v2.balance(page)).toBe(50);

  // the mint answers: the next load takes both in, and they are money
  await page.unroute(mint);
  await page.reload();
  await v2.ready(page);
  await expect.poll(() => v2.balance(page).catch(() => 0), { timeout: 30_000 }).toBe(120);
  await v2.useMint(page, kit.env.mintUrl);
  expect(await kit.redeem(await v2.makeToken(page, 120))).toBe(120);
});

// a waiting token is listed as what it is for as long as it waits, never as an invoice that
// runs out, and Try again takes it in once its mint answers
test("a waiting token is listed as a token until it lands, and Try again takes it in", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await funded(page, kit, appUrl, 50);
  const token = await kit.mintToken(40);
  const mint = `${new URL(kit.env.mintUrl).origin}/**`;
  await page.route(mint, (route) => route.abort("connectionrefused"));
  await page.goto(`${appUrl}/?cashu=${encodeURIComponent(token)}`);
  await v2.ready(page);
  await expect(page.getByText("Kept 40 sats. They land when the mint answers.")).toBeVisible();

  await page.getByRole("button", { name: /^Open wallet\./ }).first().click();
  const home = page.getByRole("region", { name: "Wallet", exact: true });
  await expect(home.getByText("Token for 40 sats")).toBeVisible();
  await expect(home.getByText(/^Invoice for/)).toHaveCount(0);
  const again = home.getByRole("button", { name: "Try the 40 sats token again" });
  // still no answer: it stays, and says so
  await again.click();
  await expect(home.getByText(/still has not taken it in\. The token stays here\./)).toBeVisible({ timeout: 30_000 });

  await page.unroute(mint);
  await again.click();
  await expect(home.getByText("Token for 40 sats")).toBeHidden({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect.poll(() => v2.balance(page).catch(() => 0), { timeout: 30_000 }).toBe(90);
  await v2.useMint(page, kit.env.mintUrl);
  expect(await kit.redeem(await v2.makeToken(page, 90))).toBe(90);
});

// a token kept while its mint did not answer lands once it answers, with the wallet still open:
// tried on the recovery beat (each minute, and when the tab comes back), no reload needed
test("a kept token lands once its mint answers, without a reload", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await funded(page, kit, appUrl, 50);
  const mint = `${new URL(kit.env.mintUrl).origin}/**`;
  await page.route(mint, (route) => route.abort("connectionrefused"));
  await page.goto(`${appUrl}/?cashu=${encodeURIComponent(await kit.mintToken(30))}`);
  await v2.ready(page);
  await expect(page.getByText("Kept 30 sats. They land when the mint answers.")).toBeVisible();

  await page.unroute(mint);
  // the person comes back to the tab
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => v2.balance(page).catch(() => 0), { timeout: 30_000 }).toBe(80);
});

// A fresh profile and a returning one must see the same payment method.
test("Settings names the way replies are really paid", async ({
  page,
  context,
  kit,
  appUrl,
}) => {
  await seedAccounts(context, [newKey()]);
  await funded(page, kit, appUrl, 100);
  await v2.send(page, `${TINY} hello`);
  await v2.waitReplyText(page, "Echo: hello");
  await v2.waitIdle(page);
  // paid through an API key: the rest of the deposit waits at the provider
  await page
    .getByRole("button", { name: /^Open wallet\./ })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: /^Return [\d,]+ sats to the wallet$/ })
  ).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /Accounts and settings$/ }).click();
  await page
    .getByRole("menu", { name: "Accounts" })
    .getByRole("menuitem", { name: "Settings" })
    .click();
  await page.evaluate(() => localStorage.setItem("spendMode", "x-cashu"));
  await page.locator("#nav-wallet").click();
  await expect(page.locator("#g-paying")).toContainText("API key");
  await expect(page.locator("#g-paying")).not.toContainText("Per request");
});

// on a phone, the drawer shut while it showed the wallet: "Open chats" opens it on the chats
test("on a phone, Open chats opens the chats, though the drawer was last shut on the wallet", async ({ page, appUrl }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await v2.open(page, appUrl);
  const drawer = page.locator(".room");
  const card = page.locator(".flip");
  const openChats = page.getByRole("button", { name: "Open chats" });
  await openChats.click();
  await page.getByRole("button", { name: /^Open wallet\./ }).first().click();
  await expect(card).toHaveAttribute("data-side", "wallet");
  await page.locator(".drawer-veil").click();
  await expect(drawer).not.toHaveAttribute("data-drawer", "open");

  await openChats.click();
  await expect(drawer).toHaveAttribute("data-drawer", "open");
  await expect(card).toHaveAttribute("data-side", "chats");
});
