/**
 * Paste check, as SuperXPuTTY's TerminalControl and dlgPasteCheck: a paste of "pasteLines" lines or more (2 by default;
 * 0 never) is shown first, in a window where it can be changed, and typed only on Paste. How long to wait between its
 * lines ("pasteLineDelay") can be changed there for that paste; linePaster.ts does the waiting.
 */
import { pref } from "./prefs";

/** A paste to type: its text, and the milliseconds to wait between its lines */
export interface Paste {
  text: string;
  lineDelay: number;
}

/** The paste being checked, if any (PasteCheck.svelte shows it) */
export const pasting = $state<{ current: { text: string; session: string; resolve: (paste: Paste | null) => void } | null }>({
  current: null,
});

/** How many lines a paste is, as PasteLineCount: CR LF and CR are line breaks, one at the end doesn't count */
export function pasteLineCount(text: string): number {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  return Math.max(1, lines.split("\n").length);
}

/** How many lines a paste is checked from, as Settings > Terminal says; 0 for never */
export function pasteThreshold(): number {
  return parseInt(pref("pasteLines"), 10) || 0;
}

/** Whether a paste is checked first (ShouldCheckPaste) */
export function shouldCheckPaste(text: string): boolean {
  const threshold = pasteThreshold();
  return threshold > 0 && pasteLineCount(text) >= threshold;
}

/** The longest wait between a paste's lines, in milliseconds */
export const MAX_LINE_DELAY = 10000;

/** The milliseconds to wait between a paste's lines, as Settings > Terminal says */
export function lineDelay(): number {
  return parseInt(pref("pasteLineDelay"), 10) || 0;
}

/** What to paste into `session`: the text as it is, as changed in the window, or null if cancelled */
export function checkPaste(text: string, session: string): Promise<Paste | null> {
  if (!shouldCheckPaste(text)) return Promise.resolve({ text, lineDelay: lineDelay() });
  return new Promise((resolve) => {
    const show = () => {
      // one at a time, as the window is modal
      if (pasting.current) {
        setTimeout(show, 100);
        return;
      }
      pasting.current = { text, session, resolve };
    };
    show();
  });
}
