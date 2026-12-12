// A tab's right-click menu: its Save session as... item, for a tab opened from a session or from Quick connect; its Tunnels... item, which shows the session's tunnels, or is greyed saying where to add
// them; Grid View, ticked while it's on; Paste on Right-Click, which every terminal follows (settings_save is stood in for by mockIPC); and the Close items, greyed by the tabs they'd close. The tab area is stood in for by an object with what the menu reads of it, the window by the menu's host.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockIPC } from "@tauri-apps/api/mocks";
import { tabMenu, type TabMenuHost } from "./tabMenu";
import type { TabArea } from "./TabArea";
import { onPrefsChanged, pref } from "../terminal/prefs";
import { settings } from "../settings/store.svelte";

/**
 * The menu of a terminal tab whose session opened these tunnels, in a window with Grid View on or off; with the
 * window's tunnels and Grid View callbacks
 */
function menuWith(tunnels: { kind: string; listen: string; to: string }[], grid = false, target: Record<string, unknown> = { kind: "session", store: "saved", id: "Web" }) {
  const tab = {
    id: "t1",
    title: "Web",
    acceptCommands: true,
    host: { tunnels, logPath: "/tmp/web.log", isEnded: false, isReconnecting: false, canReceiveCommands: true },
  };
  const tabs = {
    rdpHosts: new Map(),
    tabList: () => [tab],
    paramsOf: () => ({ target, local: false }),
    api: { getPanel: () => ({ group: { panels: [{ id: "t1" }] } }) },
    watchOf: () => ({ activity: false, silence: 0 }),
    groupCount: () => (grid ? 3 : 1),
    inGridView: () => grid,
    // the tab alone in its group; in Grid View, one of the window's three tiles
    closeScope: () => (grid ? [{ id: "t0" }, { id: "t1" }, { id: "t2" }] : [{ id: "t1" }]),
  } as unknown as TabArea;
  const host = { tabs, sessions: [], tunnels: vi.fn(), gridView: vi.fn(), saveQuickAs: vi.fn() } as unknown as TabMenuHost;
  const items = tabMenu(host, "t1");
  type Item = { label?: string; disabled?: string | boolean; checked?: boolean; action?: () => void };
  const named = (start: string) => items.find((i) => "label" in i && i.label!.startsWith(start)) as Item | undefined;
  const item = named("Tunnels...") as Item;
  return { item, named, saveQuickAs: host.saveQuickAs as ReturnType<typeof vi.fn>, tunnels: host.tunnels as ReturnType<typeof vi.fn>, gridView: host.gridView as ReturnType<typeof vi.fn> };
}

describe("a tab's Save session as... item", () => {
  it("saves a Quick connect tab as a session, from what was typed in the toolbar", () => {
    const quick = { kind: "quickConnect", protocol: "SSH", host: "10.0.0.1", username: "netops", password: "", profile: "Lab" };
    const { named, saveQuickAs } = menuWith([], false, quick);
    const item = named("Save session as...")!;
    expect(item.disabled).toBeFalsy();
    item.action!();
    expect(saveQuickAs).toHaveBeenCalledWith(quick, "Web");
  });

  it("is greyed for a Local Shell, which has nothing to save", () => {
    const { named } = menuWith([], false, { kind: "localShell" });
    expect(named("Save session as...")!.disabled).toBe("Only a tab opened from a session or Quick connect can be saved as one");
  });
});

describe("a tab's Tunnels... item", () => {
  it("shows the session's tunnels", () => {
    const { item, tunnels } = menuWith([{ kind: "local", listen: "8080", to: "localhost:80" }]);
    expect(item.disabled).toBeFalsy();
    item.action!();
    expect(tunnels).toHaveBeenCalledWith("t1");
  });

  it("is greyed for a session with none, saying where to add them", () => {
    const { item } = menuWith([]);
    expect(item.disabled).toBe("The session opened no tunnels: add them in Settings > Profiles > Tunnels");
  });
});

describe("a tab's Grid View item", () => {
  it("is ticked while Grid View is on, and turns it off; off, it turns it on", () => {
    const on = menuWith([], true);
    expect(on.named("Grid View")?.checked).toBe(true);
    on.named("Grid View")!.action!();
    expect(on.gridView).toHaveBeenCalledWith(false);
    // in a grid the tabs are joined by turning Grid View off, so Join All Tabs isn't offered as well
    expect(on.named("Join All Tabs")).toBeUndefined();
    const off = menuWith([], false);
    expect(off.named("Grid View")?.checked).toBe(false);
    off.named("Grid View")!.action!();
    expect(off.gridView).toHaveBeenCalledWith(true);
  });
});

describe("a tab's Paste on Right-Click item", () => {
  afterEach(() => {
    settings.terminalPrefs = {};
  });

  it("turns it on and off for every terminal, and is ticked while it's on", async () => {
    mockIPC((cmd, args) => (cmd === "settings_save" ? (args as { settings: unknown }).settings : null));
    const told: string[] = [];
    const stop = onPrefsChanged((prefs) => told.push(prefs.rightClickPaste));
    const item = () => menuWith([]).named("Paste on Right-Click")!;
    expect(item().checked).toBe(false);
    item().action!();
    await vi.waitFor(() => expect(told).toEqual(["true"]));
    expect(pref("rightClickPaste")).toBe("true");
    expect(item().checked).toBe(true);
    item().action!();
    await vi.waitFor(() => expect(told).toEqual(["true", "false"]));
    expect(item().checked).toBe(false);
    stop();
  });
});

describe("a tab's Close items", () => {
  it("in Grid View, where each tab is a tile of its own, close the window's other tabs, so they aren't greyed", () => {
    const { named } = menuWith([], true);
    expect(["Close others", "Close others to the right", "Close all"].map((label) => named(label)?.disabled)).toEqual([false, false, false]);
  });

  it("out of Grid View go by the tab's own group: greyed for a tab alone in it", () => {
    const { named } = menuWith([], false);
    expect(["Close others", "Close others to the right", "Close all"].map((label) => named(label)?.disabled)).toEqual([true, true, true]);
  });
});
