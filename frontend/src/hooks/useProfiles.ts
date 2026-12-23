import { useCallback, useEffect, useRef, useState } from "react";
import { EventsOn } from "../../wailsjs/runtime/runtime";
import { types } from "../../wailsjs/go/models";
import { CreateProfile, DeleteProfile, DuplicateProfile, GetAppInfo, GetSettings, ListCommands, ListProfiles, UpdateProfile, UpdatePreferences } from "../../wailsjs/go/app/App";
import { appThemes } from "../constants";

export function useProfiles(notify: (text: string, tone?: "info" | "error" | "success") => void) {
  const [profiles, setProfiles] = useState<types.Profile[]>([]);
  const [commands, setCommands] = useState<types.CommandTemplate[]>([]);
  const [settings, setSettings] = useState<types.AppSettings | null>(null);
  const settingsRevision = useRef(0);
  const [appInfo, setAppInfo] = useState<Record<string, string>>({});
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const listRevision = useRef(0);
  const refreshProfiles = useCallback(async () => {
    const revision = ++listRevision.current;
    const list = await ListProfiles();
    if (mounted.current && revision === listRevision.current) setProfiles(list || []);
  }, []);

  const normalizeLoadedSettings = useCallback((currentSettings: types.AppSettings) => {
    const next = new types.AppSettings(currentSettings);
    if (!appThemes.includes(next.themeName)) next.themeName = "Light";
    if (!next.terminal?.themeName || next.terminal.themeName === "gx Dark") {
      next.terminal = new types.TerminalSettings({
        ...next.terminal,
        themeName: next.themeName === "Light" ? "Light" : next.themeName,
      });
    }
    return next;
  }, []);

  useEffect(() => EventsOn("profiles:changed", () => {
    void refreshProfiles().catch(err => notify(String(err), "error"));
  }), [refreshProfiles, notify]);

  const reload = useCallback(async () => {
    const revision = ++settingsRevision.current;
    const [, commandList, currentSettings, info] = await Promise.all([
      refreshProfiles(),
      ListCommands(),
      GetSettings(),
      GetAppInfo()
    ]);
    if (!mounted.current) return;
    setCommands(commandList);
    if (revision === settingsRevision.current) setSettings(normalizeLoadedSettings(currentSettings));
    setAppInfo(info);
  }, [normalizeLoadedSettings, refreshProfiles]);

  useEffect(() => {
    const offSettings = EventsOn("settings:changed", (updated?: types.AppSettings) => {
      if (!mounted.current) return;
      const revision = ++settingsRevision.current;
      if (updated) {
        setSettings(normalizeLoadedSettings(updated));
      } else {
        void GetSettings()
          .then((fresh) => {
            if (mounted.current && revision === settingsRevision.current && fresh) setSettings(normalizeLoadedSettings(fresh));
          })
          .catch(() => {});
      }
    });
    const offBackup = EventsOn("backup:applied", () => {
      if (mounted.current) void reload().catch((err) => notify(String(err), "error"));
    });
    return () => {
      offSettings();
      offBackup();
    };
  }, [normalizeLoadedSettings, notify, reload]);

  useEffect(() => {
    reload().catch((err) => notify(String(err), "error"));
  }, [reload, notify]);

  const saveProfile = useCallback(async (profile: types.Profile) => {
    const saved = profile.id ? await UpdateProfile(profile) : await CreateProfile(profile);
    await reload();
    return saved;
  }, [reload]);

  const deleteProfile = useCallback(async (id: string) => {
    await DeleteProfile(id);
    await reload();
  }, [reload]);

  const duplicateProfile = useCallback(async (id: string) => {
    await DuplicateProfile(id);
    await reload();
  }, [reload]);

  const saveSettings = useCallback(async (next: types.AppSettings) => {
    const revision = ++settingsRevision.current;
    const saved = await UpdatePreferences(next);
    if (mounted.current && revision === settingsRevision.current) setSettings(saved);
    return saved;
  }, []);

  return {
    profiles,
    commands,
    setCommands,
    settings,
    setSettings,
    appInfo,
    reload,
    saveProfile,
    deleteProfile,
    duplicateProfile,
    saveSettings
  };
}
