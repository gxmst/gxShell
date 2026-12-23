import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppThemeSync } from "./useAppThemeSync";

const mocks = vi.hoisted(() => ({
  setBg: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../wailsjs/go/app/App", () => ({
  SetWindowBackgroundColour: mocks.setBg,
}));

function Harness({ settings }: { settings?: { themeName?: string; language?: string } | null }) {
  const theme = useAppThemeSync(settings);
  return <div className="app-shell" data-theme={theme} style={{ ["--bg" as string]: theme === "Dark" ? "#0d1117" : "#e6ebf2" }} />;
}

describe("useAppThemeSync", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
    });
    delete document.documentElement.dataset.theme;
    document.documentElement.lang = "en";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the bootstrapped Dark theme before settings load and sends Dark --bg RGB after load", () => {
    storage.set("gx:lastTheme", "Dark");

    const { rerender } = render(<Harness settings={null} />);
    expect(document.documentElement.dataset.theme).toBe("Dark");
    expect(mocks.setBg).not.toHaveBeenCalled();

    rerender(<Harness settings={{ themeName: "Dark", language: "zh-CN" }} />);
    expect(document.documentElement.dataset.theme).toBe("Dark");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(storage.get("gx:lastTheme")).toBe("Dark");
    expect(storage.get("gx:lastLang")).toBe("zh-CN");
    expect(mocks.setBg).toHaveBeenCalledWith(13, 17, 23);
  });
});
