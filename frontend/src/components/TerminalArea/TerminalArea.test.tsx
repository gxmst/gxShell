import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyProfile } from "../../constants";
import { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { TerminalArea } from "./TerminalArea";
import { useTerminalBroadcast } from "../../hooks/useTerminalBroadcast";
import { TerminalStatusBar } from "./TerminalStatusBar";

// The terminal chrome (state banners, split-divider labels, status strip) used
// to pick its wording with an inline `lang === "zh-CN"` ternary, so it stayed
// Chinese no matter which language the rest of the app was using. These cases
// pin the localized text; the English side is covered by the split-drag suite.

const appMocks = vi.hoisted(() => ({ getLatestMetrics: vi.fn(), send: vi.fn(async () => undefined) }));

vi.mock("../../../wailsjs/go/app/App", () => ({
  GetLatestMetrics: appMocks.getLatestMetrics,
  SendCommandToTerminal: appMocks.send,
}));

vi.mock("../../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn(() => () => undefined),
}));

function baseProps(tabs: Tab[], activeTab: string) {
  return {
    tabs,
    activeTab,
    profiles: [],
    terminalHosts: { current: {} },
    onActive: vi.fn(),
    onClose: vi.fn(),
    onReconnect: vi.fn(),
    onNewConnection: vi.fn(),
  };
}

describe("TerminalArea locale", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    appMocks.getLatestMetrics.mockResolvedValue(null);
  });

  it.each([
    ["reconnecting", "正在重连 worker…"],
    ["restoring", "正在恢复 worker…"],
    ["connecting", "正在连接 worker…"],
  ] as const)("describes the %s banner in the interface language", (state, expected) => {
    render(
      <TerminalArea
        {...baseProps([{ id: "t1", profileId: "p1", title: "worker", state } as Tab], "t1")}
        language="zh-CN"
      />,
    );

    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();
  });

  it("labels a closed connection and its reconnect action in the interface language", () => {
    render(
      <TerminalArea
        {...baseProps([{ id: "t1", profileId: "p1", title: "worker", state: "disconnected" } as Tab], "t1")}
        language="zh-CN"
      />,
    );

    expect(screen.getByText("连接已断开")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重连" })).toBeInTheDocument();
  });

  it("names the split dividers in the interface language", () => {
    const tabs = ["a", "b", "c", "d"].map((id) => ({ id, profileId: id, title: id, state: "connected" })) as Tab[];
    render(
      <TerminalArea
        {...baseProps(tabs, "a")}
        language="zh-CN"
        splitPane={{ left: "a", right: "b", bottom: ["c", "d"] as [string, string], direction: "grid", ratio: 0.5, rowRatio: 0.5 }}
        onSplitChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("separator", { name: "调整窗格高度" })).toBeInTheDocument();
  });
});

describe("TerminalStatusBar locale", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    appMocks.getLatestMetrics.mockResolvedValue(null);
  });

  it.each([
    ["connected", "已连接"],
    ["connecting", "连接中"],
    ["reconnecting", "重连中"],
    ["restoring", "恢复中"],
    ["error", "错误"],
    ["disconnected", "已断开"],
  ] as const)("names the %s state in the interface language", (state, expected) => {
    render(
      <TerminalStatusBar
        tabId="t1"
        tab={{ id: "t1", profileId: "p1", title: "worker", state } as Tab}
        sessionCount={1}
        language="zh-CN"
      />,
    );

    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it("counts sessions in the interface language", () => {
    const { rerender } = render(
      <TerminalStatusBar
        tabId="t1"
        tab={{ id: "t1", profileId: "p1", title: "worker", state: "connected" } as Tab}
        sessionCount={3}
        language="zh-CN"
      />,
    );

    expect(screen.getByText("3 个会话")).toBeInTheDocument();

    rerender(
      <TerminalStatusBar
        tabId="t1"
        tab={{ id: "t1", profileId: "p1", title: "worker", state: "connected" } as Tab}
        sessionCount={1}
        language="en"
      />,
    );

    expect(screen.getByText("1 session")).toBeInTheDocument();
  });

  it("calls a local terminal ready and names it in the interface language", () => {
    render(
      <TerminalStatusBar
        tabId="t1"
        tab={{ id: "t1", profileId: "", title: "Local", state: "connected", local: true } as Tab}
        sessionCount={1}
        language="zh-CN"
      />,
    );

    expect(screen.getByText("就绪")).toBeInTheDocument();
    expect(screen.getByText("本地终端")).toBeInTheDocument();
  });
});

