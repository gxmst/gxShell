import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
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
    vi.unstubAllGlobals();
  });

  it("switches between Remote single pane and Local/Remote dual pane and persists selection", async () => {
    const { container } = render(<SessionPanelWindow id="s1" kind="sftp" />);

    expect(await screen.findByText("prod-api")).toBeInTheDocument();
    expect(container.querySelector(".sftp-panel-standalone")).not.toBeNull();
    expect(container.querySelector(".sftp-dual-standalone")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "Dual pane" }));
    });

    expect(await screen.findByText("Local")).toBeInTheDocument();
    expect(container.querySelector(".sftp-dual-standalone")).not.toBeNull();
    expect(storage.get("gx:sftpWindowMode")).toBe("dual");
  });
});
