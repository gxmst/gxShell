import { useCallback, useEffect, useRef, useState } from "react";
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

  // Ignore reads that finish after a push, a retry or the window closing.
  const generation = useRef(0);
  const refreshSettings = useCallback(() => {
    const requestId = ++generation.current;
    void GetSettings()
      .then((value) => {
        if (requestId === generation.current && value) setSettings(value);
      })
      .catch((error) => {
        if (requestId === generation.current) onErrorRef.current?.(String(error));
      });
  }, []);

  useEffect(() => {
    const offChanged = EventsOn("settings:changed", (updated?: types.AppSettings) => {
      if (updated) {
        generation.current += 1;
        setSettings(updated);
      } else {
        refreshSettings();
      }
    });
    const offReopen = EventsOn("window:reopen", refreshSettings);
    refreshSettings();
    window.addEventListener("focus", refreshSettings);
    return () => {
      generation.current += 1;
      offChanged();
      offReopen();
      window.removeEventListener("focus", refreshSettings);
    };
  }, [refreshSettings]);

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
    refreshSettings,
  };
}
