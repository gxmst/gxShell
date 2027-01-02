import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GetMCPConnectionInfo } from "../../../wailsjs/go/app/App";
import { types } from "../../../wailsjs/go/models";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { writeClipboardText } from "../../utils/clipboard";
import { SettingsPanel } from "./SettingsPanel";

vi.mock("../../../wailsjs/go/app/App", () => ({
  CheckForUpdate: vi.fn(() => Promise.resolve(null)),
  ExportHistory: vi.fn(() => Promise.resolve()),
  GetMCPConnectionInfo: vi.fn(),
  GetVersion: vi.fn(() => Promise.resolve("1.8.4")),
  IsTextContextMenuRegistered: vi.fn(() => Promise.resolve(false)),
  RegisterTextContextMenu: vi.fn(() => Promise.resolve()),
  SelectRunbookDir: vi.fn(() => Promise.resolve("")),
  UnregisterTextContextMenu: vi.fn(() => Promise.resolve()),
  ListKnownHosts: vi.fn(() => Promise.resolve([
    { hosts: "prod.example.com", keyType: "ssh-ed25519", fingerprint: "SHA256:abc" },
    { hosts: "staging.example.com", keyType: "ssh-ed25519", fingerprint: "SHA256:def" },
  ])),
  RemoveKnownHost: vi.fn(() => Promise.resolve()),
  ListNamedSecrets: vi.fn(() => Promise.resolve([
    { alias: "prod-db-token", reference: "secret://prod-db-token" },
    { alias: "staging-api-key", reference: "secret://staging-api-key" },
  ])),
  SaveNamedSecret: vi.fn(() => Promise.resolve()),
  DeleteNamedSecret: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../../wailsjs/runtime/runtime", () => ({
  BrowserOpenURL: vi.fn(),
  EventsOn: vi.fn(() => () => {}),
}));

vi.mock("../../utils/clipboard", () => ({ writeClipboardText: vi.fn() }));

function makeSettings() {
  return new types.AppSettings({
    themeName: "Dark",
    language: "en",
    uiScale: 100,
    monitorEnabled: true,
    monitorIntervalSec: 5,
    connectionTimeout: 15,
    keepAliveIntervalSec: 30,
    highlightLevel: "off",
    smartHighlight: true,
    proxy: { mode: "system", ssh: false, url: "", bypass: "" },
    terminal: {
      fontFamily: "JetBrains Mono, Cascadia Code, Consolas, monospace",
      fontSize: 14,
      lineHeight: 1.25,
      cursorStyle: "block",
      cursorBlink: true,
      themeName: "Dark",
      backgroundOpacity: 1,
      scrollbackLines: 5000,
      copyOnSelect: false,
      rightClickAction: "menu",
    },
  });
}

function pendingSave() {
  let complete!: (saved: types.AppSettings) => void;
  const onSave = vi.fn((_next: types.AppSettings) => new Promise<types.AppSettings>(resolve => { complete = resolve; }));
  return { onSave, finish: (saved: types.AppSettings) => act(async () => complete(saved)) };
}