describe("TerminalArea welcome screen", () => {
  it("renders quick actions and saved servers with favorites prioritized", () => {
    const onConnectProfile = vi.fn();
    const onQuickConnect = vi.fn();
    const onOpenPalette = vi.fn();

    const regular = emptyProfile();
    regular.id = "p-regular";
    regular.name = "Staging";
    regular.host = "staging.test";
    regular.username = "ops";
    regular.updatedAt = "2026-10-02T00:00:00Z";

    const favorite = emptyProfile();
    favorite.id = "p-fav";
    favorite.name = "Production";
    favorite.host = "prod.test";
    favorite.username = "root";
    favorite.favorite = true;
    favorite.updatedAt = "2026-10-01T00:00:00Z";

    render(
      <TerminalArea
        {...baseProps([], "")}
        profiles={[regular, favorite]}
        language="en"
        onConnectProfile={onConnectProfile}
        onQuickConnect={onQuickConnect}
        onOpenSearch={onOpenPalette}
      />,
    );

    const serverButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".welcome-server-card"));
    expect(serverButtons).toHaveLength(2);
    expect(serverButtons[0]).toHaveTextContent("Production");
    expect(serverButtons[1]).toHaveTextContent("Staging");

    fireEvent.click(serverButtons[0]);
    expect(onConnectProfile).toHaveBeenCalledWith(favorite);

    fireEvent.click(screen.getByRole("button", { name: /Quick Connect/i }));
    expect(onQuickConnect).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Command Palette/i }));
    expect(onOpenPalette).toHaveBeenCalledTimes(1);
  });

  it("offers OpenSSH import onboarding when no profiles exist yet", () => {
    const onImportOpenSSH = vi.fn();
    render(
      <TerminalArea
        {...baseProps([], "")}
        profiles={[]}
        language="en"
        onImportOpenSSH={onImportOpenSSH}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Import OpenSSH/i }));
    expect(onImportOpenSSH).toHaveBeenCalledTimes(1);
  });
});

