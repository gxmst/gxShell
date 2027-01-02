import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import { tabHostKey } from "../TabBar/tabLayout";
import { Sidebar } from "./Sidebar";

// The containers drawer is the cheapest way to reach a session-scoped panel:
// it loads on mount and reports a failed load through onNotify.
const appMocks = vi.hoisted(() => ({
  getLatestMetrics: vi.fn((_sessionID: string) => Promise.resolve(undefined)),
  listContainers: vi.fn(
    (_sessionId: string, _showAll?: boolean): Promise<types.ContainerInfo[]> => Promise.resolve([]),
  ),
}));

vi.mock("../../../wailsjs/go/app/App", () => ({
  PingHost: vi.fn(),
  TraceRoute: vi.fn(),
  UpdateSidebarLayout: vi.fn(() => Promise.resolve()),
  GetLatestMetrics: appMocks.getLatestMetrics,
  ListContainers: appMocks.listContainers,
}));

vi.mock("../../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn(() => () => undefined),
  EventsOff: vi.fn(),
}));

function deferred<T>() {
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((_resolve, rejectPromise) => { reject = rejectPromise; });
  return { promise, reject };
}

const profile = (id: string, extra: Partial<types.Profile> = {}) => new types.Profile({
  id,
  name: id,
  group: "",
  host: `${id}.test`,
  port: 22,
  username: "root",
  authType: "agent",
  rememberPassword: false,
  description: "",
  tags: [],
  favorite: false,
  cliEnabled: false,
  tunnels: [],
  autoReconnect: false,
  ...extra,
});

const profiles = [
  profile("web-1", { group: "Prod", favorite: true, lastConnectedAt: "2026-08-20T10:00:00Z" }),
  profile("web-2", { group: "Prod" }),
  profile("scratch"),
];

function renderSidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const props = {
    collapsed: false,
    setCollapsed: vi.fn(),
    setCtxMenu: vi.fn(),
    drawer: "monitor" as const,
    setDrawer: vi.fn(),
    profiles,
    commands: [],
    settings: null,
    appInfo: {},
    remotePath: "/",
    remoteFiles: [],
    sftpBusy: false,
    onNewProfile: vi.fn(),
    onQuickConnect: vi.fn(),
    onEditProfile: vi.fn(),
    onConnectProfile: vi.fn(),
    onToggleFavorite: vi.fn(),
    onDeleteProfile: vi.fn(),
    onImportProfiles: vi.fn(),
    onImportOpenSSH: vi.fn(),
    onExportProfiles: vi.fn(),
    onOpenSearch: vi.fn(),
    onStartMonitor: vi.fn(),
    onRefreshSftp: vi.fn(),
    onNotify: vi.fn(),
    onRunCommand: vi.fn(),
    onRunCommandInSession: vi.fn(),
    onRunCommandAll: vi.fn(),
    onEditCommand: vi.fn(),
    onDeleteCommand: vi.fn(),
    onNewCommand: vi.fn(),
    onSaveSettings: vi.fn(),
    onOpenData: vi.fn(),
    onOpenLog: vi.fn(),
    onPlayRecording: vi.fn(),
    getTerminalLines: vi.fn(() => ""),
    activeTabId: "",
    tabs: [],
    ...overrides,
  };
  return { props, ...render(<Sidebar {...props} />) };
}