describe("AI connection prompt", () => {
  const cliPath = "C:\\Program Files\\本机\\CLI\\gxshell-cli.exe";
  const url = "http://127.0.0.1:56789/mcp";
  const guidePath = "C:\\Program Files\\本机\\CLI\\agent-guide.md";
  const info = {
    cliPath, url, guidePath, running: true, authorizedCount: 2,
    skillReadmePath: "skills/README.md", codexConfig: "TOML config", claudeConfig: "JSON config",
  };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(GetMCPConnectionInfo).mockResolvedValue(info);
    vi.mocked(writeClipboardText).mockResolvedValue(undefined);
  });

  it.each([
    { standalone: true, lang: "zh-CN", label: "复制 AI 接入提示词", limit: "不要执行远程命令" },
    { standalone: false, lang: "en", label: "Copy AI connection prompt", limit: "Do not run remote commands" },
  ])("copies only public connection details on demand ($lang)", async ({ standalone, lang, label, limit }) => {
    const onNotify = vi.fn();
    const onSave = vi.fn();
    render(<SettingsPanel standalone={standalone} initialCategory="security" settings={makeSettings()} language={lang}
      onSave={onSave} onOpenData={vi.fn()} dataDir="private-data-dir" onNotify={onNotify} />);
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    fireEvent.click(screen.getByLabelText(/启用 AI 接入|Enable AI access/));
    expect(writeClipboardText).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: label }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith(expect.any(String), "success"));
    const prompt = vi.mocked(writeClipboardText).mock.calls[0][0];
    for (const part of [cliPath, url, guidePath, "gxshell_list_servers", "list --json", "gxshell Skill", limit]) {
      expect(prompt).toContain(part);
    }
    expect(prompt).toMatch(/仅当没有发现|Only if no gxShell MCP tools/);
    expect(prompt).toMatch(/不要切换方式重试|Do not switch methods to retry/);
    expect(prompt).not.toContain(info.codexConfig);
    expect(prompt).not.toContain(info.claudeConfig);
    expect(prompt).not.toMatch(/private-data-dir|cli_token|Authorization:|Bearer |\{cliPath\}/);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("copies a prompt for an existing MCP client when the CLI is missing", async () => {
    vi.mocked(GetMCPConnectionInfo).mockResolvedValueOnce({ ...info, cliPath: "", guidePath: "" });
    const onNotify = vi.fn();
    const settings = makeSettings();
    settings.cliServerEnabled = true;
    render(<SettingsPanel standalone initialCategory="security" settings={settings} language="en"
      onSave={vi.fn()} onOpenData={vi.fn()} dataDir="" onNotify={onNotify} />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy AI connection prompt" }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith(expect.stringContaining("CLI not found"), "info"));
    const prompt = vi.mocked(writeClipboardText).mock.calls[0][0];
    expect(prompt).toContain(url);
    expect(prompt).toContain("gxshell_list_servers");
    expect(prompt).not.toContain("list --json");
  });

  it("reports clipboard errors without exposing the underlying error", async () => {
    vi.mocked(writeClipboardText).mockRejectedValueOnce(new Error("internal details"));
    const onNotify = vi.fn();
    const settings = makeSettings();
    settings.cliServerEnabled = true;
    render(<SettingsPanel standalone initialCategory="security" settings={settings} language="zh-CN"
      onSave={vi.fn()} onOpenData={vi.fn()} dataDir="" onNotify={onNotify} />);
    fireEvent.click(await screen.findByRole("button", { name: "复制 AI 接入提示词" }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith("复制失败", "error"));
  });

  it("distinguishes the saved switch from live status and refreshes the count on profile changes", async () => {
    vi.mocked(GetMCPConnectionInfo).mockResolvedValueOnce({ ...info, running: false, authorizedCount: 0 });
    const settings = makeSettings();
    settings.cliServerEnabled = true;
    render(<SettingsPanel standalone initialCategory="security" settings={settings} language="zh-CN"
      onSave={vi.fn()} onOpenData={vi.fn()} dataDir="" />);
    expect(await screen.findByText("本机服务未运行")).toBeVisible();
    expect(screen.getByText("已授权 0 台服务器")).toBeVisible();
    expect(screen.getByText(/编辑要开放的服务器/)).toBeVisible();
    const refresh = vi.mocked(EventsOn).mock.calls.find(([name]) => name === "profiles:changed")![1];
    await act(async () => { refresh(); });
    expect(await screen.findByText("本机服务运行中")).toBeVisible();
    expect(screen.getByText("已授权 2 台服务器")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/启用 AI 接入/));
    expect(screen.getByText(/服务仍在运行/)).toBeVisible();
    expect(screen.queryByText("复制 AI 接入提示词")).toBeNull();
  });

  it("keeps MCP options collapsed and copies the selected snippet or endpoint", async () => {
    const settings = makeSettings();
    settings.cliServerEnabled = true;
    render(<SettingsPanel standalone initialCategory="security" settings={settings} language="en"
      onSave={vi.fn()} onOpenData={vi.fn()} dataDir="" />);
    const advanced = await screen.findByText("Advanced settings");
    expect(advanced.closest("details")).not.toHaveAttribute("open");
    fireEvent.click(advanced);
    expect(screen.getByText(guidePath)).toBeVisible();
    expect(screen.getByText(info.skillReadmePath)).toBeVisible();
    for (const [name, value] of [["Copy Codex config", info.codexConfig], ["Copy Claude Code config", info.claudeConfig], ["Copy HTTP URL", url]]) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(writeClipboardText).toHaveBeenLastCalledWith(value);
    }
  });

  it("does not invent a guide location when the local docs are missing", async () => {
    vi.mocked(GetMCPConnectionInfo).mockResolvedValueOnce({ ...info, guidePath: "" });
    const settings = makeSettings();
    settings.cliServerEnabled = true;
    render(<SettingsPanel standalone initialCategory="security" settings={settings} language="en"
      onSave={vi.fn()} onOpenData={vi.fn()} dataDir="" />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy AI connection prompt" }));
    expect(writeClipboardText).toHaveBeenCalledWith(expect.stringContaining("ask me for the guide location"));
  });
});

