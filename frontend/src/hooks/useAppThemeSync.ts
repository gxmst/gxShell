import { useEffect, useState } from "react";
import { SetWindowBackgroundColour } from "../../wailsjs/go/app/App";
import { normalizeAppTheme, parseRgbColor } from "../utils/format";
import { readInitialWindowTheme } from "./useSubWindowSettings";

/**
 * Keeps the main workbench theme aligned with the byte-0 HTML bootstrap until
 * settings load, persists active theme/language for future boots and child
 * windows, and pushes the non-transitioned `--bg` RGB to native windows.
 */
export function useAppThemeSync(settings?: { themeName?: string; language?: string; reducedMotion?: boolean } | null): string {
  const [initialTheme] = useState<string>(readInitialWindowTheme);
  const settingsLoaded = Boolean(settings);
  const settingsLanguage = settings?.language;
  const reducedMotion = Boolean(settings?.reducedMotion);
  const themeName = normalizeAppTheme(settings?.themeName || initialTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = themeName;
    document.documentElement.style.removeProperty("background-color");
    if (!settingsLoaded) return;
    document.documentElement.dataset.reducedMotion = reducedMotion ? "true" : "false";
    try {
      localStorage.setItem("gx:lastTheme", themeName);
      localStorage.setItem("gx:reducedMotion", reducedMotion ? "true" : "false");
      if (settingsLanguage) {
        localStorage.setItem("gx:lastLang", settingsLanguage);
        document.documentElement.lang = settingsLanguage;
      }
    } catch {
      /* ignore storage failures */
    }
    const shell = document.querySelector<HTMLElement>(".app-shell");
    if (!shell) return;
    const computed = window.getComputedStyle(shell);
    const colour = parseRgbColor(computed.getPropertyValue("--bg")) || parseRgbColor(computed.backgroundColor);
    if (!colour) return;
    try {
      // Absent until Wails injects its bindings, and absent entirely in tests.
      SetWindowBackgroundColour(colour.r, colour.g, colour.b)?.catch?.(() => undefined);
    } catch {
      /* bindings not injected yet */
    }
  }, [reducedMotion, settingsLoaded, settingsLanguage, themeName]);

  return themeName;
}
