import type { Locator, Page } from "@playwright/test";
import { generateSecretKey, nip19 } from "nostr-tools";
import { expect, test } from "./fixtures";
import { v2 } from "./drivers/v2";
import { seedAccounts, seedKitProvider } from "./seed";
import { seal } from "../kit/net";

test("pays for a reply through routstr-core and keeps the change", async ({
  page,
  kit,
  appUrl,
}) => {
  await kit.upstream.reset();
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.fund(page, appUrl, await kit.mintToken(300));
  expect(await v2.balance(page)).toBe(300);

  // a fixed, tiny usage: well under one sat, so core charges exactly one whole sat
  await v2.send(page, "[kit:usage=10,10] hello kit");
  await v2.waitReplyText(page, "Echo: hello kit");
  expect((await kit.upstream.requests()).map((r) => r.outcome)).toEqual(["ok"]);

  // the change is kept: 299, not 300 minus the whole token the reply carried
  // (with an API key, the default, it waits on the key until it is returned)
  await v2.returnCredit(page);
  await expect.poll(() => v2.balance(page), { timeout: 20_000 }).toBe(299);
  // and it is spendable money, not a number: all of it redeems at the mint
  await v2.useMint(page, kit.env.mintUrl);
  expect(await kit.redeem(await v2.makeToken(page, 299))).toBe(299);
});

test("asks three models at once: their answers side by side, paid together, and the change kept", async ({ page, kit, appUrl }) => {
  await kit.upstream.reset();
  await page.setViewportSize({ width: 1440, height: 900 });
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.fund(page, appUrl, await kit.mintToken(300));

  await page.getByRole("main").getByRole("button", { name: /^Model: / }).click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  for (const name of [/Kit Vision/, /Kit Echo/]) {
    const row = picker.getByRole("option", { name });
    await row.hover();
    await row.locator(".r-also").click();
  }
  // the ones picked stand together, whatever the list shows: one is taken out there, and Enter is done with the others
  const asked = picker.getByRole("group", { name: /^Asking/ });
  const names = asked.getByRole("button", { name: /^Show/ });
  await picker.getByRole("combobox").fill("vision");
  await expect(names).toHaveText([/Kit Cheap$/, /Kit Vision$/, /Kit Echo$/]);
  await asked.getByRole("button", { name: "Show Kit Echo" }).click();
  await asked.getByRole("button", { name: "Stop asking Kit Echo" }).click();
  await expect(names).toHaveText([/Kit Cheap$/, /Kit Vision$/]);
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);
  await page.getByRole("main").getByRole("button", { name: /^Models: Kit Cheap, Kit Vision\. / }).click();
  await picker.getByRole("option", { name: /Kit Echo/ }).hover();
  await picker.getByRole("option", { name: /Kit Echo/ }).locator(".r-also").click();
  await expect(names).toHaveText([/Kit Cheap$/, /Kit Vision$/, /Kit Echo$/]);
  await page.keyboard.press("Escape");
  await v2.send(page, "[kit:usage=10,10] hello kit");

  const columns = page.locator(".rd-together:not([data-live]) .rd-col");
  await expect(columns).toHaveCount(3, { timeout: 30_000 });
  for (const column of await columns.all()) await expect(column).toContainText("Echo: hello kit");
  // none is picked yet; going on with one asks that model alone from then on
  await expect(page.locator(".rd-col[data-lit]")).toHaveCount(0);
  await page.getByRole("button", { name: "Go on with Kit Echo" }).click();
  await expect(page.locator(".rd-col[data-lit] .rd-who-n")).toHaveText("kit echo");
  await expect(page.getByRole("main").getByRole("button", { name: /^Model: Kit Echo/ })).toBeVisible();
  expect((await kit.upstream.requests()).map((r) => `${r.model} ${r.outcome}`).sort()).toEqual([
    "kit-cheap ok",
    "kit-echo ok",
    "kit-vision ok",
  ]);

  await v2.returnCredit(page);
  await expect.poll(() => v2.balance(page), { timeout: 20_000 }).toBe(299);
  await v2.useMint(page, kit.env.mintUrl);
  expect(await kit.redeem(await v2.makeToken(page, 299))).toBe(299);
});

