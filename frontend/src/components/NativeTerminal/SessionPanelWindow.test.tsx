import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { SessionPanelWindow } from "./SessionPanelWindow";

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(() => Promise.resolve(new types.AppSettings({ themeName: "Dark", language: "en" }))),
  listSessions: vi.fn(() => Promise.resolve([new types.SessionInfo({ id: "s1", profileId: "p1", name: "prod-api", state: "connected" })])),
  listRemoteDir: vi.fn(() => Promise.resolve([])),
  listLocalDir: vi.fn(() => Promise.resolve([])),
  localHomeDir: vi.fn(() => Promise.resolve("/home/test")),
  revealWindow: vi.fn(() => Promise.resolve()),
  openSessionPanel: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../../wailsjs/go/app/App", () => ({
  GetSettings: mocks.getSettings,
  ListSessions: mocks.listSessions,
  ListRemoteDir: mocks.listRemoteDir,
  ListLocalDir: mocks.listLocalDir,
  LocalHomeDir: mocks.localHomeDir,
  CreateRemoteDir: vi.fn(() => Promise.resolve()),
  DeleteRemoteFile: vi.fn(() => Promise.resolve()),
  UploadFileWithPolicy: vi.fn(() => Promise.resolve()),
  DownloadFileWithPolicy: vi.fn(() => Promise.resolve()),
  RevealWindow: mocks.revealWindow,
  OpenSessionPanel: mocks.openSessionPanel,
  OpenPanelDocument: vi.fn(() => Promise.resolve()),
  StartMonitor: vi.fn(() => Promise.resolve()),
  GetTransferSnapshot: vi.fn(() => Promise.resolve({ revision: 1, items: [] })),
  ListTransferHistory: vi.fn(() => Promise.resolve([])),
  ClearTransferHistoryIfCurrent: vi.fn(() => Promise.resolve(true)),
  PauseTransfer: vi.fn(() => Promise.resolve(true)),
  ResumeTransfer: vi.fn(() => Promise.resolve(true)),
  CancelTransfer: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("../../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn(() => () => undefined),
}));

describe("SessionPanelWindow standalone SFTP dual-pane toggle", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
    });
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
    vi.unstubAllGlobals();
  });

  it("does not browse a session that closed before its window loaded", async () => {
    window.history.replaceState(null, "", "?sftp=s1&title=prod-api&state=connected");
    mocks.listSessions.mockResolvedValueOnce([]);
    const { container } = render(<SessionPanelWindow id="s1" kind="sftp" />);

    expect(await screen.findByText("Connect first to browse SFTP.")).toBeInTheDocument();
    expect(container.querySelector(".sftp-window-identity .bg-ok")).toBeNull();
    expect(mocks.listRemoteDir).not.toHaveBeenCalled();
  });

  it("keeps a disconnect received while the session list is loading", async () => {
    let resolveList!: (sessions: types.SessionInfo[]) => void;
    mocks.listSessions.mockReturnValueOnce(new Promise(resolve => { resolveList = resolve; }));
    render(<SessionPanelWindow id="s1" kind="sftp" />);
    const disconnected = vi.mocked(EventsOn).mock.calls.find(([name]) => name === "terminal:disconnected")![1];
    const session = new types.SessionInfo({ id: "s1", name: "prod-api", state: "connected" });
    act(() => disconnected({ ...session, state: "disconnected" }));
    await act(async () => resolveList([session]));

    expect(screen.getByText("Connect first to browse SFTP.")).toBeInTheDocument();
    expect(mocks.listRemoteDir).not.toHaveBeenCalled();
  });

  it("switches between Remote single pane and Local/Remote dual pane and persists selection", async () => {
    const { container } = render(<SessionPanelWindow id="s1" kind="sftp" />);

    expect(await screen.findByText("prod-api")).toBeInTheDocument();
    await act(async () => vi.dynamicImportSettled());
    expect(container.querySelector(".sftp-panel-standalone")).not.toBeNull();
    expect(container.querySelector(".sftp-dual-standalone")).toBeNull();
    expect(mocks.localHomeDir).not.toHaveBeenCalled();
    expect(mocks.listRemoteDir).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "Dual pane" }));
    });

    expect(await screen.findByText("Local")).toBeInTheDocument();
    const dual = container.querySelector(".sftp-dual-standalone");
    expect(dual).not.toBeNull();
    expect(storage.get("gx:sftpWindowMode")).toBe("dual");
    fireEvent.click(screen.getAllByRole("tab")[0]);
    expect(dual).not.toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Dual pane" }));
    expect(container.querySelector(".sftp-dual-standalone")).toBe(dual);
    expect(mocks.localHomeDir).toHaveBeenCalledTimes(1);
  });
});
