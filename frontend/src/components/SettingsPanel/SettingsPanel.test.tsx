import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import { SettingsPanel } from "./SettingsPanel";

vi.mock("../../../wailsjs/go/app/App", () => ({
  CheckForUpdate: vi.fn(() => Promise.resolve(null)),
  ExportHistory: vi.fn(() => Promise.resolve()),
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
}));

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

describe("SettingsPanel standalone two-column layout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    expect(screen.getByRole("list", { name: "Theme" })).toBeInTheDocument();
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
