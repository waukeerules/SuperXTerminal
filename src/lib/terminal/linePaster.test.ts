/**
 * Tests for pastes typed a line at a time (linePaster.ts): the wait between lines, and what ends a paste before its
 * last line. The terminal is a list of what was typed, the session a number, and the clock vitest's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LinePaster, pastedLines } from "./linePaster";

/** What was typed, in order */
let typed: string[];
/** The session connected in the tab, or null */
let session: number | null;
let paster: LinePaster;

beforeEach(() => {
  vi.useFakeTimers();
  typed = [];
  session = 1;
  paster = new LinePaster((text) => typed.push(text), () => session);
});
afterEach(() => vi.useRealTimers());

describe("a paste with a wait between its lines", () => {
  it("is typed a line at a time, and one given meanwhile after it", async () => {
    paster.paste("a\r\nb\r\nc", 100);
    paster.paste("next", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(typed).toEqual(["a\r\n"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(typed).toEqual(["a\r\n", "b\r\n"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(typed).toEqual(["a\r\n", "b\r\n", "c", "next"]);
  });

  it("ends with its session: what's left isn't typed into the tab, nor into the session connected next", async () => {
    paster.paste("a\nb\nc", 100);
    await vi.advanceTimersByTimeAsync(0);
    session = null;
    await vi.advanceTimersByTimeAsync(100);
    session = 2;
    await vi.advanceTimersByTimeAsync(1000);
    expect(typed).toEqual(["a\n"]);
    // the new session's own pastes are typed
    paster.paste("show clock", 100);
    await vi.advanceTimersByTimeAsync(0);
    expect(typed).toEqual(["a\n", "show clock"]);
  });

  it("stops when told to, with those waiting behind it, and a later one is typed", async () => {
    paster.paste("a\nb", 100);
    paster.paste("c", 0);
    await vi.advanceTimersByTimeAsync(0);
    paster.stop();
    paster.paste("d", 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(typed).toEqual(["a\n", "d"]);
  });
});

it("a paste with no wait, or with no session, is typed whole", async () => {
  paster.paste("a\nb", 0);
  session = null;
  paster.paste("c\nd", 100);
  await vi.advanceTimersByTimeAsync(0);
  // the first was the session's, which has gone
  expect(typed).toEqual(["c\nd"]);
});

it("splits lines at Windows', the Mac's and old Mac line breaks, keeping empty ones", () => {
  expect(pastedLines("a\r\n\r\nb\nc\rd")).toEqual(["a\r\n", "\r\n", "b\n", "c\r", "d"]);
  expect(pastedLines("a\n")).toEqual(["a\n"]);
});
