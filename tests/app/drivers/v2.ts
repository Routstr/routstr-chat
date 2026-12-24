// How a person uses v2 (components/v2), by the names a screen reader would read. Every
// step returns once the person would see its result.
import { expect, type Page } from "@playwright/test";
import { activeAccount } from "../seed";
import { gone, shown, until } from "./wait";

const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
// the composer's own Send / Stop (the wallet has a Send too)
const composerButton = (page: Page, name: "Send" | "Stop") =>
  page.getByRole("main").getByRole("button", { name, exact: true });
// the rail's balance button: "Open wallet. Balance 1,234 sats." (also when the rail is folded)
const railWallet = (page: Page) =>
  page.getByRole("button", { name: /^Open wallet\./ }).first();
const REPLIES = ".rd-msg.rd-ai";
// the wallet's panes are regions named after the place: Wallet, Add funds, Send, Send a gift
const view = (page: Page, v: "home" | "add" | "send" | "gift") =>
  page.getByRole("region", {
    name: { home: "Wallet", add: "Add funds", send: "Send", gift: "Send a gift" }[v],
    exact: true,
  });

// The rail's card flips to show the wallet on its back, over the balance button and the
// gear, so every wallet step ends by flipping it back. The face not shown is inert.
const walletShown = async (page: Page) =>
  (await page.locator(".face.back").getAttribute("inert")) === null;

async function openWallet(page: Page) {
  if (!(await walletShown(page))) await railWallet(page).click();
  await shown(
    view(page, "home").getByRole("button", { name: "Add", exact: true })
  );
}

async function backToChats(page: Page) {
  const back = page.getByRole("button", {
    name: /^Back to (chats|wallet|send)$/,
  });
  for (let i = 0; i < 4 && (await walletShown(page)); i++)
    await back.first().click();
  await until(async () => !(await walletShown(page)), "the wallet to close");
}

/** Wallet → Send, past a payment or token Send still shows from last time (it keeps them). */
async function openSend(page: Page) {
  await openWallet(page);
  await view(page, "home")
    .getByRole("button", { name: "Send", exact: true })
    .click();
  const send = view(page, "send");
  await until(
    async () => (await send.getAttribute("data-pos")) === "here",
    "Send to slide in"
  );
  const finished = send.getByRole("button", {
    name: /^(Pay another invoice|Done)$/,
  });
  if (await finished.isVisible()) await finished.click();
  return send;
}

async function openSettings(page: Page, section: string) {
  if (!(await page.getByRole("dialog", { name: "Settings" }).isVisible())) {
    // signed in, the light at the rail's foot opens the account menu first
    const accounts = page.getByRole("button", {
      name: /Accounts and settings$/,
    });
    if (await accounts.count()) {
      await accounts.first().click();
      await page
        .getByRole("menu", { name: "Accounts" })
        .getByRole("menuitem", { name: "Settings" })
        .click();
    } else
      await page
        .getByRole("button", { name: "Settings", exact: true })
        .first()
        .click();
  }
  await page.locator(`#nav-${section}`).click();
}