// the page reloads (or the phone closes the tab) while a reply streams: the question is kept,
// and it can be asked again
test("a question whose reply was cut off by a reload can be asked again", async ({ page, kit, appUrl }) => {
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.fund(page, appUrl, await kit.mintToken(300));
  const words = Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ");
  await v2.send(page, `[kit:chunk=250] [kit:usage=10,10] ${words}`);
  await expect(page.locator(".rd-msg.rd-ai").last()).toContainText("Echo: w0 w1");
  await page.reload();
  await v2.ready(page);
  await expect(page.getByText("No answer was kept.")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await v2.waitReplyText(page, "Echo: w0 w1");
  await v2.waitIdle(page);
  await expect(page.getByText("No answer was kept.")).toHaveCount(0);
});

// what arrived before Stop stays, with its mark, whatever is asked again after it
test("a stopped answer says so after a reload, and nothing about a retry of the answer before it, which says so itself", async ({ page, context, kit, appUrl }) => {
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.fund(page, appUrl, await kit.mintToken(300));
  await v2.send(page, "[kit:usage=10,10] first");
  await v2.waitReplyText(page, "Echo: first");
  await v2.waitIdle(page);
  await v2.send(page, `[kit:chunk=250] [kit:usage=10,10] ${Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ")}`);
  await v2.waitReplyText(page, "Echo: w0 w1");
  await v2.stop(page);
  await v2.waitIdle(page);

  await context.route("**/v1/chat/completions", (route) => route.abort());
  const answers = page.locator("article.rd-ai");
  const asked = page.waitForRequest("**/v1/chat/completions");
  await answers.first().getByRole("button", { name: "Try again", exact: true }).click();
  await asked;
  await v2.waitIdle(page);
  // why it failed stands under the answer asked again, and nowhere else
  await expect(page.locator(".la-trouble")).toHaveCount(1);
  await expect(answers.first().locator(":scope + .rd-sys")).toHaveCount(1);

  await page.reload();
  await v2.ready(page);
  await expect(answers).toHaveCount(2);
  await expect(answers.last()).toContainText("Echo: w0 w1");
  await expect(answers.last()).toContainText("stopped");
});

// a copy of the tab while a reply streams (the browser copies the tab's sessionStorage): the copy
// never says that reply was lost, so it offers no Try again that would pay for it twice
test("a copied tab never says a reply still coming in the first tab was lost", async ({ page, context, kit, appUrl }) => {
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.fund(page, appUrl, await kit.mintToken(300));
  const words = Array.from({ length: 160 }, (_, i) => `w${i}`).join(" ");
  await v2.send(page, `[kit:chunk=150] [kit:usage=10,10] ${words}`);
  await expect(page.locator(".rd-msg.rd-ai").last()).toContainText("Echo: w0 w1");

  const tab = await page.evaluate(() => JSON.stringify(Object.entries(sessionStorage)));
  const copy = await context.newPage();
  await copy.addInitScript((t) => {
    if (!sessionStorage.length) for (const [k, v] of JSON.parse(t) as [string, string][]) sessionStorage.setItem(k, v);
  }, tab);
  await copy.goto(page.url());
  await v2.ready(copy);
  await expect(copy.locator("article.rd-me")).toHaveCount(1);
  await copy.waitForTimeout(3000);
  // looked at once, while the first tab still answers (the answer, once in, ends the question)
  expect(await copy.locator(".rd-msg", { hasText: "No answer was kept" }).count()).toBe(0);
  await expect(page.locator(".rd-msg.rd-ai").last()).not.toContainText("w159");
  await v2.waitReplyText(page, "w159");
});

test("an html answer runs in a box of its own: it cannot reach the app's storage or page, and a game in it can hold the mouse", async ({
  page,
  kit,
  appUrl,
}) => {
  // the page tries the app's storage, its window and the top address, and writes what it found
  const html = [
    "<!DOCTYPE html>",
    "<html><head><title>Probe Page</title></head><body><h1>Probe</h1><p id=\"r\"></p><a id=\"jump\" href=\"#end\">end</a><button id=\"lock\">play</button><p id=\"l\"></p><script>",
    "const out = [];",
    "try { out.push('parent:' + parent.document.title); } catch { out.push('parent:blocked'); }",
    "out.push('secret:' + (localStorage.getItem('kit-secret') ?? 'none'));",
    "localStorage.setItem('own', '1'); out.push('own:' + localStorage.getItem('own'));",
    "try { indexedDB.open('routstr'); out.push('idb:open'); } catch { out.push('idb:blocked'); }",
    "try { top.location.href = 'about:blank'; out.push('top:moved'); } catch { out.push('top:blocked'); }",
    "out.push('origin:' + origin);",
    "document.getElementById('r').textContent = out.join(' ');",
    "const l = document.getElementById('l');",
    "document.addEventListener('pointerlockchange', () => { l.textContent = document.pointerLockElement ? 'locked' : 'free'; });",
    "document.addEventListener('pointerlockerror', () => { l.textContent = 'blocked'; });",
    "document.getElementById('lock').onclick = () => document.body.requestPointerLock()?.catch?.(() => {});",
    "</script><p id=\"end\">the end</p></body></html>",
  ].join("\n");
  await kit.upstream.reset();
  await v2.open(page, appUrl);
  await page.evaluate(() => localStorage.setItem("kit-secret", "app-only"));
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.fund(page, appUrl, await kit.mintToken(300));
  await kit.upstream.queue({
    text: `Here it is:\n\n\`\`\`html\n${html}\n\`\`\`\n\n${"It writes what it can reach into the page. ".repeat(6)}`,
    usage: { prompt: 10, completion: 10 },
    chunkMs: 60,
  });
  await v2.send(page, "make a probe page");

  // while the answer still arrives, its whole page waits: the finished answer is drawn anew
  const fig = page.locator(v2.replies).last().locator(".rd-code");
  await expect(fig.getByText("Probe Page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("main").getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(fig.getByRole("button", { name: "Preview" })).toHaveCount(0);
  await v2.waitIdle(page);

  await fig.getByRole("button", { name: "Preview" }).click();
  const box = fig.locator("iframe.rd-page");
  const inside = box.contentFrame();
  await expect(inside.locator("#r")).toHaveText(
    "parent:blocked secret:none own:1 idb:blocked top:blocked origin:null"
  );
  expect(page.url()).toContain(new URL(appUrl).host);
  // the box takes the page's own height, not its default 320px
  await expect.poll(async () => (await box.boundingBox())?.height ?? 0).toBeLessThan(200);
  // its own "#" link stays in the page, where it loaded the app into the box
  await inside.locator("#jump").click();
  await expect(inside.locator("#r")).toHaveText(/^parent:blocked/);
  // a game takes the mouse when played (a click), and gives it back
  await inside.locator("#lock").click();
  await expect(inside.locator("#l")).toHaveText("locked");
  await inside.locator("body").evaluate(() => document.exitPointerLock());
  await expect(inside.locator("#l")).toHaveText("free");

  // over the window, named by the app, then Esc
  await fig.getByRole("button", { name: "Full screen" }).click();
  const dialog = page.getByRole("dialog", { name: "Page from the answer" });
  await expect(dialog.getByText("Page from the answer")).toBeVisible();
  await expect(dialog.locator("iframe").contentFrame().locator("h1")).toHaveText("Probe");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // saved as the page wrote it, named after its title
  const [file] = await Promise.all([page.waitForEvent("download"), fig.getByRole("button", { name: "Save page" }).click()]);
  expect(file.suggestedFilename()).toBe("probe-page.html");
  expect(await (await file.createReadStream()).toArray().then((c) => Buffer.concat(c).toString())).toBe(html);
});

test("your instructions go first to every chat model, and every device of the key has them", async ({
  page,
  context,
  browser,
  kit,
  appUrl,
}) => {
  const nsec = nip19.nsecEncode(generateSecretKey());
  await seedAccounts(context, [nsec]);
  await kit.upstream.reset();
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.fund(page, appUrl, await kit.mintToken(300));
  const instructions = async (p: Page) => {
    await p.getByRole("button", { name: /Accounts and settings$/ }).first().click();
    await p.getByRole("menu", { name: "Accounts" }).getByRole("menuitem", { name: "Settings" }).click();
    await p.locator("#nav-models").click();
    return p.getByRole("textbox", { name: "Your instructions" });
  };

  await (await instructions(page)).fill("Answer like a pirate.");
  // leaving settings keeps them
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  await v2.send(page, "[kit:usage=10,10] hello kit");
  await v2.waitReplyText(page, "Echo: hello kit");
  expect((await kit.upstream.requests()).map((r) => r.system)).toEqual(["Answer like a pirate."]);

  const other = await browser.newContext();
  await seal(other, kit.env, appUrl);
  await seedAccounts(other, [nsec]);
  const second = await other.newPage();
  await v2.open(second, appUrl);
  await expect(await instructions(second)).toHaveValue("Answer like a pirate.");
  await other.close();
});

test("a pinned chat stays first, on every device of the key, and can be unpinned by keys or a swipe", async ({
  page,
  context,
  browser,
  kit,
  appUrl,
}) => {
  const nsec = nip19.nsecEncode(generateSecretKey());
  await seedAccounts(context, [nsec]);
  await v2.open(page, appUrl);
  await seedKitProvider(page, kit.coreUrl, "kit-cheap");
  await v2.fund(page, appUrl, await kit.mintToken(300));
  const chats = page.getByRole("navigation", { name: "Chats" });
  const rail = page.getByRole("complementary", { name: "Chats and wallet" });
  for (const words of ["older chat", "newer chat"]) {
    await rail.getByRole("button", { name: /^New chat/ }).click();
    await v2.send(page, `[kit:usage=10,10] ${words}`);
    await v2.waitReplyText(page, `Echo: ${words}`);
    await v2.waitIdle(page);
  }
  const titles = (list: Locator) => list.locator(".sb-tt").allTextContents();
  const pinned = (list: Locator) => list.getByRole("region", { name: "Pinned" });
  await expect.poll(() => titles(chats)).toHaveLength(2);

  // the older chat, pinned with its own button, goes first under Pinned
  await chats.locator(".sb-row", { hasText: "older chat" }).hover();
  await chats.getByRole("button", { name: /^Pin .*older chat/ }).click();
  await expect(pinned(chats)).toContainText("older chat");
  await expect.poll(() => titles(chats)).toEqual([expect.stringContaining("older chat"), expect.stringContaining("newer chat")]);

  // a second device of the key gets it pinned
  const other = await browser.newContext();
  await seal(other, kit.env, appUrl);
  await seedAccounts(other, [nsec]);
  const second = await other.newPage();
  await v2.open(second, appUrl);
  const chats2 = second.getByRole("navigation", { name: "Chats" });
  await v2.waitChats(second, 2);
  await expect(pinned(chats2)).toContainText("older chat");

  // there, P on a chat reached by keys unpins it, and the keys stay on it in its new place
  await chats2.locator(".sb-go").last().focus();
  await second.keyboard.press("Home"); // the pinned chat, first
  await expect(chats2.locator(".sb-row", { hasText: "older chat" }).locator(".sb-go")).toBeFocused();
  await second.keyboard.press("p");
  await expect(pinned(chats2)).toHaveCount(0);
  await expect(chats2.locator(".sb-row", { hasText: "older chat" }).locator(".sb-go")).toBeFocused();
  await expect.poll(() => titles(chats2)).toHaveLength(2);

  // on a phone, a row swiped left rests open on Pin and Delete; Pin pins it
  await second.setViewportSize({ width: 390, height: 844 });
  await second.getByRole("button", { name: "Open chats" }).click();
  await expect(second.getByRole("dialog", { name: "Chats and wallet" })).toBeVisible();
  await second.waitForTimeout(600); // the drawer slides in
  const row = chats2.locator(".sb-row", { hasText: "older chat" });
  const box = (await row.boundingBox())!;
  const y = box.y + box.height / 2;
  // a slow drag (a fast one is the drawer being pushed shut)
  await second.mouse.move(box.x + box.width - 20, y);
  await second.mouse.down();
  for (let i = 1; i <= 15; i++) {
    await second.mouse.move(box.x + box.width - 20 - i * 10, y);
    await second.waitForTimeout(30);
  }
  await second.waitForTimeout(120);
  await second.mouse.up();
  await expect(row).toHaveClass(/is-open/);
  await expect(row.locator(".sb-under-p")).toHaveText("Pin");
  await second.mouse.click(box.x + box.width - 144, y);
  await expect(pinned(chats2)).toContainText("older chat");
  await expect(chats2.locator(".sb-row", { hasText: "older chat" })).toHaveCount(1);
  await other.close();
});