describe("TerminalArea Quick Snippet Bar and Broadcast Input Bar", () => {
  it("uses the same live workbench targets for the count, synchronized input and Enter", () => {
    appMocks.getLatestMetrics.mockResolvedValue(null);
    appMocks.send.mockClear();
    const tabs: Tab[] = ["a", "b", "c"].map(id => ({ id, profileId: id, title: id, state: "connected" }));
    tabs.push({ ...tabs[0], id: "local", local: true }, { ...tabs[0], id: "doc", type: "markdown" },
      { ...tabs[0], id: "offline", state: "disconnected" });
    const notify = vi.fn();
    function Workbench({ floating }: { floating: string[] }) {
      const broadcast = useTerminalBroadcast(tabs, floating, notify, key => key);
      return <>
        <button onClick={broadcast.handleToggleBroadcast}>Toggle sync</button>
        <output>{broadcast.broadcastRef.current.targets.join(",")}</output>
        <TerminalArea {...baseProps(tabs, "a")} language="en" floatingTabIds={floating}
          broadcastInput={broadcast.broadcastInput} broadcastCount={broadcast.connectedSshCount}
          onSendBroadcast={broadcast.handleSendBroadcast} onToggleBroadcast={broadcast.handleToggleBroadcast} />
      </>;
    }
    const { rerender } = render(<Workbench floating={["c"]} />);
    fireEvent.click(screen.getByText("Toggle sync"));
    const submit = () => {
      const input = screen.getByPlaceholderText(/Send command to 2 connected SSH sessions/i);
      fireEvent.change(input, { target: { value: "test" } });
      fireEvent.keyDown(input, { key: "Enter" });
    };
    expect(screen.getByText("a,b")).toBeInTheDocument();
    submit();
    expect(appMocks.send.mock.calls).toEqual([["a", "test"], ["b", "test"]]);
    appMocks.send.mockClear();
    rerender(<Workbench floating={["b"]} />);
    expect(screen.getByText("a,c")).toBeInTheDocument();
    submit();
    expect(appMocks.send.mock.calls).toEqual([["a", "test"], ["c", "test"]]);
    rerender(<Workbench floating={["b", "c"]} />);
    expect(screen.queryByPlaceholderText(/Send command to/i)).toBeNull();
  });

  it("filters snippets by category, runs commands, and submits broadcast commands with history", () => {
    const onRunCommand = vi.fn();
    const onSendBroadcast = vi.fn();
    const onToggleSnippetBar = vi.fn();
    const onToggleBroadcast = vi.fn();
    const tab = { id: "s1", profileId: "p1", title: "web-01", state: "connected" } as Tab;
    const commands = [
      new types.CommandTemplate({ id: "c1", name: "Disk Usage", command: "df -h", category: "System" }),
      new types.CommandTemplate({ id: "c2", name: "Docker PS", command: "docker ps", category: "Docker" }),
    ];

    render(
      <TerminalArea
        {...baseProps([tab], "s1")}
        language="en"
        commands={commands}
        snippetBarOpen
        onToggleSnippetBar={onToggleSnippetBar}
        onRunCommand={onRunCommand}
        broadcastInput
        broadcastCount={2}
        onToggleBroadcast={onToggleBroadcast}
        onSendBroadcast={onSendBroadcast}
      />,
    );

    // Category filter in Quick Snippet Bar
    expect(screen.getByRole("button", { name: "Disk Usage" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Docker PS" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Docker" }));
    expect(screen.queryByRole("button", { name: "Disk Usage" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Docker PS" }));
    expect(onRunCommand).toHaveBeenCalledWith(commands[1]);

    // Broadcast input bar Enter submit + ArrowUp history recall
    const broadcastInput = screen.getByPlaceholderText(/Send command to 2 connected SSH sessions/i);
    fireEvent.change(broadcastInput, { target: { value: "uptime" } });
    fireEvent.keyDown(broadcastInput, { key: "Enter" });
    expect(onSendBroadcast).toHaveBeenCalledWith("uptime");
    expect((broadcastInput as HTMLInputElement).value).toBe("");

    fireEvent.keyDown(broadcastInput, { key: "ArrowUp" });
    expect((broadcastInput as HTMLInputElement).value).toBe("uptime");
  });

  it("renders animated execution summary banner with honest partial status and clickable host pills", () => {
    const tab1 = { id: "s1", profileId: "p1", title: "web-01", state: "connected" } as Tab;
    const tab2 = { id: "s2", profileId: "p2", title: "db-01", state: "connected" } as Tab;
    const props = baseProps([tab1, tab2], "s1");
    const onDismiss = vi.fn();

    render(
      <TerminalArea
        {...props}
        language="en"
        executionSummary={{
          id: "batch-1",
          source: "batch",
          label: "Reload Nginx",
          command: "nginx -t && systemctl reload nginx",
          status: "partial",
          targets: [
            { sessionId: "s1", title: "web-01", status: "queued" },
            { sessionId: "s2", title: "db-01", status: "failed", error: "exit 1" },
          ],
          finishedAt: Date.now(),
        }}
        onDismissExecutionSummary={onDismiss}
      />,
    );

    expect(screen.getByText("Queued for 1/2 sessions · 1 failed to queue")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /db-01/i }));
    expect(props.onActive).toHaveBeenCalledWith("s2");
  });

  it("renders floating quick HUD actions on connected SSH terminals and wires SFTP and split", () => {
    const tab1 = { id: "s1", profileId: "p1", title: "web-01", state: "connected" } as Tab;
    const tab2 = { id: "s2", profileId: "p2", title: "db-01", state: "connected" } as Tab;
    const props = baseProps([tab1, tab2], "s1");
    const onQuickOpenSftp = vi.fn();
    const onQuickSplit = vi.fn();

    render(
      <TerminalArea
        {...props}
        language="en"
        onQuickOpenSftp={onQuickOpenSftp}
        onQuickSplit={onQuickSplit}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open SFTP" }));
    expect(onQuickOpenSftp).toHaveBeenCalledWith(tab1);

    fireEvent.click(screen.getByRole("button", { name: "Split view" }));
    expect(onQuickSplit).toHaveBeenCalledWith("s1");
  });
});