describe("SettingsPanel saving", () => {
  it.each([true, false])("accepts the normalized receipt when its event arrives first (standalone=%s)", async standalone => {
    const settings = makeSettings();
    settings.proxy.mode = "manual";
    const { onSave, finish } = pendingSave();
    const panel = (value: types.AppSettings) => (
      <SettingsPanel standalone={standalone} initialCategory="connections" settings={value} language="en" onSave={onSave} onOpenData={vi.fn()} dataDir="" />
    );
    const { rerender } = render(panel(settings));
    const url = screen.getByPlaceholderText("http://127.0.0.1:7890");
    fireEvent.change(url, { target: { value: "  http://localhost:8080  " } });
    fireEvent.change(screen.getByLabelText("Timeout"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const saved = new types.AppSettings({ ...settings, proxy: { ...settings.proxy, url: "http://localhost:8080" } });
    rerender(panel(saved));
    expect(screen.queryByRole("alert")).toBeNull();
    await finish(saved);
    expect(url).toHaveValue("http://localhost:8080");
    expect(screen.getByLabelText("Timeout")).toHaveValue(15);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("keeps the raw input after failure and clears it on a successful Ctrl+S normalized back to the original value", async () => {
    const settings = makeSettings();
    const onSave = vi.fn().mockRejectedValueOnce(new Error("write failed")).mockResolvedValue(settings);
    const onNotify = vi.fn();
    render(<SettingsPanel standalone initialCategory="terminal" settings={settings} language="en" onSave={onSave}
      onOpenData={vi.fn()} onNotify={onNotify} dataDir="" />);
    const size = screen.getByLabelText("Size");
    fireEvent.change(size, { target: { value: "99" } });
    fireEvent.keyDown(size, { key: "s", ctrlKey: true });
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith("Error: write failed", "error"));
    expect(onSave.mock.calls[0][0].terminal.fontSize).toBe(14);
    expect(size).toHaveValue(99);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
    fireEvent.keyDown(size, { key: "s", ctrlKey: true });
    await waitFor(() => expect(size).toHaveValue(14));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it.each([true, false])("joins a pending save from the close prompt (edited again=%s)", async editedAgain => {
    const settings = makeSettings();
    const { onSave, finish } = pendingSave();
    let saveBeforeClose!: () => Promise<boolean>;
    render(<SettingsPanel standalone initialCategory="connections" settings={settings} language="en" onSave={onSave}
      onOpenData={vi.fn()} onDirtyChange={(_, save) => { saveBeforeClose = save; }} dataDir="" />);
    const timeout = screen.getByLabelText("Timeout");
    fireEvent.change(timeout, { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    if (editedAgain) fireEvent.change(timeout, { target: { value: "44" } });
    const closing = saveBeforeClose();
    expect(onSave).toHaveBeenCalledOnce();
    await finish(new types.AppSettings({ ...settings, connectionTimeout: 30 }));
    expect(await closing).toBe(!editedAgain);
    expect(timeout).toHaveValue(editedAgain ? 44 : 30);
  });

  it("keeps later edits and unrelated pushes while waiting, without closing or submitting twice", async () => {
    const settings = makeSettings();
    const { onSave, finish } = pendingSave();
    let saveBeforeClose!: () => Promise<boolean>;
    const panel = (value: types.AppSettings) => (
      <SettingsPanel standalone initialCategory="connections" settings={value} language="en" onSave={onSave} onOpenData={vi.fn()}
        onDirtyChange={(_, save) => { saveBeforeClose = save; }} dataDir="" />
    );
    const { rerender } = render(panel(settings));
    const timeout = screen.getByLabelText("Timeout");
    fireEvent.change(timeout, { target: { value: "0" } });
    let closing!: Promise<boolean>;
    act(() => { closing = saveBeforeClose(); });
    fireEvent.change(timeout, { target: { value: "44" } });
    fireEvent.keyDown(timeout, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
    rerender(panel(new types.AppSettings({ ...settings, keepAliveIntervalSec: 60 })));
    await finish(settings);
    expect(await closing).toBe(false);
    expect(timeout).toHaveValue(44);
    expect(screen.getByLabelText(/SSH KeepAlive/i)).toHaveValue(60);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(timeout).toHaveValue(15);
    expect(screen.getByLabelText(/SSH KeepAlive/i)).toHaveValue(60);
  });

  it("still reports a genuine concurrent edit after the save echo", async () => {
    const settings = makeSettings();
    const { onSave, finish } = pendingSave();
    const panel = (value: types.AppSettings) => (
      <SettingsPanel standalone initialCategory="connections" settings={value} language="en" onSave={onSave} onOpenData={vi.fn()} dataDir="" />
    );
    const { rerender } = render(panel(settings));
    const timeout = screen.getByLabelText("Timeout");
    fireEvent.change(timeout, { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const saved = new types.AppSettings({ ...settings, connectionTimeout: 30 });
    rerender(panel(saved));
    fireEvent.change(timeout, { target: { value: "45" } });
    rerender(panel(settings));
    await finish(saved);
    expect(timeout).toHaveValue(45);
    expect(screen.getByRole("alert")).toHaveTextContent("connectionTimeout");
    fireEvent.click(screen.getByRole("button", { name: "Use saved values" }));
    expect(timeout).toHaveValue(15);
  });
});

describe("SettingsPanel standalone two-column layout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("finds KeepAlive in Chinese, accepts IME input, and returns focus to search on Escape", async () => {
    render(<SettingsPanel standalone settings={makeSettings()} language="zh-CN" onSave={vi.fn()} onOpenData={vi.fn()} dataDir="" />);
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const search = screen.getByLabelText("搜索");
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: "Keep Alive" } });
    const interval = await screen.findByLabelText(/SSH 心跳保活/);
    expect(interval.closest(".settings-card")).not.toHaveClass("settings-card-hidden");
    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    expect(search).toHaveFocus();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(interval).toHaveFocus();
    fireEvent.keyDown(interval, { key: "Escape" });
    expect(search).toHaveFocus();
    expect(search).toHaveValue("");
    expect(screen.getByRole("tab", { name: "外观" })).toHaveAttribute("aria-selected", "true");
  });

  it("reveals the invalid rule even when saving from another category", async () => {
    const onSave = vi.fn();
    render(<SettingsPanel standalone settings={makeSettings()} language="zh-CN" onSave={onSave} onOpenData={vi.fn()} dataDir="" />);
    fireEvent.keyDown(screen.getByRole("tab", { name: "外观" }), { key: "ArrowDown" });
    fireEvent.click(screen.getByTitle("添加规则"));
    fireEvent.click(screen.getByRole("tab", { name: "外观" }));
    fireEvent.keyDown(document.body, { key: "s", ctrlKey: true });
    await waitFor(() => expect(screen.getByLabelText("匹配内容")).toHaveFocus());
    expect(screen.getByLabelText("匹配内容")).toHaveAccessibleDescription("请填写匹配内容");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("preserves local edits when a layout or another terminal field changes outside the window", async () => {
    const settings = makeSettings();
    const onSave = vi.fn(async (_next: types.AppSettings) => undefined);
    const panel = (value: types.AppSettings) => (
      <SettingsPanel standalone settings={value} language="en" onSave={onSave} onOpenData={vi.fn()} dataDir="" />
    );
    const { rerender } = render(panel(settings));
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    fireEvent.click(screen.getByLabelText(/Copy on select/i));
    rerender(panel(new types.AppSettings({
      ...settings, sidebarWidth: 402, sidebarSplitPct: 47, terminal: { ...settings.terminal, fontSize: 18 },
    })));
    expect(screen.getByLabelText(/Copy on select/i)).toBeChecked();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      sidebarWidth: 402, sidebarSplitPct: 47, terminal: expect.objectContaining({ fontSize: 18, copyOnSelect: true }),
    })));
    rerender(panel(onSave.mock.calls[0][0]));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it.each(["Use saved values", "Keep my edits"])("resolves a concurrent field edit with '%s' and keeps other edits", async choice => {
    const settings = makeSettings();
    const onSave = vi.fn(async (_next: types.AppSettings) => undefined);
    const panel = (value: types.AppSettings) => (
      <SettingsPanel standalone settings={value} language="en" onSave={onSave} onOpenData={vi.fn()} dataDir="" />
    );
    const { rerender } = render(panel(settings));
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    fireEvent.click(screen.getByLabelText(/Copy on select/i));
    fireEvent.click(screen.getByRole("tab", { name: "Connections & automation" }));
    fireEvent.change(screen.getByLabelText(/SSH KeepAlive/i), { target: { value: "60" } });
    rerender(panel(new types.AppSettings({ ...settings, keepAliveIntervalSec: 90 })));
    rerender(panel(new types.AppSettings({ ...settings, keepAliveIntervalSec: 90, sidebarWidth: 389 })));
    expect(screen.getByRole("alert")).toHaveTextContent("keepAliveIntervalSec");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText(/SSH KeepAlive/i), { key: "s", ctrlKey: true });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: choice }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      keepAliveIntervalSec: choice === "Keep my edits" ? 60 : 90, sidebarWidth: 389,
      terminal: expect.objectContaining({ copyOnSelect: true }),
    })));
  });

  it("navigates categories, filters the dedicated credential vault, and supports global search + save/discard", async () => {
    const onSave = vi.fn<(next: types.AppSettings) => Promise<void>>(() => Promise.resolve());
    render(
      <SettingsPanel
        standalone
        settings={makeSettings()}
        language="en"
        onSave={onSave}
        onOpenData={vi.fn()}
        dataDir="C:\\Users\\test\\gxShell"
      />,
    );

    // Starts on Appearance with two-column navigation rail.
    expect(screen.getByRole("tab", { name: "Appearance" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("group", { name: "Theme" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByLabelText(/Reduce interface animations/i));

    // Switch to Credential vault and filter credentials without endless scrolling.
    fireEvent.click(screen.getByRole("tab", { name: "Credential vault" }));
    expect(await screen.findByText("prod-db-token")).toBeInTheDocument();
    expect(screen.getByText("staging-api-key")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Filter credentials by name…"), { target: { value: "prod" } });
    expect(screen.getByText("prod-db-token")).toBeInTheDocument();
    expect(screen.queryByText("staging-api-key")).not.toBeInTheDocument();

    // Switch to Terminal and edit new mouse-habit settings.
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    fireEvent.click(screen.getByLabelText(/Copy on select/i));
    fireEvent.change(screen.getByLabelText(/Right-click behavior/i), { target: { value: "smart" } });

    // Switch to Connections and edit KeepAlive interval.
    fireEvent.click(screen.getByRole("tab", { name: "Connections & automation" }));
    fireEvent.change(screen.getByLabelText(/SSH KeepAlive/i), { target: { value: "60" } });

    // Global search finds fields across categories regardless of active tab.
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "KeepAlive" } });
    expect(screen.getByText(/Matching settings for “KeepAlive”/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "" } });

    // Footer shows Discard & Save changes; Save commits normalized settings.
    expect(screen.getByRole("button", { name: "Discard" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0] as types.AppSettings;
    expect(saved.terminal.copyOnSelect).toBe(true);
    expect(saved.terminal.rightClickAction).toBe("smart");
    expect(saved.keepAliveIntervalSec).toBe(60);
    expect(saved.reducedMotion).toBe(true);
  });
});
