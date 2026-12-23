import { useEffect, useRef, useState } from "react";
import { GetSettings } from "../../wailsjs/go/app/App";
import type { types } from "../../wailsjs/go/models";
import { EventsOn } from "../../wailsjs/runtime/runtime";
import { normalizeAppTheme } from "../utils/format";

export function readInitialWindowTheme(): string {
  try {
    const param = new URLSearchParams(window.location.search).get("theme");
    if (param) return normalizeAppTheme(param);
    const saved = localStorage.getItem("gx:lastTheme");
    if (saved) return normalizeAppTheme(saved);
    const attr = document.documentElement?.dataset?.theme;
    if (attr) return normalizeAppTheme(attr);
  } catch {
    /* ignore storage errors */
  }
  return "Light";
}

export function readInitialWindowLang(): string {
  try {
    const param = new URLSearchParams(window.location.search).get("lang");
    if (param) return param;
    const saved = localStorage.getItem("gx:lastLang");
    if (saved) return saved;
    const attr = document.documentElement?.lang;
    if (attr) return attr;
  } catch {
    /* ignore storage errors */
  }
  return "en";
}

export function syncDocumentTheme(themeName: string) {
  const normalized = normalizeAppTheme(themeName);
  try {
    document.documentElement.dataset.theme = normalized;
    document.documentElement.style.removeProperty("background-color");
  } catch {
    /* ignore in non-DOM environments */
  }
  return normalized;
}

/**
 * Loads settings for a standalone Wails 3 child window and keeps theme +
 * language live-synced whenever settings change in the workbench.
 */
export function useSubWindowSettings(onError?: (message: string) => void) {
  const [settings, setSettings] = useState<types.AppSettings>();
  const [fallbackTheme] = useState<string>(readInitialWindowTheme);
  const [fallbackLang] = useState<string>(readInitialWindowLang);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    let live = true;
    // Monotonic generation counter: invalidates any in-flight GetSettings()
    // started before a newer settings:changed push or a newer refresh call.
    let seq = 0;
    const refresh = () => {
      const requestId = ++seq;
      void GetSettings()
        .then((value) => {
          if (live && requestId === seq && value) setSettings(value);
        })
        .catch((error) => {
          if (live && requestId === seq) onErrorRef.current?.(String(error));
        });
    };
    const offChanged = EventsOn("settings:changed", (updated?: types.AppSettings) => {
      if (!live) return;
      if (updated) {
        seq += 1;
        setSettings(updated);
      } else {
        refresh();
      }
    });
    const offReopen = EventsOn("window:reopen", refresh);
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      offChanged();
      offReopen();
      window.removeEventListener("focus", refresh);
    };
  }, []);

  const themeName = normalizeAppTheme(settings?.themeName || fallbackTheme);
  const language = settings?.language || fallbackLang;
  const hasSettings = settings !== undefined;
  const reducedMotion = Boolean(settings?.reducedMotion);

  useEffect(() => {
    syncDocumentTheme(themeName);
  }, [themeName]);

  useEffect(() => {
    if (!hasSettings) return;
    try {
      document.documentElement.dataset.reducedMotion = reducedMotion ? "true" : "false";
      localStorage.setItem("gx:reducedMotion", reducedMotion ? "true" : "false");
    } catch {
      /* ignore storage errors */
    }
  }, [hasSettings, reducedMotion]);

  useEffect(() => {
    try {
      document.documentElement.lang = language;
      if (settings?.language) localStorage.setItem("gx:lastLang", language);
    } catch {
      /* ignore storage errors */
    }
  }, [language, settings?.language]);

  return {
    settings,
    themeName,
    language,
  };
}
