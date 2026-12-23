import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../wailsjs/go/models";
import { readInitialWindowTheme, useSubWindowSettings } from "./useSubWindowSettings";

type SettingsListener = (updated?: types.AppSettings) => void;

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn<() => Promise<types.AppSettings>>(),
  listeners: new Set<SettingsListener>(),
}));

vi.mock("../../wailsjs/go/app/App", () => ({
  GetSettings: mocks.getSettings,
}));

vi.mock("../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn((event: string, cb: SettingsListener) => {
    if (event === "settings:changed") mocks.listeners.add(cb);
    return () => {
      mocks.listeners.delete(cb);
    };
  }),
}));

function Harness() {
  const { themeName, language } = useSubWindowSettings();
  return <div data-testid="state">{themeName}|{language}</div>;
}

describe("useSubWindowSettings", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listeners.clear();
    storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
    });
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ignores a late GetSettings response that resolves after a newer settings:changed event", async () => {
    let resolveInitial!: (value: types.AppSettings) => void;
    let resolveFocus!: (value: types.AppSettings) => void;

    mocks.getSettings
      .mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFocus = resolve; }));

    render(<Harness />);

    await act(async () => {
      resolveInitial(new types.AppSettings({ themeName: "Dark", language: "en" }));
    });
    expect(screen.getByTestId("state")).toHaveTextContent("Dark|en");

    // Window gains focus and starts a slow GetSettings() that will return stale Dark.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    // Meanwhile the user switches to Light + zh-CN and settings:changed arrives first.
    act(() => {
      for (const listener of mocks.listeners) {
        listener(new types.AppSettings({ themeName: "Light", language: "zh-CN" }));
      }
    });
    expect(screen.getByTestId("state")).toHaveTextContent("Light|zh-CN");

    // The slow focus GetSettings() finally resolves with stale Dark; it must not revert Light.
    await act(async () => {
      resolveFocus(new types.AppSettings({ themeName: "Dark", language: "en" }));
    });
    expect(screen.getByTestId("state")).toHaveTextContent("Light|zh-CN");
    expect(document.documentElement.dataset.theme).toBe("Light");
  });

  it("reads initial theme from localStorage or documentElement before falling back to Light", () => {
    expect(readInitialWindowTheme()).toBe("Light");

    document.documentElement.dataset.theme = "Dark";
    expect(readInitialWindowTheme()).toBe("Dark");

    storage.set("gx:lastTheme", "Yuzu Study");
    expect(readInitialWindowTheme()).toBe("Yuzu Study");
  });

  it("clears reducedMotion back to false even when Go omitempty omits the field", async () => {
    mocks.getSettings.mockResolvedValueOnce(new types.AppSettings({ themeName: "Dark", language: "en", reducedMotion: true }));
    render(<Harness />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(document.documentElement.dataset.reducedMotion).toBe("true");

    // Simulate Go serializing ReducedMotion: false with omitempty (field absent -> undefined).
    act(() => {
      for (const listener of mocks.listeners) {
        listener(new types.AppSettings({ themeName: "Dark", language: "en" }));
      }
    });
    expect(document.documentElement.dataset.reducedMotion).toBe("false");
    expect(storage.get("gx:reducedMotion")).toBe("false");
  });
});
