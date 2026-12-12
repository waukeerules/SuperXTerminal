// The Paste window in the main window (npm run test:browser; fixtures/window.ts stands in for the Rust side), opened
// by a real right-click in the Local Shell's terminal with Paste on Right-Click on, in the engines the app runs in:
// that it opens complete, with nothing drawn in its place first, that the keyboard is on Paste and seen to be, and
// that what's typed after it goes to the terminal rather than to the hidden window's editor.
import { expect, test, type Page } from "@playwright/test";

/** What the clipboard holds */
const CLIPBOARD = "conf t\ninterface gi1/0/24\n no shutdown\nend";

/** Show the main window with Paste on Right-Click on, and wait for its terminal and the Paste window made ahead */
async function showWindow(page: Page) {
  await page.goto("/tests/browser/fixtures/window.html");
  await page.evaluate(async (clipboard) => {
    const { showWindow } = await import(/* @vite-ignore */ "/tests/browser/fixtures/window.ts");
    (window as any).shown = showWindow({ terminalPrefs: { rightClickPaste: "true" } }, { clipboard, starts: true });
  }, CLIPBOARD);
  await expect(page.getByRole("tab", { name: "Local Shell" })).toBeVisible();
  await expect(terminal(page)).toBeVisible();
  await expect(page.locator('iframe[title="Text to paste"]:not(.hidden)')).toHaveCount(1, { timeout: 15000 });
}

/** The Local Shell's terminal, and the Paste window */
const terminal = (page: Page) => page.frameLocator('iframe[src*="/web/terminal/"]').first().locator("#terminal .xterm-screen");
const dialog = (page: Page) => page.getByRole("dialog", { name: "Paste" });
/** The lines the window's editor shows */
const lines = (page: Page) => page.frameLocator('iframe[title="Text to paste"]').locator(".view-line");

/** Right-click in the terminal as a hand does: the button is let go a moment after it's pressed */
async function rightClick(page: Page) {
  const box = (await terminal(page).boundingBox())!;
  await page.mouse.move(box.x + 80, box.y + 60);
  await page.mouse.down({ button: "right" });
  await page.waitForTimeout(80);
  await page.mouse.up({ button: "right" });
}

test("opens with its text and line numbers at once, the same each time, with no plain box drawn first", async ({ page }) => {
  await showWindow(page);
  for (let time = 0; time < 2; time++) {
    // every frame the window is seen in, from its first: whether the plain box stood in, and the editor's lines
    await page.evaluate(() => {
      const frames: { plain: boolean; numbers: number }[] = ((window as any).frames_ = []);
      const look = () => {
        const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Paste"]');
        if (dialog && getComputedStyle(dialog).visibility === "visible") {
          const editor = dialog.querySelector("iframe")!;
          frames.push({ plain: !!dialog.querySelector("textarea"), numbers: editor.contentDocument!.querySelectorAll(".line-numbers").length });
        }
        if (frames.length < 20) requestAnimationFrame(look);
      };
      look();
    });
    await rightClick(page);
    await expect(dialog(page)).toBeVisible();
    await expect(lines(page)).toHaveCount(4);
    await expect.poll(() => page.evaluate(() => (window as any).frames_.length)).toBe(20);
    const frames: { plain: boolean; numbers: number }[] = await page.evaluate(() => (window as any).frames_);
    expect(frames.some((f) => f.plain)).toBe(false);
    // the text goes to the editor's page by message: there within a frame or two, too soon to be seen
    expect(frames.findIndex((f) => f.numbers === 4)).toBeLessThanOrEqual(3);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
  }
});

test("has the keyboard on Paste after a right-click, shown with a ring, and gives it back to the terminal", async ({ page }) => {
  await showWindow(page);
  await rightClick(page);
  const paste = dialog(page).getByRole("button", { name: "Paste" });
  await expect(paste).toBeFocused();
  // still there once the click is long over
  await page.waitForTimeout(400);
  await expect(paste).toBeFocused();
  expect(await paste.evaluate((b) => getComputedStyle(b).outlineStyle)).toBe("solid");

  // pasted from the editor, which has the keyboard then
  await lines(page).first().click();
  await page.keyboard.press("Control+Enter");
  await expect(dialog(page)).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("src") ?? "")).toContain("/web/terminal/");
  await page.keyboard.type("exit");
  // the next paste is the clipboard's, with nothing typed meanwhile in it
  await rightClick(page);
  await expect(dialog(page)).toBeVisible();
  await expect(lines(page)).toHaveCount(4);
  await expect(lines(page).first()).toHaveText("conf t");
});
