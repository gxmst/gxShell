import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { tabHostKey } from "./tabLayout";
import { TabBar } from "./TabBar";

const tabs: Tab[] = Array.from({ length: 12 }, (_, index) => ({
  id: `tab-${index + 1}`,
  profileId: `profile-${index + 1}`,
  title: `Server ${index + 1}`,
  state: "connected",
  type: "ssh",
}));

describe("TabBar overflow", () => {
  it("can find the seventh comparison target by path and opt into saved versions", () => {
    const docs = tabs.slice(0, 8).map((tab, i) => ({ ...tab, title: "notes-" + i, type: "markdown" as const, filePath: "/folder-" + i + "/notes.txt" }));
    const compare = vi.fn();
    render(<TabBar tabs={[...docs, { ...docs[0], id: "pdf", title: "pdf", filePath: "/doc.PDF" }]}
      activeTab={docs[7].id} profiles={[]} onActive={vi.fn()} onClose={vi.fn()} onReconnect={vi.fn()}
      dirtyTabIds={[docs[7].id]} onCompareDocuments={compare} />);
    const open = () => fireEvent.contextMenu(screen.getByRole("tab", { name: "notes-7" }));
    open();
    expect(screen.getAllByRole("menuitem", { name: /notes-/ })).toHaveLength(7);
    expect(screen.queryByRole("menuitem", { name: "pdf" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Compare saved versions" }));
    const input = screen.getByRole("textbox", { name: "Filter by name or path" });
    fireEvent.change(input, { target: { value: "folder-6" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(compare).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(compare).toHaveBeenCalledExactlyOnceWith(docs[7], docs[6], true);
    open();
    expect(screen.getByRole("menuitemcheckbox")).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByRole("menuitem", { name: "notes-0" }));
    expect(compare).toHaveBeenLastCalledWith(docs[7], docs[0], false);
  });

  it("opens a scoped pinned picker and switches back to the complete list", () => {
    render(<TabBar tabs={[{ ...tabs[0], pinned: true }, tabs[1], tabs[2]]} activeTab={tabs[0].id} profiles={[]} onActive={vi.fn()} onClose={vi.fn()} onReconnect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Pinned tabs" }));
    expect(screen.getByRole("dialog").querySelectorAll('.tab-overflow-main')).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "All tabs" }));
    expect(screen.getByRole("dialog").querySelectorAll('.tab-overflow-main')).toHaveLength(3);
  });

  it("separates pinned tabs and groups numbered terminals alongside documents", () => {
    const items: Tab[] = [
      { ...tabs[0], title: "Database", displayTitle: "Database · 1", profileId: "db" },
      { ...tabs[1], title: "Database", displayTitle: "Database · 2", profileId: "db", pinned: true },
      { ...tabs[2], title: "notes.md", type: "markdown", filePath: "/notes.md" },
    ];
    render(<TabBar tabs={items} activeTab={items[0].id} profiles={[{ id: "db", name: "Database", host: "db.test" } as any]} onActive={vi.fn()} onClose={vi.fn()} onReconnect={vi.fn()} />);
    expect(document.querySelector('.tabs-pinned-region [data-tab-id="tab-2"]')).not.toBeNull();
    expect(document.querySelector('.tabs-scroll[data-pinned="false"] [data-tab-id="tab-1"]')).not.toBeNull();
    expect(screen.getByRole("tab", { name: "Database · 1" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Database · 2" })).toBeInTheDocument();
    expect(document.querySelector('.tab-list-toggle .tab-count')).toHaveTextContent("3");
    expect(screen.getByRole("tab", { name: "Database · 1" }).querySelector('.tab-number')).toHaveTextContent("· 1");
    fireEvent.click(screen.getByRole("button", { name: "All tabs" }));
    const menu = screen.getByRole("dialog");
    expect(menu.querySelectorAll('.tab-overflow-group')).toHaveLength(2);
    expect(menu.querySelectorAll('.tab-kind')).toHaveLength(3);
    fireEvent.change(within(menu).getByRole("textbox"), { target: { value: "db.test" } });
    expect(menu.querySelectorAll('.tab-overflow-main')).toHaveLength(2);
  });

  it("keeps scoped navigation and close targets local while every host stays searchable", () => {
    const current = { ...tabs[0], title: "db", displayTitle: "db · 3", host: "new.test", endpointId: "new" };
    const previous = { ...current, id: "old", host: "old.test", displayTitle: "db · 1", endpointId: "old", unread: true };
    const same = { ...current, id: "same", displayTitle: "db · 5" };
    const items = [current, previous, same, { ...tabs[3], state: "error" }, { ...tabs[4], state: "disconnected" }];
    const props = {
      tabs: items, profiles: [], activeTab: current.id, onActive: vi.fn(), onClose: vi.fn(),
      onCloseMany: vi.fn(), onReconnect: vi.fn(), onHostScopeChange: vi.fn(),
    };
    const { rerender } = render(<TabBar {...props} />);
    const allTabs = screen.getByRole("button", { name: "All tabs" });
    fireEvent.click(allTabs);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Show tabs for new.test:22 only" }));
    expect(props.onHostScopeChange).toHaveBeenCalledWith(tabHostKey(current));
    expect(props.onActive).not.toHaveBeenCalled();

    rerender(<TabBar {...props} hostScope={tabHostKey(current)} />);
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(allTabs).toHaveTextContent("+3");
    expect(allTabs.title).toContain("Hidden tabs with new output: 1");
    expect(allTabs.title).toContain("Hidden tabs with errors or disconnections: 2");
    expect(allTabs.querySelector(".tab-unread-dot")).toBeInTheDocument();
    expect(allTabs.querySelector(".tab-hidden-issues")).toBeInTheDocument();
    const active = screen.getByRole("tab", { name: "db · 3" });
    fireEvent.keyDown(active, { key: "ArrowLeft" });
    expect(props.onActive).toHaveBeenLastCalledWith("same", { keepFocus: true });
    fireEvent.contextMenu(active);
    fireEvent.click(screen.getByRole("menuitem", { name: "Close other tabs" }));
    expect(props.onCloseMany).toHaveBeenCalledWith(["same"]);
    fireEvent.click(screen.getByRole("button", { name: "Terminal tools" }));
    expect(screen.getByRole("menuitem", { name: "Split horizontal" })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: "Four panes" })).toBeDisabled();

    fireEvent.click(allTabs);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByRole("button", { name: "Close db · 1" })).toBeNull();
    expect(dialog.getByRole("button", { name: "Close db · 3" })).toBeEnabled();
    const input = dialog.getByRole("textbox");
    fireEvent.change(input, { target: { value: "db · 1" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onActive).toHaveBeenLastCalledWith("old");
    fireEvent.click(screen.getByRole("button", { name: "Show all tabs (filtered to new.test:22)" }));
    expect(props.onHostScopeChange).toHaveBeenLastCalledWith("");
    rerender(<TabBar {...props} />);
    expect(screen.getAllByRole("tab")).toHaveLength(5);
    expect(allTabs.querySelector(".tab-unread-dot, .tab-hidden-issues")).toBeNull();
  });

  it("sends bulk close targets in visual order while preserving pinned tabs", () => {
    const onCloseMany = vi.fn();
    const items = [tabs[0], { ...tabs[1], pinned: true }, tabs[2], tabs[3]];
    render(<TabBar tabs={items} activeTab={items[0].id} profiles={[]} onActive={vi.fn()} onClose={vi.fn()} onCloseMany={onCloseMany} onReconnect={vi.fn()} />);
    const anchor = screen.getByRole("tab", { name: "Server 3" }).closest(".tab")!;
    fireEvent.contextMenu(anchor);
    fireEvent.click(screen.getByRole("menuitem", { name: "Close tabs to the right" }));
    expect(onCloseMany).toHaveBeenLastCalledWith(["tab-4"]);
    fireEvent.contextMenu(anchor);
    fireEvent.click(screen.getByRole("menuitem", { name: "Close other tabs" }));
    expect(onCloseMany).toHaveBeenLastCalledWith(["tab-1", "tab-4"]);
  });

  it("keeps custom names and full host details available for a single long tab", () => {
    const title = "Production / Shanghai / primary database / maintenance terminal";
    const profile = { id: "profile-1", name: "Database server", host: "db.example.test", username: "ops", port: 2222 } as any;
    const tab = { ...tabs[0], title };
    render(<TabBar tabs={[tab]} activeTab={tab.id} profiles={[profile]} onActive={vi.fn()} onClose={vi.fn()} onReconnect={vi.fn()} language="en" />);
    expect(screen.getByRole("tab").closest(".tab")).toHaveAttribute("title", `${title}\nDatabase server\nops@db.example.test:2222`);
    fireEvent.click(screen.getByRole("button", { name: "All tabs" }));
    const menu = screen.getByRole("dialog", { name: "All tabs" });
    expect(within(menu).getByRole("button", { name: title })).toHaveTextContent("ops@db.example.test:2222");
    fireEvent.change(within(menu).getByRole("textbox"), { target: { value: "db.example" } });
    expect(menu.querySelectorAll('.tab-overflow-main')).toHaveLength(1);
    fireEvent.change(within(menu).getByRole("textbox"), { target: { value: "missing" } });
    expect(within(menu).getByRole("status")).toHaveTextContent("No matching tabs");
  });

  it("offers a new independent terminal for a saved server", () => {
    const onNewTerminal = vi.fn();
    const saved = { ...tabs[0], profileId: "profile-1" };
    render(
      <TabBar tabs={[saved]} activeTab={saved.id} profiles={[{ id: "profile-1" } as any]} onActive={vi.fn()} onClose={vi.fn()} onReconnect={vi.fn()} onNewTerminal={onNewTerminal} language="en" />,
    );
    fireEvent.contextMenu(screen.getByRole("tab", { name: saved.title }).closest(".tab") as HTMLElement);
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Open in new terminal" }));
    expect(onNewTerminal).toHaveBeenCalledWith(saved);
  });

  it("hides the host terminal shortcut in the New menu for an attached session with a saved profile", () => {
    const host = tabs[0];
    const attached = { ...host, id: "exec-1", title: "Docker shell" };
    const profile = new types.Profile({ id: host.profileId, name: host.title });
    render(<TabBar tabs={[host, attached]} activeTab={attached.id} profiles={[profile]} language="en"
      onActive={vi.fn()} onClose={vi.fn()} onReconnect={vi.fn()} onNewTerminal={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "New" }));
    const menu = within(screen.getByRole("menu"));
    expect(menu.getByRole("menuitem", { name: "SSH Connection" })).toBeEnabled();
    expect(menu.queryByRole("menuitem", { name: "Open in new terminal" })).toBeNull();
  });

  it("keeps every tab available through the compact strip and all-tabs menu", () => {
    const onActive = vi.fn();
    const onClose = vi.fn();

    render(
      <TabBar
        tabs={tabs}
        activeTab="tab-1"
        profiles={[]}
        onActive={onActive}
        onClose={onClose}
        onReconnect={vi.fn()}
        language="en"
      />,
    );

    expect(screen.getAllByRole("tab")).toHaveLength(12);
    expect(document.querySelectorAll(".tab")).toHaveLength(12);

    fireEvent.click(screen.getByRole("button", { name: "All tabs" }));
    const menu = screen.getByRole("dialog", { name: "All tabs" });
    expect(menu.querySelectorAll('.tab-overflow-main')).toHaveLength(12);
    fireEvent.click(within(menu).getByRole("button", { name: "Server 12" }));
    expect(onActive).toHaveBeenLastCalledWith("tab-12");

    fireEvent.click(screen.getByRole("button", { name: "All tabs" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "All tabs" })).getByRole("button", { name: "Close Server 2" }));
    expect(onClose).toHaveBeenCalledWith("tab-2");
  });

  it("supports tab-arrow navigation and closes menus with Escape", () => {
    const onActive = vi.fn();
    render(
      <TabBar
        tabs={tabs.slice(0, 3)}
        activeTab="tab-1"
        profiles={[]}
        onActive={onActive}
        onClose={vi.fn()}
        onReconnect={vi.fn()}
        language="en"
      />,
    );

    // Arrow navigation keeps the focus on the strip: the caller is told not to
    // move it into the terminal, so the next arrow key reaches the next tab
    // instead of the shell.
    fireEvent.keyDown(screen.getByRole("tab", { name: "Server 1" }), { key: "ArrowRight" });
    expect(onActive).toHaveBeenLastCalledWith("tab-2", { keepFocus: true });
    expect(screen.getByRole("tab", { name: "Server 2" })).toHaveFocus();

    const allTabs = screen.getByRole("button", { name: "All tabs" });
    fireEvent.click(allTabs);
    expect(screen.getByRole("dialog", { name: "All tabs" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "All tabs" })).not.toBeInTheDocument();
  });

  it("keeps terminal tools and other action menus mutually exclusive", () => {
    render(
      <TabBar
        tabs={tabs.slice(0, 3)}
        activeTab="tab-1"
        profiles={[]}
        onActive={vi.fn()}
        onClose={vi.fn()}
        onReconnect={vi.fn()}
        language="en"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Terminal tools" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All tabs" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "All tabs" })).toBeInTheDocument();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])("leaves IME candidate confirmation and cancellation to the input method: %j", (composition) => {
    const onActive = vi.fn();
    render(<TabBar tabs={tabs} activeTab="tab-1" profiles={[]} onActive={onActive} onClose={vi.fn()} onReconnect={vi.fn()} language="zh-CN" />);
    fireEvent.click(screen.getByRole("button", { name: "全部标签" }));
    const dialog = screen.getByRole("dialog", { name: "全部标签" });
    const input = within(dialog).getByRole("textbox");
    input.focus();
    fireEvent.keyDown(input, { key: "Enter", ...composition });
    fireEvent.keyDown(input, { key: "Escape", ...composition });
    fireEvent.keyDown(input, { key: "ArrowDown", ...composition });
    expect(dialog).toBeInTheDocument();
    expect(input).toHaveFocus();
    expect(onActive).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", isComposing: false, keyCode: 13 });
    expect(onActive).toHaveBeenCalledWith("tab-1");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("moves through filtered results with arrows and Home/End without activating until selected", () => {
    const onActive = vi.fn();
    render(<TabBar tabs={tabs} activeTab="tab-1" profiles={[]} onActive={onActive} onClose={vi.fn()} onReconnect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "All tabs" }));
    const dialog = screen.getByRole("dialog", { name: "All tabs" });
    const input = within(dialog).getByRole("textbox");
    fireEvent.change(input, { target: { value: "Server 1" } });
    const first = within(dialog).getByRole("button", { name: "Server 1" });
    const second = within(dialog).getByRole("button", { name: "Server 10" });
    const last = within(dialog).getByRole("button", { name: "Server 12" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "End" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Home" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(last).toHaveFocus();
    expect(onActive).not.toHaveBeenCalled();
    fireEvent.click(last);
    expect(onActive).toHaveBeenCalledWith("tab-12");
  });

  it("surfaces unread output and exposes rename, pin, and middle-click close actions", () => {
    const tab = { ...tabs[0], unread: true };
    const onClose = vi.fn();
    const onRename = vi.fn();
    const onTogglePin = vi.fn();
    render(
      <TabBar
        tabs={[tab]}
        activeTab="other-tab"
        profiles={[]}
        onActive={vi.fn()}
        onClose={onClose}
        onReconnect={vi.fn()}
        onRename={onRename}
        onTogglePin={onTogglePin}
        language="en"
      />,
    );

    const tabButton = screen.getByRole("tab", { name: "Server 1" });
    const tabElement = tabButton.closest<HTMLElement>(".tab");
    expect(tabElement).not.toBeNull();
    expect(tabElement).toHaveClass("tab-unread");
    expect(within(tabElement as HTMLElement).getByTitle("New output")).toBeInTheDocument();

    fireEvent.contextMenu(tabElement as HTMLElement);
    const contextMenu = screen.getByRole("menu");
    fireEvent.click(within(contextMenu).getByRole("menuitem", { name: "Rename tab" }));
    expect(onRename).toHaveBeenCalledWith(tab);

    fireEvent.contextMenu(tabElement as HTMLElement);
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Pin tab" }));
    expect(onTogglePin).toHaveBeenCalledWith(tab);

    fireEvent.mouseDown(tabElement as HTMLElement, { button: 1 });
    expect(onClose).toHaveBeenCalledWith("tab-1");
  });
});

// The strip's labels used to be `lang === "zh-CN" ? ... : ...` ternaries. The
// English wording is unchanged, so only a zh-CN assertion proves the locale
// actually reaches them.
describe("TabBar locale", () => {
  it("labels the tab strip and its context menu in the requested locale", () => {
    const tab = { ...tabs[0], pinned: true, unread: true } as Tab;
    render(
      <TabBar
        tabs={[tab]}
        activeTab="tab-2"
        profiles={[{ id: "profile-1" } as any]}
        onActive={vi.fn()}
        onClose={vi.fn()}
        onReconnect={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
        onNewTerminal={vi.fn()}
        language="zh-CN"
      />,
    );

    expect(screen.getByRole("tablist", { name: "打开的标签" })).toBeInTheDocument();
    expect(screen.getByLabelText("已固定")).toBeInTheDocument();
    expect(screen.getByTitle("有新输出")).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByRole("tab").closest(".tab") as HTMLElement);
    const menu = screen.getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "在新终端打开" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "重命名标签" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "取消固定" })).toBeInTheDocument();
  });
});