export const v2 = {
  name: "v2",
  openSettings,

  /** Until the boot mark has gone and the composer takes a message. */
  async open(page: Page, appUrl: string, path = "/") {
    await page.goto(`${appUrl}${path}`);
    await v2.ready(page);
  },

  async loaded(page: Page) {
    await until(
      async () =>
        (await page.locator(".pf-bootlayer").count()) === 0 &&
        (await composer(page).isVisible()),
      "the boot mark to go and the composer to show"
    );
  },

  ready: (page: Page) => v2.loaded(page),

  /** Redeems a token through ?cashu= (makes a key on this device if there is none). */
  async fund(page: Page, appUrl: string, token: string) {
    const before = await v2.balance(page).catch(() => 0);
    await page.goto(`${appUrl}/?cashu=${encodeURIComponent(token)}`);
    // a token from a mint the wallet has not used waits on Add for Receive
    const receive = view(page, "add").getByRole("button", { name: /^Receive [\d,]+ sats$/ });
    let pressed = false;
    await until(async () => {
      if (!pressed && (await receive.isVisible()) && (await receive.isEnabled())) {
        await receive.click();
        pressed = true;
      }
      return (await v2.balance(page)) > before;
    }, "the balance to grow");
    if (pressed) await backToChats(page);
  },

  /** The sats on this device: the rail's balance less what providers hold
   *  (its aria-label holds both at once). */
  async balance(page: Page): Promise<number> {
    const label =
      (await railWallet(page).getAttribute("aria-label", { timeout: 2000 })) ??
      "";
    const n = label.match(/Balance ([\d,.]+) sats/);
    if (!n) throw new Error(`no balance yet: ${label}`);
    const held = label.match(/([\d,.]+) of it at providers/);
    const num = (s: string) => Number(s.replace(/,/g, ""));
    return num(n[1]) - (held ? num(held[1]) : 0);
  },

  /** Settings → Account → Sign in → Secret key (only offered while no key is on the device). */
  async signIn(page: Page, nsec: string) {
    await openSettings(page, "account");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const way = page.locator('.pa-way[data-way="key"]'); // the "Secret key" way, with its own Sign in
    await page.getByRole("button", { name: /^Secret key/ }).click();
    await page.getByLabel("Secret key").fill(nsec);
    await way.getByRole("button", { name: "Sign in" }).click();
    await shown(page.getByRole("heading", { name: "You are in" }));
  },

  /** Wallet → Add → Cashu token, until it says received. */
  async receive(page: Page, token: string) {
    await openWallet(page);
    await view(page, "home")
      .getByRole("button", { name: "Add", exact: true })
      .click();
    const add = view(page, "add");
    await add.getByRole("tab", { name: "Cashu token" }).click();
    await add.getByRole("textbox", { name: "Cashu token" }).fill(token);
    // a token the app cannot read leaves Receive disabled: fail here, not at the test timeout
    await add
      .getByRole("button", { name: /^Receive [\d,]+ sats$/ })
      .click({ timeout: 15_000 });
    await shown(add.getByText("Added to your wallet"));
    await backToChats(page);
  },

  /** Wallet → the Mint menu at the foot → that mint. */
  async useMint(page: Page, mintUrl: string) {
    const host = new URL(mintUrl).host;
    await openWallet(page);
    // the foot shows the mint's name, and kit mints share one, so pick by host in the menu
    const foot = page.getByRole("button", { name: /^Mint / });
    const item = page
      .getByRole("menu", { name: "Mints" })
      .getByRole("menuitemradio", {
        name: new RegExp(host.replace(/[.]/g, "\\.")),
      });
    await foot.click();
    if ((await item.getAttribute("aria-checked")) !== "true") {
      await item.click();
      await expect(item).toBeHidden();
      await foot.click();
    }
    await expect(item).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(item).toBeHidden();
    await backToChats(page);
  },

  /** Wallet → Send → Lightning → Pay, until it says paid. */
  async payInvoice(page: Page, bolt11: string) {
    const send = await openSend(page);
    await send.getByRole("tab", { name: "Lightning" }).click();
    const invoice = send.getByRole("textbox", { name: "Lightning invoice" });
    await invoice.fill(bolt11);
    await invoice.press("Enter"); // typed text is a draft until Enter
    await send.getByRole("button", { name: /^Pay [\d,]+ sats$/ }).click();
    await shown(send.getByRole("button", { name: "Pay another invoice" }));
    await backToChats(page);
  },

  /** Wallet → Send → Cashu token → Create token, until it is shown; returns it. */
  async makeToken(page: Page, sats: number): Promise<string> {
    const send = await openSend(page);
    await send.getByRole("tab", { name: "Cashu token" }).click();
    await send.getByLabel("Amount in sats").fill(String(sats));
    await send.getByRole("button", { name: "Create token" }).click();
    const code = send.locator(".wl-lnstr code").first();
    await shown(code);
    const token = await code.textContent();
    await backToChats(page);
    return token ?? "";
  },

  /** Wallet → Send a gift: a gift of `sats` with a message, and the short link Copy link puts on the clipboard. */
  async giftLink(page: Page, sats: number, from = "Kit", message = "Ask it anything."): Promise<string> {
    await openWallet(page);
    await view(page, "home").getByRole("button", { name: "Send a gift" }).click();
    const gift = view(page, "gift");
    await until(async () => (await gift.getAttribute("data-pos")) === "here", "Send a gift to slide in");
    await gift.getByLabel("Amount in sats").fill(String(sats));
    await gift.getByPlaceholder("Your name").fill(from);
    await gift.locator("textarea").fill(message);
    await gift.getByRole("button", { name: "Make gift link" }).click();
    await gift.getByRole("button", { name: "Copy link" }).click();
    await shown(gift.getByRole("button", { name: "Link copied" }));
    const link = await page.evaluate(() => navigator.clipboard.readText());
    await backToChats(page);
    return link;
  },

  async send(page: Page, text: string) {
    await composer(page).fill(text);
    await composerButton(page, "Send").click();
  },

  replies: REPLIES,

  replyText: async (page: Page) =>
    (await page.locator(REPLIES).allTextContents()).at(-1) ?? "",

  async waitReplyText(page: Page, text: string) {
    await expect(page.locator(REPLIES).last()).toContainText(text, {
      timeout: 60_000,
    });
  },

  async waitIdle(page: Page) {
    await shown(composerButton(page, "Send"), 60_000);
  },

  async stop(page: Page) {
    await composerButton(page, "Stop").click();
  },

  async retryLast(page: Page) {
    await page
      .locator("article.rd-ai")
      .last()
      .getByRole("button", { name: "Try again" })
      .click();
  },

  async lastVersion(page: Page) {
    const group = page
      .locator("article.rd-ai")
      .last()
      .getByRole("group", { name: /^Version \d+ of \d+$/ });
    if (!(await group.count())) return null;
    const [, at, of] = ((await group.getAttribute("aria-label")) ?? "").match(
      /(\d+) of (\d+)/
    )!;
    return { at: Number(at), of: Number(of) };
  },

  async waitThought(page: Page) {
    await expect(page.getByText("Thought it through").last()).toBeVisible({
      timeout: 60_000,
    });
  },

  /** Wallet → "Return N sats to the wallet", until that return is over: the
   *  button gives way to "Returning" at once, and the sats move after it. */
  async returnCredit(page: Page) {
    await openWallet(page);
    const give = page.getByRole("button", {
      name: /^Return [\d,]+ sats to the wallet$/,
    });
    if (await give.isVisible()) {
      await give.click();
      await gone(give, 60_000);
      await gone(page.getByRole("status", { name: "Returning" }), 60_000);
    }
    await backToChats(page);
  },

  async waitError(page: Page) {
    await expect(page.locator('.rd-sys[role="alert"]').last()).toBeVisible({
      timeout: 60_000,
    });
  },

  fundByLink: (page: Page, appUrl: string, token: string) =>
    v2.fund(page, appUrl, token),

  async waitChats(page: Page, n: number) {
    const list = page.getByRole("navigation", { name: "Chats" });
    await until(
      async () => (await list.locator(".sb-go").count()) >= n,
      `${n} chats listed`,
      60_000
    );
  },

  /** Settings → Account → Other keys → Switch, there and back, until each balance shows. */
  async switchAccount(page: Page) {
    const was = await activeAccount(page);
    await openSettings(page, "account");
    await page
      .locator("#g-others")
      .getByRole("button", { name: "Switch" })
      .first()
      .click();
    await until(
      async () => ![null, was].includes(await activeAccount(page)),
      "the other key to be active"
    );
    await v2.loaded(page);
  },
};