describe("Sidebar shell", () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  // Regression guard for a refactor that deleted the CSS of the brand row, the
  // nav pill strip and the group tabs while the markup still rendered them. The
  // rail is now the single navigation surface, so those nodes must be gone.
  it("navigates from the activity rail and keeps no second nav surface", () => {
    const { container, props } = renderSidebar();

    const rail = screen.getByRole("navigation");
    expect(within(rail).getAllByRole("button")).toHaveLength(7);
    expect(container.querySelector(".brand-row")).toBeNull();
    expect(container.querySelector(".nav-strip")).toBeNull();
    expect(container.querySelector(".group-tabs")).toBeNull();
    expect(container.querySelector(".drawer-hero")).toBeNull();

    fireEvent.click(within(rail).getByRole("button", { name: "Files" }));
    expect(props.setDrawer).toHaveBeenCalledWith("sftp");
    fireEvent.click(within(rail).getByRole("button", { name: "Documents" }));
    expect(props.setDrawer).toHaveBeenLastCalledWith("documents");
  });

  it("folds the panel when the section already showing is clicked again", () => {
    const { props } = renderSidebar();
    const rail = screen.getByRole("navigation");

    fireEvent.click(within(rail).getByRole("button", { name: "Connect" }));
    expect(props.setCollapsed).toHaveBeenCalledWith(true);
    expect(props.setDrawer).not.toHaveBeenCalled();
  });

  // The rail stays visible while collapsed, which is what makes it possible to
  // come back: clicking a section unfolds instead of switching invisibly.
  it("unfolds when a section is picked while collapsed", () => {
    const { props } = renderSidebar({ collapsed: true });

    fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name: "Tools" }));
    expect(props.setDrawer).toHaveBeenCalledWith("commands");
    expect(props.setCollapsed).toHaveBeenCalledWith(false);
  });

  it("lists profiles by group without duplicating favorites or recents and switches segments cleanly", () => {
    const { container } = renderSidebar();

    expect(screen.getByText("Servers")).toBeInTheDocument();
    expect(container.querySelector(".panel-head-count")?.textContent).toBe("3");

    const addButton = screen.getByRole("button", { name: "New connection" });
    expect(addButton).toHaveClass("panel-head-icon-only");
    expect(addButton.textContent).toBe("");

    const headings = Array.from(container.querySelectorAll(".srv-group-head"))
      .map((node) => node.querySelector(".srv-group-title")?.textContent);
    expect(headings).toEqual(["Prod", "Default"]);

    // No duplicate shortcut rows when viewing All.
    expect(screen.getAllByText("web-1")).toHaveLength(1);
    expect(screen.getAllByText("web-2")).toHaveLength(1);

    fireEvent.click(screen.getByRole("tab", { name: "Favorites" }));
    expect(container.querySelectorAll(".srv-group")).toHaveLength(0);
    expect(screen.getAllByText("web-1")).toHaveLength(1);
    expect(screen.queryByText("web-2")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Recent" }));
    expect(screen.getAllByText("web-1")).toHaveLength(1);
    expect(screen.queryByText("scratch")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "All" }));
    expect(screen.getByText("web-2")).toBeInTheDocument();
  });

  it("re-enters the server list when switching segments", () => {
    const { container } = renderSidebar();
    const panel = container.querySelector(".server-list");
    const initialContent = panel?.querySelector(".server-list-transition");

    fireEvent.click(screen.getByRole("tab", { name: "Favorites" }));

    const nextContent = panel?.querySelector(".server-list-transition");
    expect(nextContent).not.toBe(initialContent);
    expect(nextContent).toHaveClass("ui-enter");
  });

  it("filters servers inline across folded groups and highlights the active row", () => {
    const { container } = renderSidebar({
      active: { id: "session-1", profileId: "web-1", title: "web-1", state: "connected", type: "ssh" },
    });

    const activeRow = container.querySelector(".server-row-active");
    expect(activeRow?.textContent).toContain("web-1");

    const prodHeader = container.querySelectorAll(".srv-group-head")[0] as HTMLElement;
    fireEvent.click(prodHeader);
    expect(screen.queryByText("web-2")).toBeNull();

    const filterInput = screen.getByLabelText("Filter servers");
    fireEvent.change(filterInput, { target: { value: "web-2" } });
    expect(screen.getByText("web-2")).toBeInTheDocument();
    expect(screen.queryByText("scratch")).toBeNull();

    fireEvent.change(filterInput, { target: { value: "not-found" } });
    expect(screen.getByText("No matching servers.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(screen.getByText("scratch")).toBeInTheDocument();
  });

  it("navigates matching servers without connecting during search or IME composition", () => {
    const { container, props } = renderSidebar({ profiles: [
      profile("db-10", { host: "db10.test", tags: ["warehouse"] }),
      profile("db-2", { host: "db2.test", tags: ["warehouse"] }),
      profile("other"),
    ] });
    const filter = screen.getByLabelText("Filter servers");
    filter.focus();
    fireEvent.change(filter, { target: { value: "root@db2.test:22" } });
    expect(container.querySelectorAll(".server-row")).toHaveLength(1);
    fireEvent.change(filter, { target: { value: "warehouse" } });
    const rows = container.querySelectorAll(".server-row-main");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("db-2");
    fireEvent.keyDown(filter, { key: "Enter", isComposing: true });
    expect(filter).toHaveFocus();
    fireEvent.keyDown(filter, { key: "Enter" });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[0], { key: "ArrowDown" });
    expect(rows[1]).toHaveFocus();
    fireEvent.contextMenu(rows[1]);
    expect(props.setCtxMenu).toHaveBeenCalledTimes(1);
    expect(props.onConnectProfile).not.toHaveBeenCalled();
    fireEvent.keyDown(rows[1], { key: "Escape" });
    expect(filter).toHaveValue("");
    expect(filter).toHaveFocus();
  });

  it("filters main tabs independently of connecting and excludes detached or stale endpoints", () => {
    const saved = profile("db", { endpointId: "current" });
    const live = { id: "live", profileId: saved.id, endpointId: saved.endpointId, title: saved.name, state: "connected" };
    const prior = { ...live, id: "prior", endpointId: "old" };
    const { props, rerender } = renderSidebar({
      profiles: [saved], tabs: [live, prior], mainTabs: [prior], onHostScopeChange: vi.fn(),
      profileStates: { db: { state: "connected", count: 1 } },
    });
    expect(screen.queryByRole("button", { name: "Show tabs for db only" })).toBeNull();
    rerender(<Sidebar {...props} mainTabs={[prior, live]} />);
    const toggle = screen.getByRole("button", { name: "Show tabs for db only" });
    expect(toggle).toHaveTextContent("1");
    fireEvent.click(toggle);
    expect(props.onHostScopeChange).toHaveBeenLastCalledWith(tabHostKey(live));
    expect(props.onConnectProfile).not.toHaveBeenCalled();
    rerender(<Sidebar {...props} mainTabs={[live]} hostScope={tabHostKey(live)} />);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(toggle);
    expect(props.onHostScopeChange).toHaveBeenLastCalledWith("");
    fireEvent.click(screen.getByRole("button", { name: "Connect db, Connected" }));
    expect(props.onConnectProfile).toHaveBeenCalledWith(saved);
  });

  it("folds and unfolds a group from its sticky header", () => {
    const { container } = renderSidebar();
    const prod = container.querySelectorAll(".srv-group")[0];
    const header = prod.querySelector(".srv-group-head") as HTMLElement;

    expect(prod.querySelectorAll(".server-row")).toHaveLength(2);
    expect(header.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(header);
    expect(prod.querySelectorAll(".server-row")).toHaveLength(0);
    expect(header.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(header);
    expect(prod.querySelectorAll(".server-row")).toHaveLength(2);
  });

  it("preserves saved group folds while filtering temporarily expands matches", () => {
    const { container } = renderSidebar();
    const header = container.querySelector(".srv-group-head") as HTMLButtonElement;
    fireEvent.click(header);
    const savedFold = localStorage.getItem("gx:foldedServerGroups");
    expect(savedFold).toContain("group:Prod");
    const filter = screen.getByLabelText("Filter servers");
    fireEvent.change(filter, { target: { value: "web" } });
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(header).toBeDisabled();
    fireEvent.click(header);
    expect(screen.getByText("web-2")).toBeInTheDocument();
    expect(localStorage.getItem("gx:foldedServerGroups")).toBe(savedFold);
    fireEvent.change(filter, { target: { value: "" } });
    expect(header).not.toBeDisabled();
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("web-2")).toBeNull();
  });

  it("switches server tabs from the keyboard and labels the visible panel", () => {
    renderSidebar();
    const all = screen.getByRole("tab", { name: "All" });
    const favorites = screen.getByRole("tab", { name: "Favorites" });
    const recent = screen.getByRole("tab", { name: "Recent" });
    all.focus();
    fireEvent.keyDown(all, { key: "ArrowRight" });
    expect(favorites).toHaveFocus();
    expect(favorites).toHaveAttribute("aria-selected", "true");
    expect(all.tabIndex).toBe(-1);
    expect(favorites.tabIndex).toBe(0);
    const panel = screen.getByRole("tabpanel", { name: "Favorites" });
    expect(panel.id).toBe(favorites.getAttribute("aria-controls"));
    expect(within(panel).getByText("web-1")).toBeInTheDocument();
    expect(within(panel).queryByText("web-2")).toBeNull();
    fireEvent.keyDown(favorites, { key: "End" });
    expect(recent).toHaveFocus();
    fireEvent.keyDown(recent, { key: "ArrowRight" });
    expect(all).toHaveFocus();
    fireEvent.keyDown(all, { key: "ArrowLeft" });
    expect(recent).toHaveFocus();
    fireEvent.keyDown(recent, { key: "Home" });
    expect(all).toHaveFocus();
  });

  it("keeps container shells out of host monitoring and SFTP while retaining the real fleet", () => {
    const host = { id: "ssh-1", profileId: "web-1", title: "web-1", state: "connected", type: "ssh" as const };
    const other = { ...host, id: "ssh-2", profileId: "web-2", title: "web-2" };
    const child = { ...host, id: "exec-child", title: "container-1" };
    appMocks.getLatestMetrics.mockClear();
    const { props, rerender } = renderSidebar({ active: child, activeTabId: child.id, tabs: [host, child] });
    expect(screen.queryByRole("button", { name: "Expand monitor" })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Fleet/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start monitor" })).toBeNull();
    expect(appMocks.getLatestMetrics).not.toHaveBeenCalled();
    rerender(<Sidebar {...props} tabs={[host, child, other]} />);
    fireEvent.click(screen.getByRole("button", { name: "Expand monitor" }));
    fireEvent.click(screen.getByRole("tab", { name: "Fleet (2)" }));
    const fleet = screen.getByRole("list", { name: "Fleet" });
    expect(within(fleet).getAllByRole("listitem")).toHaveLength(2);
    expect(appMocks.getLatestMetrics.mock.calls).toEqual([[host.id], [other.id]]);
    rerender(<Sidebar {...props} drawer="sftp" />);
    expect(screen.getByText("Connect first to browse SFTP.")).toBeInTheDocument();
  });

  it("offers only live SSH sessions in this window when choosing a server for Files", () => {
    const host = { id: "ssh-1", profileId: "web-1", title: "web-1", state: "connected", type: "ssh" as const };
    const mainTabs = [host, { ...host, id: "ssh-2", state: "disconnected" },
      { ...host, id: "exec-child" }, { ...host, id: "local-1", local: true }];
    const { props, rerender } = renderSidebar({
      drawer: "sftp", onSelectTab: vi.fn(), mainTabs, tabs: [...mainTabs, { ...host, id: "floating" }],
    });
    fireEvent.click(screen.getByRole("button", { name: "web-1" }));
    expect(props.onSelectTab).toHaveBeenCalledWith(host.id);
    rerender(<Sidebar {...props} mainTabs={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose a server" }));
    expect(props.setDrawer).toHaveBeenCalledWith("monitor");
    rerender(<Sidebar {...props} mainTabs={[]} profiles={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Quick connect" }));
    expect(props.onQuickConnect).toHaveBeenCalledOnce();
  });

  it("keeps the monitor summary inside the current-server block when folded", () => {
    const { container } = renderSidebar({
      active: { id: "session-1", profileId: "web-1", title: "web-1", state: "connected", type: "ssh" },
    });

    expect(container.querySelector(".side-content-monitor-collapsed")).not.toBeNull();
    expect(container.querySelector(".current-server-block-collapsed")).not.toBeNull();
    expect(container.querySelector(".monitor-compact-bar")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Expand monitor" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Expand monitor" }));
    expect(container.querySelector(".monitor-compact-bar")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Collapse monitor" }));
    expect(container.querySelector(".monitor-compact-bar")).not.toBeNull();
  });

  it("hides the redundant Default group header when all profiles are in the default group", () => {
    const { container } = renderSidebar({
      profiles: [
        profile("srv-a", { group: "Default", color: "red" }),
        profile("srv-b", { group: "", color: "blue" }),
      ],
    });
    expect(container.querySelectorAll(".srv-group-head")).toHaveLength(0);
    expect(container.querySelectorAll(".server-row")).toHaveLength(2);
    expect(container.querySelector(".server-row.env-accent-red")).not.toBeNull();
    expect(container.querySelector(".server-row.env-accent-blue")).not.toBeNull();
  });

  it("offers an empty state instead of empty sections when there are no profiles", () => {
    const { container } = renderSidebar({ profiles: [] });

    expect(container.querySelectorAll(".srv-group")).toHaveLength(0);
    expect(container.querySelector(".empty-state")).not.toBeNull();
    expect(container.querySelector(".current-server-block")).toBeNull();
    expect(container.querySelector(".split-handle")).toBeNull();
  });

  it("uses the 44% default split once 1–4 profiles load asynchronously and respects saved splits", () => {
    const { container, rerender, props } = renderSidebar({
      profiles: [],
      settings: new types.AppSettings({ language: "en", sidebarSplitPct: 0 }),
      active: { id: "session-1", profileId: "web-1", title: "web-1", state: "connected", type: "ssh" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Expand monitor" }));
    const content = container.querySelector(".side-content") as HTMLElement;
    expect(content.style.getPropertyValue("--side-split")).toBe("52%");

    const fourProfiles = [
      profile("web-1"),
      profile("web-2"),
      profile("web-3"),
      profile("web-4"),
    ];
    rerender(<Sidebar {...props} profiles={fourProfiles} />);
    expect(content.style.getPropertyValue("--side-split")).toBe("44%");

    rerender(
      <Sidebar
        {...props}
        profiles={fourProfiles}
        settings={new types.AppSettings({ language: "en", sidebarSplitPct: 60 })}
      />,
    );
    expect(content.style.getPropertyValue("--side-split")).toBe("60%");
  });

  // The grip is the panel's trailing edge, so it only exists while there is a
  // panel to size. Collapsed, the rail's own toggle is the way back.
  it("exposes the width grip only when a resize handler is wired and the panel is open", () => {
    const onResizeStart = vi.fn();
    const onResizeReset = vi.fn();
    const onResizeAdjust = vi.fn();

    const bare = renderSidebar();
    expect(bare.container.querySelector(".rail-resizer")).toBeNull();

    const collapsed = renderSidebar({ collapsed: true, onResizeStart, onResizeReset, onResizeAdjust });
    expect(collapsed.container.querySelector(".rail-resizer")).toBeNull();

    const { container } = renderSidebar({
      onResizeStart,
      onResizeReset,
      onResizeAdjust,
      panelWidth: 328,
      panelWidthMin: 240,
      panelWidthMax: 480,
    });
    const grip = container.querySelector(".rail-resizer") as HTMLElement;
    expect(grip).not.toBeNull();
    expect(grip.getAttribute("role")).toBe("separator");
    expect(grip.getAttribute("aria-orientation")).toBe("vertical");
    // The grip is the only resize affordance, so it has to be reachable and
    // operable without a pointer: a tab stop, slider value semantics, and
    // arrow/Home/End keys driving the same width the drag would.
    expect(grip.tabIndex).toBe(0);
    expect(grip.getAttribute("aria-valuenow")).toBe("328");
    expect(grip.getAttribute("aria-valuemin")).toBe("240");
    expect(grip.getAttribute("aria-valuemax")).toBe("480");

    fireEvent.pointerDown(grip);
    expect(onResizeStart).toHaveBeenCalledTimes(1);

    fireEvent.doubleClick(grip);
    expect(onResizeReset).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(grip, { key: "ArrowRight" });
    expect(onResizeAdjust).toHaveBeenLastCalledWith(16);
    fireEvent.keyDown(grip, { key: "ArrowLeft" });
    expect(onResizeAdjust).toHaveBeenLastCalledWith(-16);
    fireEvent.keyDown(grip, { key: "Home" });
    expect(onResizeAdjust).toHaveBeenLastCalledWith(240 - 328);
    fireEvent.keyDown(grip, { key: "End" });
    expect(onResizeAdjust).toHaveBeenLastCalledWith(480 - 328);
    // Unrelated keys must not resize (or scroll — preventDefault is only for
    // handled keys).
    fireEvent.keyDown(grip, { key: "Enter" });
    expect(onResizeAdjust).toHaveBeenCalledTimes(4);
  });

  // The rail, resize handle and server status used to be `lang === "zh-CN" ?
  // ... : ...` ternaries. Their English wording is unchanged, so only a zh-CN
  // assertion proves the locale reaches them.
  it("labels the rail, resize handle and server status in the requested locale", () => {
    const { container } = renderSidebar({
      settings: { language: "zh-CN" } as any,
      profileStates: { "web-1": { state: "connected", count: 1 } } as any,
      // The resize grip only exists when the panel can actually be sized.
      onResizeStart: vi.fn(),
      onResizeAdjust: vi.fn(),
      panelWidth: 328,
      panelWidthMin: 240,
      panelWidthMax: 480,
    });

    const rail = screen.getByRole("navigation", { name: "主导航" });
    expect(within(rail).getByRole("button", { name: "工具" })).toBeInTheDocument();

    expect(container.querySelector('[title="拖动调整宽度，双击复位"]')).not.toBeNull();
    expect(container.querySelector('.rail-resizer')).toHaveAttribute("aria-label", "调整侧栏宽度");

    // Status plus the singular session count, both from the same row.
    expect(container.querySelector('.server-avatar')).toHaveAttribute("title", "已连接 · 1 个会话");
  });
});

describe("Sidebar notifications from a session-scoped panel", () => {
  const sshTab = (id: string) => ({ id, profileId: `profile-${id}`, title: id, state: "connected", type: "ssh" }) as any;

  beforeEach(() => {
    vi.clearAllMocks();
    appMocks.listContainers.mockImplementation(() => Promise.resolve([]));
  });

  /** Mounts the containers drawer for host A and waits for its load to start. */
  async function openContainers(load: { promise: Promise<types.ContainerInfo[]> }, onNotify: (text: string) => void) {
    appMocks.listContainers.mockImplementation((sessionId: string) => (
      sessionId === "host-a" ? load.promise : Promise.resolve([])
    ));
    const rendered = renderSidebar({ drawer: "containers", active: sshTab("host-a"), onNotify });
    // The panel is lazily imported, so the request only exists after the
    // Suspense boundary resolves - asserting it here keeps the test below from
    // passing because no request was ever made.
    await waitFor(() => {
      expect(appMocks.listContainers.mock.calls.some(([id]) => id === "host-a")).toBe(true);
    });
    return rendered;
  }

  it("reports a failed load while that panel's host is still the one on screen", async () => {
    const load = deferred<types.ContainerInfo[]>();
    const onNotify = vi.fn();
    await openContainers(load, onNotify);

    await act(async () => { load.reject(new Error("docker is not running")); });

    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining("docker is not running"), "error");
  });

  it("stays quiet when the reply arrives after the user left that host", async () => {
    // The panel is remounted per session, which is what keeps a late reply out
    // of the new host's list - but the closure that issued the request still
    // holds the onNotify it was given, and a toast is not React state. Host A's
    // failure used to surface over host B with nothing naming the host.
    const load = deferred<types.ContainerInfo[]>();
    const onNotify = vi.fn();
    const { rerender, props } = await openContainers(load, onNotify);

    rerender(<Sidebar {...props} active={sshTab("host-b")} />);
    await act(async () => { load.reject(new Error("docker is not running")); });

    expect(onNotify).not.toHaveBeenCalled();
  });
});
