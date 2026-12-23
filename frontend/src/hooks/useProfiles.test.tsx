import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../wailsjs/go/models";
import { useProfiles } from "./useProfiles";

type Listener = (payload?: unknown) => void;

const mocks = vi.hoisted(() => ({
  listeners: new Map<string, Set<Listener>>(),
  listProfiles: vi.fn(() => Promise.resolve([new types.Profile({ id: "p1", name: "Web", host: "web.test" })])),
  listCommands: vi.fn(() => Promise.resolve([new types.CommandTemplate({ id: "c1", name: "Disk", command: "df -h" })])),
  getSettings: vi.fn(() => Promise.resolve(new types.AppSettings({
    themeName: "Light",
    language: "en",
    terminal: { themeName: "Light", copyOnSelect: false, rightClickAction: "menu" },
  }))),
  getAppInfo: vi.fn(() => Promise.resolve({ name: "gxShell", version: "1.8.4", dataDir: "/tmp" })),
}));

vi.mock("../../wailsjs/go/app/App", () => ({
  CreateProfile: vi.fn(),
  DeleteProfile: vi.fn(),
  DuplicateProfile: vi.fn(),
  GetAppInfo: mocks.getAppInfo,
  GetSettings: mocks.getSettings,
  ListCommands: mocks.listCommands,
  ListProfiles: mocks.listProfiles,
  UpdateProfile: vi.fn(),
  UpdatePreferences: vi.fn(),
}));

vi.mock("../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn((event: string, cb: Listener) => {
    const set = mocks.listeners.get(event) || new Set<Listener>();
    set.add(cb);
    mocks.listeners.set(event, set);
    return () => { set.delete(cb); };
  }),
}));

describe("useProfiles cross-window synchronization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listeners.clear();
  });

  it("updates main workbench settings live when SettingsWindow emits settings:changed and reloads on backup:applied", async () => {
    const notify = vi.fn();
    const { result } = renderHook(() => useProfiles(notify));

    await waitFor(() => expect(result.current.settings?.themeName).toBe("Light"));

    // Standalone SettingsWindow saves Dark + zh-CN + copyOnSelect=true -> Go broadcasts settings:changed.
    act(() => {
      for (const cb of mocks.listeners.get("settings:changed") || []) {
        cb(new types.AppSettings({
          themeName: "Dark",
          language: "zh-CN",
          terminal: { themeName: "Dark", copyOnSelect: true, rightClickAction: "smart" },
        }));
      }
    });

    expect(result.current.settings?.themeName).toBe("Dark");
    expect(result.current.settings?.language).toBe("zh-CN");
    expect(result.current.settings?.terminal.copyOnSelect).toBe(true);
    expect(result.current.settings?.terminal.rightClickAction).toBe("smart");

    // Restoring a backup in SettingsWindow triggers backup:applied -> reloads profiles & commands.
    mocks.listCommands.mockResolvedValueOnce([
      new types.CommandTemplate({ id: "c1", name: "Disk", command: "df -h" }),
      new types.CommandTemplate({ id: "c2", name: "Restored", command: "uptime" }),
    ]);
    await act(async () => {
      for (const cb of mocks.listeners.get("backup:applied") || []) {
        cb();
      }
    });
    await waitFor(() => expect(result.current.commands).toHaveLength(2));
  });
});
