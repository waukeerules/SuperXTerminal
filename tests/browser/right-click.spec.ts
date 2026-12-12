// Paste on Right-Click in the terminal page (public/web/terminal/rightClick.js): what the right button, with Ctrl or
// Shift or while a program uses the mouse, and the Menu key do. The host is stood in for by the page itself, which
// keeps the messages sent to it: "pasteRequest" for a paste, "menu" when the host draws the menu, "input" for what
// the program in the terminal is sent.
import { expect, test, type Page } from "@playwright/test";

/** Open the terminal with Paste on Right-Click on or off, keeping what it sends the host */
async function openTerminal(page: Page, rightClickPaste: boolean, hostMenu = false) {
  await page.goto("/web/terminal/index.html");
  await page.waitForFunction(() => !!(window as any).terminalDev);
  await page.evaluate(([on, hostMenu]) => {
    (window as any).sent = [];
    window.addEventListener("message", (e) => { if (e.data?.channel === "sxt-page") (window as any).sent.push(e.data.message); });
    const prefs = on ? { rightClickPaste: "true" } : {};
    (window as any).terminalDev.message({ type: "config", prefs, themes: [{ name: "PuTTY", colors: {} }], hostMenu });
  }, [rightClickPaste, hostMenu]);
  await page.waitForFunction(() => (window as any).terminalDev.term.cols > 2);
}

/** Right-click in the terminal, with a key held or none */
const rightClick = (page: Page, held: ("Control" | "Shift")[] = []) =>
  page.locator("#terminal").click({ button: "right", modifiers: held, position: { x: 60, y: 60 } });

/** How many messages of a type the host has been sent, once those on their way have come */
async function count(page: Page, type: string): Promise<number> {
  await page.waitForTimeout(150);
  return page.evaluate((type) => (window as any).sent.filter((m: any) => m.type === type).length, type);
}

/** Have the program in the terminal ask for the mouse, as vim and tmux do */
async function takeTheMouse(page: Page) {
  await page.evaluate(() => (window as any).terminalDev.feedText("\x1b[?1000h\x1b[?1006h"));
  await expect.poll(() => page.evaluate(() => (window as any).terminalDev.term.modes.mouseTrackingMode)).not.toBe("none");
}

test("a right-click opens the menu, until Paste on Right-Click is chosen there", async ({ page }) => {
  await openTerminal(page, false);
  await rightClick(page);
  await expect(page.locator("#menu")).toBeVisible();
  expect(await count(page, "pasteRequest")).toBe(0);
  await page.locator("#menu .item", { hasText: "Paste on Right-Click" }).click();
  await rightClick(page);
  await expect(page.locator("#menu")).toBeHidden();
  expect(await count(page, "pasteRequest")).toBe(1);
});

test("with it on, a right-click pastes once and typing still goes to the terminal", async ({ page }) => {
  await openTerminal(page, true);
  await rightClick(page);
  await expect(page.locator("#menu")).toBeHidden();
  expect(await count(page, "pasteRequest")).toBe(1);
  await page.keyboard.type("x");
  expect(await count(page, "input")).toBe(1);
});

test("with it on, Ctrl+right-click opens the menu, the page's or the host's, and pastes nothing", async ({ page }) => {
  await openTerminal(page, true);
  await rightClick(page, ["Control"]);
  await expect(page.locator("#menu")).toBeVisible();
  expect(await count(page, "pasteRequest")).toBe(0);

  await openTerminal(page, true, true);
  await rightClick(page, ["Control"]);
  expect(await count(page, "menu")).toBe(1);
  expect(await count(page, "pasteRequest")).toBe(0);
});

test("with it on, the Menu key opens the menu and pastes nothing", async ({ page, browserName }) => {
  // WebKit is the Mac's, whose keyboards have no Menu key
  test.skip(browserName !== "chromium", "no Menu key in WebKit");
  await openTerminal(page, true);
  await page.locator("#terminal").click({ position: { x: 60, y: 60 } });
  await page.keyboard.press("ContextMenu");
  await expect(page.locator("#menu")).toBeVisible();
  expect(await count(page, "pasteRequest")).toBe(0);
});

test("with it on, a program using the mouse gets the right-click and no paste", async ({ page }) => {
  await openTerminal(page, true);
  await takeTheMouse(page);
  await rightClick(page);
  // the button going down and up, as xterm.js reports them
  expect(await count(page, "input")).toBe(2);
  expect(await count(page, "pasteRequest")).toBe(0);
  await expect(page.locator("#menu")).toBeHidden();
});

test("with it on, Shift+right-click pastes though a program uses the mouse, where Shift keeps the click from it", async ({ page }) => {
  await openTerminal(page, true);
  await takeTheMouse(page);
  await rightClick(page, ["Shift"]);
  // either the program is sent the click (the Mac) or it's pasted (Windows and Linux), never both
  const toProgram = (await count(page, "input")) > 0;
  expect(toProgram).toBe(await page.evaluate(() => /Mac/.test(navigator.platform)));
  expect(await count(page, "pasteRequest")).toBe(toProgram ? 0 : 1);
});
