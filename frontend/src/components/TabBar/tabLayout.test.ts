import { describe, expect, it } from "vitest";
import type { Tab } from "../../types";
import { closeTabTargets, filterTabsByHost, orderTabs, selectStripTabs, tabHostKey, TerminalLabels } from "./tabLayout";

const tab = (id: string, extra: Partial<Tab> = {}): Tab => ({ id, profileId: "db", title: "Database", state: "connected", runtimeId: `db:${id}`, ...extra });

describe("tab presentation", () => {
  it("scopes child shells and remote documents to the connection's actual endpoint", () => {
    const host = tab("a", { endpointId: "current" });
    const child = tab("exec-child", { endpointId: "current" });
    const remote = tab("config", { endpointId: "current", type: "markdown", markdownSource: "remote" });
    const local = tab("notes", { endpointId: "current", type: "markdown", markdownSource: "local" });
    const other = tab("old", { endpointId: "previous" });
    const legacy = tab("legacy");
    const all = [host, local, other, remote, child, legacy];
    expect(filterTabsByHost(all, "")).toBe(all);
    expect(filterTabsByHost(all, tabHostKey(host))).toEqual([host, remote, child]);
    expect(filterTabsByHost(all, tabHostKey(other))).toEqual([other]);
    expect(filterTabsByHost(all, "db")).toEqual([legacy]);
    expect(tabHostKey(local)).toBe("");
    expect(tabHostKey(tab("shell", { local: true }))).toBe("");
  });

  it("keeps numbers across pin/reorder/reconnect and removal without replacing custom names", () => {
    const registry = new TerminalLabels();
    const first = tab("a");
    const second = tab("b");
    expect(registry.labels([first]).get("a")).toBe("Database");
    expect([...registry.labels([first, second]).values()]).toEqual(["Database · 1", "Database · 2"]);
    expect(registry.labels([{ ...second, pinned: true }, first]).get("b")).toBe("Database · 2");
    const reconnected = { ...second, id: "reconnected", workbenchId: second.id };
    expect(registry.labels([reconnected, first]).get("reconnected")).toBe("Database · 2");
    expect(registry.labels([reconnected]).get("reconnected")).toBe("Database · 2");
    expect(registry.labels([tab("new-session", { runtimeId: second.runtimeId })]).get("new-session")).toBe("Database · 3");
    expect(registry.labels([second, tab("c", { title: "Maintenance", customTitle: true })]).get("c")).toBe("Maintenance");
  });

  it("uses visual order for close-right and always preserves pinned tabs", () => {
    const tabs = orderTabs([tab("a"), tab("p", { pinned: true }), tab("b"), tab("c")]);
    expect(tabs.map((tab) => tab.id)).toEqual(["p", "a", "b", "c"]);
    expect(closeTabTargets(tabs, "b", "right")).toEqual(["c"]);
    expect(closeTabTargets(tabs, "b", "others")).toEqual(["a", "c"]);
    expect(closeTabTargets(tabs, "p", "right")).toEqual(["a", "b", "c"]);
    expect(closeTabTargets(tabs, "missing", "others")).toEqual([]);
  });

  it("keeps earlier slots stable when showing a hidden active tab in either group", () => {
    const pinned = [tab("p1"), tab("p2"), tab("p3")];
    const regular = [tab("a"), tab("b"), tab("c"), tab("d")];
    expect(selectStripTabs(pinned, regular, "d", 7, false)).toEqual({ pinned, regular });
    expect(selectStripTabs(pinned, regular, "d", 5, false)).toEqual({ pinned: pinned.slice(0, 2), regular: [regular[0], regular[1], regular[3]] });
    expect(selectStripTabs(pinned, regular, "p3", 5, false)).toEqual({ pinned: [pinned[0], pinned[2]], regular: regular.slice(0, 3) });
  });

  it("uses spare regular slots for pins and gives a single slot to the active tab", () => {
    const pinned = [tab("p1"), tab("p2"), tab("p3"), tab("p4")];
    const regular = [tab("a")];
    expect(selectStripTabs(pinned, regular, "p4", 4, false)).toEqual({ pinned: [pinned[0], pinned[1], pinned[3]], regular });
    expect(selectStripTabs(pinned, regular, "a", 1, false)).toEqual({ pinned: [], regular });
    expect(selectStripTabs(pinned, regular, "p4", 1, false)).toEqual({ pinned: [pinned[3]], regular: [] });
  });

  it("gives the active pin a title even when its group uses the compact picker", () => {
    const pinned = [tab("p1"), tab("p2")];
    const regular = [tab("a"), tab("b"), tab("c")];
    expect(selectStripTabs(pinned, regular, "c", 2, true)).toEqual({ pinned: [], regular: [regular[0], regular[2]] });
    expect(selectStripTabs(pinned, regular, "p2", 2, true)).toEqual({ pinned: [pinned[1]], regular: [regular[0]] });
  });
});
