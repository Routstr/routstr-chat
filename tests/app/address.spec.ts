// The address bar follows the app (a ?tab= link opened, a ?cashu= link taken, ?chatId= for the
// open chat) without the page loading again, at / and under a base path (/v2 beside main).
import { generateSecretKey, nip19 } from "nostr-tools";
import { expect, test } from "./fixtures";
import { seedAccounts } from "./seed";

test("the address follows the app without loading the page again", async ({ page, context, appUrl }) => {
  await seedAccounts(context, [nip19.nsecEncode(generateSecretKey())]);
  const loads: string[] = [];
  page.on("request", (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) loads.push(r.url());
  });
  await page.goto(`${appUrl}/?tab=apikeys`);
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => new URL(page.url()).searchParams.has("tab")).toBe(false);
  expect(new URL(page.url()).pathname).toBe(new URL(`${appUrl}/`).pathname);
  expect(loads).toHaveLength(1);
});

test("a ?cashu= link with a token it cannot read says so plainly and leaves the address", async ({ page, appUrl }) => {
  await page.goto(`${appUrl}/?cashu=cashuBnot_a_token`);
  await expect(page.getByText("That does not look like a Cashu token.")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => new URL(page.url()).searchParams.has("cashu")).toBe(false);
});

// a link from a mint the wallet has not used takes nothing by itself: Add names the mint, and the
// token is taken only on Receive
test("a ?cashu= link from a mint the wallet has not used waits on Add for Receive", async ({ page, context, kit, appUrl }) => {
  await seedAccounts(context, [nip19.nsecEncode(generateSecretKey())]);
  const token = await kit.mintToken(21, { otherMint: true });
  await page.goto(`${appUrl}/?cashu=${encodeURIComponent(token)}`);
  const add = page.getByRole("region", { name: "Add funds", exact: true });
  await expect(add.getByText(`From ${new URL(kit.env.invoiceMintUrl).host}, a mint you have not used yet.`, { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => new URL(page.url()).searchParams.has("cashu")).toBe(false);
  expect(new Set(await kit.tokenStates(token))).toEqual(new Set(["UNSPENT"]));

  await add.getByRole("button", { name: "Receive 21 sats" }).click();
  await expect(add.getByText("Added to your wallet")).toBeVisible();
  expect(new Set(await kit.tokenStates(token))).toEqual(new Set(["SPENT"]));
});
