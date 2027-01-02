import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Activity, BookOpen, Bot, Check, Database, Download, FileText, FolderPlus, Globe, HardDrive, KeyRound, Palette, RefreshCw, RotateCcw, Save, Search, Settings2, ShieldCheck, TerminalSquare, Trash2, X } from "lucide-react";
import { CheckForUpdate, ExportHistory, GetVersion, IsTextContextMenuRegistered, RegisterTextContextMenu, SelectRunbookDir, UnregisterTextContextMenu } from "../../../wailsjs/go/app/App";
import { BrowserOpenURL } from "../../../wailsjs/runtime/runtime";
import { types, version as versionModel } from "../../../wailsjs/go/models";
import { appThemes, fontPresets, terminalThemes, themeDisplayName } from "../../constants";
import { normalizeAppTheme } from "../../utils/format";
import { defaultSessionLog, defaultSessionLogRetention, normalizeFontSize, normalizeLineHeight, normalizeScrollbackLines } from "../../utils/terminalSettings";
import { t } from "../../i18n";
import { AIAccessDetails } from "./AIAccessDetails";
import { KnownHostsManager } from "./KnownHostsManager";
import { NamedSecretsManager } from "./NamedSecretsManager";
import { HighlightRulesEditor } from "./HighlightRulesEditor";
import { SessionLogFields, SessionLogRetentionFields } from "./SessionLogFields";
import { TerminalCompatibilityFields } from "./TerminalCompatibilityFields";
import { isImeComposing } from "../../utils/ime";
import { hasActiveOverlay } from "../../utils/overlayManager";
import { handleTabKeyDown } from "../../utils/tabNavigation";
import { highlightRuleError } from "../../utils/highlight";
import { useSettingsDraft, type SaveSettings } from "./useSettingsDraft";
import { useActiveIndicator } from "../../hooks/useActiveIndicator";
import "../../styles/settings.css";

export type SettingsCategory = "appearance" | "terminal" | "connections" | "vault" | "security" | "data";

const themePreview: Record<string, { bg: string; surface: string; accent: string }> = {
  Light: { bg: "#e6ebf2", surface: "#ffffff", accent: "#2563eb" },
  "Slate Contrast": { bg: "#dfe6f0", surface: "#0f1520", accent: "#2563eb" },
  "Yuzu Study": { bg: "#f4ecdc", surface: "#fffdf9", accent: "#b4692c" },
  "Sakura Mist": { bg: "#f4e5ec", surface: "#ffffff", accent: "#b83c6b" },
  "Matcha Green": { bg: "#e2efe7", surface: "#ffffff", accent: "#1f7a49" },
  Dark: { bg: "#090a0d", surface: "#1a1e27", accent: "#60a5fa" },
  "Deep Blue": { bg: "#04101f", surface: "#123862", accent: "#5cbcff" },
  "Ember Terminal": { bg: "#0a0b09", surface: "#273022", accent: "#a3e635" },
  "Twilight Amber": { bg: "#120d09", surface: "#3a281c", accent: "#ffb86b" },
};

function SettingsSection({ icon, title, description, category, searchTerms, hideHeading, children }: { hideHeading?: boolean; icon: ReactNode; title: string; description: string; category?: SettingsCategory; searchTerms?: string; children: ReactNode }) {
  return (
    <section className="settings-card" data-category={category} data-search-terms={searchTerms}>
      {!hideHeading && (
        <div className="settings-card-heading">
          <span className="settings-card-icon">{icon}</span>
          <div className="min-w-0">
            <div className="settings-card-title">{title}</div>
            <div className="settings-card-description">{description}</div>
          </div>
        </div>
      )}
      <div className="settings-card-body">{children}</div>
    </section>
  );
}

function SettingsField({ label, hint, children, searchTerms, wide = false }: { searchTerms?: string; label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={wide ? "settings-field settings-field-wide" : "settings-field"} data-search-terms={searchTerms}>
      <span className="settings-field-label">{label}</span>
      {children}
      {hint && <span className="settings-field-hint">{hint}</span>}
    </label>
  );
}

function SettingsToggle({ checked, label, hint, onChange }: { checked: boolean; label: string; hint?: string; onChange: (checked: boolean) => void }) {
  return (
    <label className="settings-toggle-row">
      <span className="settings-toggle-copy">
        <span className="settings-toggle-label">{label}</span>
        {hint && <span className="settings-toggle-hint">{hint}</span>}
      </span>
      <input className="settings-toggle-input" type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="settings-toggle" aria-hidden="true"><span /></span>
    </label>
  );
}

export function SettingsPanel({
  settings,
  language,
  onSave,
  onOpenData,
  dataDir,
  onNotify,
  onDirtyChange,
  onExportBackup,
  onImportBackup,
  standalone = false,
  initialCategory = "appearance",
}: {
  settings: types.AppSettings;
  language: string;
  onSave: SaveSettings;
  onOpenData: () => void;
  dataDir: string;
  onNotify?: (text: string, tone?: "info" | "error" | "success") => void;
  onDirtyChange?: (dirty: boolean, save: () => Promise<boolean>) => void;
  onExportBackup?: () => void;
  onImportBackup?: () => void;
  standalone?: boolean;
  initialCategory?: SettingsCategory;
}) {
  const lang = language;
  const { draft, setDraft, dirty, discard, conflicts, resolve, save, saving } = useSettingsDraft(settings);
  const [category, setCategory] = useState<SettingsCategory>(initialCategory);
  const [settingsQuery, setSettingsQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [searchMatchCount, setSearchMatchCount] = useState<number | null>(null);
  const settingsPageRef = useRef<HTMLDivElement>(null);
  const mainScrollRef = useRef<HTMLDivElement>(null);
  const navListRef = useRef<HTMLElement>(null);
  const [savedFeedback, setSavedFeedback] = useState(false);
  const savedFeedbackTimerRef = useRef<number | null>(null);
  const [mdMenu, setMdMenu] = useState(false);
  // The manual update check is local to this panel: the startup check lives in
  // useUpdateCheck and raises a dialog, while this one only reports inline.
  const [updateResult, setUpdateResult] = useState<versionModel.CheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [appVersion, setAppVersion] = useState("");
  const update = (patch: Partial<types.AppSettings>) => setDraft((prev) => new types.AppSettings({ ...prev, ...patch }));
  const updateTerm = (patch: Partial<types.TerminalSettings>) => setDraft((prev) => new types.AppSettings({ ...prev, terminal: { ...prev.terminal, ...patch } }));

  // The right-click registration reflects live registry state, not settings.json.
  useEffect(() => {
    IsTextContextMenuRegistered().then(setMdMenu).catch(() => setMdMenu(false));
  }, []);

  useEffect(() => {
    GetVersion().then(setAppVersion).catch(() => setAppVersion(""));
  }, []);

  const normalizedDraft = useMemo(() => {
    const fontSize = normalizeFontSize(draft.terminal.fontSize);
    const lineHeight = normalizeLineHeight(draft.terminal.lineHeight);
    const scrollbackLines = normalizeScrollbackLines(draft.terminal.scrollbackLines);
    if (fontSize === draft.terminal.fontSize && lineHeight === draft.terminal.lineHeight && scrollbackLines === draft.terminal.scrollbackLines) return draft;
    return new types.AppSettings({ ...draft, terminal: { ...draft.terminal, fontSize, lineHeight, scrollbackLines } });
  }, [draft]);
  const conflictMessage = conflicts.length ? t(lang, "settingsConflict", { fields: conflicts.join(", ") }) : "";
  const conflictNotice = conflictMessage && (
    <div className="settings-conflict" role="alert">
      <span>{conflictMessage}</span>
      <button type="button" className="btn-secondary" onClick={() => resolve(false)}>{t(lang, "settingsKeepEdits")}</button>
      <button type="button" className="btn-secondary" onClick={() => resolve(true)}>{t(lang, "settingsUseLatest")}</button>
    </div>
  );

  // The close prompt may leave only when the write succeeded and no edits
  // made during the write still need saving.
  const commit = useCallback(async () => {
    if (!dirty) return true;
    if (conflictMessage) return false;
    const ruleError = (draft.highlightRules || []).map((rule) => highlightRuleError(rule, lang)).find(Boolean);
    if (ruleError) {
      setSettingsQuery("");
      setCategory("terminal");
      window.requestAnimationFrame(() => {
        const invalid = settingsPageRef.current?.querySelector<HTMLInputElement>('.highlight-rule-row [aria-invalid="true"]');
        invalid?.focus({ preventScroll: true });
        invalid?.closest(".highlight-rule-row")?.parentElement?.scrollIntoView?.({ block: "center" });
      });
      return false;
    }
    try {
      if (!await save(normalizedDraft, onSave)) return false;
      setSavedFeedback(true);
      if (savedFeedbackTimerRef.current !== null) window.clearTimeout(savedFeedbackTimerRef.current);
      savedFeedbackTimerRef.current = window.setTimeout(() => {
        savedFeedbackTimerRef.current = null;
        setSavedFeedback(false);
      }, 1300);
      return true;
    } catch (err) {
      onNotify?.(String(err), "error");
      return false;
    }
  }, [conflictMessage, dirty, draft.highlightRules, lang, normalizedDraft, onSave, onNotify, save]);

  // Publish the dirty state upward so closing or switching the drawer can stop
  // and ask instead of silently dropping the edits. The save closure is passed
  // along with it so the host does not need its own copy of the draft.
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const dirtyCallbackRef = useRef(onDirtyChange);
  dirtyCallbackRef.current = onDirtyChange;
  useEffect(() => {
    dirtyCallbackRef.current?.(dirty, () => commitRef.current());
  }, [dirty]);
  // Clearing on unmount keeps a stale "unsaved settings" guard from blocking
  // navigation after the panel is gone.
  useEffect(() => () => dirtyCallbackRef.current?.(false, async () => true), []);

  useEffect(() => {
    if (!standalone) return;
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event) || hasActiveOverlay()) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() === "f") {
        event.preventDefault();
        searchInput.current?.focus();
        searchInput.current?.select();
      } else if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        void commitRef.current();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [standalone]);

  const endSearch = () => {
    setSettingsQuery("");
    searchInput.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented || isImeComposing(event) || hasActiveOverlay()) return;
    if (event.key === "Escape" && settingsQuery && (standalone || event.target === searchInput.current)) {
      event.preventDefault();
      event.stopPropagation();
      endSearch();
      return;
    }
    if (event.key === "Enter" && settingsQuery && event.target === searchInput.current) {
      event.preventDefault();
      const root = settingsPageRef.current;
      const match = root?.querySelector<HTMLElement>(".settings-search-match")
        ?? root?.querySelector<HTMLElement>(".settings-card:not(.settings-card-hidden)");
      const control = match?.matches("button") ? match : match?.querySelector<HTMLElement>("input:enabled, select:enabled, button:enabled, textarea:enabled");
      control?.focus({ preventScroll: true });
      match?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (!standalone && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void commit();
    }
  };

  const isSearching = settingsQuery.trim().length > 0;

  // In standalone mode, searching expands all categories and hides non-matching
  // cards so every preference is reachable from one search box; in sidebar mode
  // search remains additive and scrolls to the first match.
  useLayoutEffect(() => {
    const root = settingsPageRef.current;
    if (!root) return;
    const normalize = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, "");
    const query = normalize(settingsQuery);
    const cards = Array.from(root.querySelectorAll<HTMLElement>(".settings-card"));
    const candidates = Array.from(root.querySelectorAll<HTMLElement>(
      ".settings-field, .settings-toggle-row, .theme-choice, .settings-card",
    ));
    candidates.forEach((element) => element.classList.remove("settings-search-match", "settings-search-dim"));
    cards.forEach((card) => card.classList.remove("settings-card-hidden"));
    if (!query) {
      setSearchMatchCount(null);
      return;
    }
    const fields = candidates.filter((element) => !element.classList.contains("settings-card"));
    const matchesQuery = (element: HTMLElement) => [element.textContent, element.dataset.searchTerms].some(text => text && normalize(text).includes(query));
    const matches = fields.filter(matchesQuery);
    if (standalone) {
      let visibleCards = 0;
      cards.forEach((card) => {
        const cardMatches = matchesQuery(card) || matches.some(field => card.contains(field));
        if (!cardMatches) {
          card.classList.add("settings-card-hidden");
        } else {
          visibleCards++;
        }
      });
      matches.forEach((element) => element.classList.add("settings-search-match"));
      if (matches.length) {
        fields.filter((element) => !matches.includes(element)).forEach((element) => element.classList.add("settings-search-dim"));
      }
      setSearchMatchCount(visibleCards);
      if (mainScrollRef.current) mainScrollRef.current.scrollTop = 0;
      matches[0]?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    const targets = matches.length ? matches : cards.filter(matchesQuery);
    if (!targets.length) {
      setSearchMatchCount(0);
      return;
    }
    setSearchMatchCount(targets.length);
    targets[0].classList.add("settings-search-match");
    targets[0].scrollIntoView?.({ block: "center" });
    if (matches.length) {
      fields.filter((element) => !matches.includes(element)).forEach((element) => element.classList.add("settings-search-dim"));
    }
    const clear = window.setTimeout(() => targets[0]?.classList.remove("settings-search-match"), 1800);
    return () => window.clearTimeout(clear);
  }, [settingsQuery, standalone, category, lang]);

  const selectCategory = (next: SettingsCategory) => {
    setCategory(next);
    if (settingsQuery) setSettingsQuery("");
    if (mainScrollRef.current) mainScrollRef.current.scrollTop = 0;
  };

  const toggleMdMenu = async (checked: boolean) => {
    try {
      if (checked) await RegisterTextContextMenu();
      else await UnregisterTextContextMenu();
      setMdMenu(checked);
    } catch (err) {
      onNotify?.(`${t(lang, "mdContextMenuFailed")}: ${String(err)}`, "error");
      IsTextContextMenuRegistered().then(setMdMenu).catch(() => {});
    }
  };

  const aiAccessSettings = (
    <SettingsSection category={standalone ? "security" : "connections"} icon={<Bot size={15} />}
      title={t(lang, "aiAccessTitle")} description={t(lang, "aiAccessHint")} searchTerms="MCP CLI Skill Codex Claude">
      <SettingsToggle checked={draft.cliServerEnabled ?? false} onChange={checked => update({ cliServerEnabled: checked })}
        label={t(lang, "cliServerEnabled")} hint={t(lang, "cliServerEnabledHint")} />
      <AIAccessDetails lang={lang} enabled={draft.cliServerEnabled ?? false} onNotify={onNotify} />
    </SettingsSection>
  );

  // The manual check reports whatever it finds, including "up to date" and
  // failures. That is the difference from the startup check, which stays quiet
  // unless there is something to act on: here the user asked, so silence would
  // read as a broken button.
  const runUpdateCheck = useCallback(async () => {
    setChecking(true);
    try {
      setUpdateResult(await CheckForUpdate());
    } catch (err) {
      onNotify?.(t(lang, "updateFailed", { reason: String(err) }), "error");
    } finally {
      setChecking(false);
    }
  }, [lang, onNotify]);

  const setAppTheme = (theme: string) => {
    const termTheme = draft.terminal.themeName;
    const syncedThemes = [draft.themeName, "gx Dark", ...appThemes];
    if (syncedThemes.includes(termTheme)) {
      setDraft((prev) => new types.AppSettings({ ...prev, themeName: theme, terminal: { ...prev.terminal, themeName: theme } }));
    } else {
      update({ themeName: theme });
    }
  };

  useEffect(() => () => {
    if (savedFeedbackTimerRef.current !== null) window.clearTimeout(savedFeedbackTimerRef.current);
  }, []);

  const navItems: Array<{ id: SettingsCategory; icon: ReactNode; label: string; description: string }> = [
    { id: "appearance", icon: <Palette size={15} />, label: t(lang, "settingsAppearance"), description: t(lang, "settingsAppearanceHint") },
    { id: "terminal", icon: <TerminalSquare size={15} />, label: t(lang, "settingsTerminal"), description: t(lang, "settingsTerminalHint") },
    { id: "connections", icon: <Activity size={15} />, label: t(lang, "settingsConnections"), description: t(lang, "settingsConnectionsHint") },
    { id: "vault", icon: <KeyRound size={15} />, label: t(lang, "settingsNavVault"), description: t(lang, "secretVaultHint") },
    { id: "security", icon: <ShieldCheck size={15} />, label: t(lang, "settingsNavSecurity"), description: t(lang, "settingsNavSecurityHint") },
    { id: "data", icon: <Database size={15} />, label: t(lang, "settingsNavData"), description: t(lang, "settingsNavDataHint") },
  ];

  const activeNav = navItems.find((item) => item.id === category) || navItems[0];
  const showCategory = (target: SettingsCategory) => !standalone || isSearching || category === target;
  const navIndicator = useActiveIndicator(navListRef, ".settings-nav-item-active", standalone && !isSearching ? category : "");

  const sections = (
    <>
      {showCategory("appearance") && (
        <SettingsSection category="appearance" hideHeading={standalone && !isSearching} searchTerms="appearance 外观" icon={<Palette size={15} />} title={t(lang, "settingsAppearance")} description={t(lang, "settingsAppearanceHint")}>
          <div className="settings-grid">
            <SettingsField searchTerms="language 语言" label={t(lang, "lang")}>
              <select className="input compact-input" value={draft.language || "en"} onChange={(event) => update({ language: event.target.value })}><option value="en">English</option><option value="zh-CN">简体中文</option></select>
            </SettingsField>
            <SettingsField searchTerms="zoom scale 缩放" label={t(lang, "interfaceScale")}>
              <select className="input compact-input" value={draft.uiScale || 100} onChange={event => update({ uiScale: Number(event.target.value) })}>
                {[90, 100, 110, 125].map(value => <option key={value} value={value}>{value}%</option>)}
              </select>
            </SettingsField>
            <SettingsField searchTerms="theme 主题" label={t(lang, "theme")} wide={standalone}>
              <select className="input compact-input" value={normalizeAppTheme(draft.themeName)} onChange={(event) => setAppTheme(event.target.value)}>{appThemes.map((theme) => <option key={theme} value={theme}>{themeDisplayName(theme, lang)}</option>)}</select>
            </SettingsField>
          </div>
          <div className="theme-picker" role="group" aria-label={t(lang, "theme")}>
            {appThemes.map((theme) => {
              const preview = themePreview[theme] || themePreview.Dark;
              const selected = normalizeAppTheme(draft.themeName) === theme;
              return (
                <button key={theme} type="button" aria-pressed={selected} className={selected ? "theme-choice theme-choice-active" : "theme-choice"} onClick={() => setAppTheme(theme)} title={themeDisplayName(theme, lang)}>
                  <span className="theme-choice-preview" style={{ background: preview.bg }}><span style={{ background: preview.surface }} /><i style={{ background: preview.accent }} /></span>
                  <span>{themeDisplayName(theme, lang)}</span>
                </button>
              );
            })}
          </div>
          <SettingsToggle
            checked={draft.reducedMotion || false}
            onChange={(checked) => update({ reducedMotion: checked })}
            label={t(lang, "settingsReducedMotion")}
            hint={t(lang, "settingsReducedMotionHint")}
          />
        </SettingsSection>
      )}

      {showCategory("terminal") && (
        <SettingsSection category="terminal" hideHeading={standalone && !isSearching} searchTerms="terminal 终端" icon={<TerminalSquare size={15} />} title={t(lang, "settingsTerminal")} description={t(lang, "settingsTerminalHint")}>
          <div className="settings-grid">
            <SettingsField label={t(lang, "termTheme")}><select className="input compact-input" value={draft.terminal.themeName} onChange={(event) => updateTerm({ themeName: event.target.value })}>{Object.keys(terminalThemes).map((theme) => <option key={theme} value={theme}>{themeDisplayName(theme, lang)}</option>)}</select></SettingsField>
            <SettingsField label={t(lang, "size")}><input className="input compact-input" type="number" min={9} max={30} value={draft.terminal.fontSize} onChange={(event) => { const value = event.currentTarget.valueAsNumber; if (Number.isFinite(value)) updateTerm({ fontSize: value }); }} onBlur={() => updateTerm({ fontSize: normalizeFontSize(draft.terminal.fontSize) })} /></SettingsField>
            <SettingsField label={t(lang, "lineHeightLabel")}>
              <input
                className="input compact-input"
                type="number"
                min={1}
                max={2.5}
                step={0.05}
                value={draft.terminal.lineHeight}
                onChange={(event) => {
                  const value = event.currentTarget.valueAsNumber;
                  if (Number.isFinite(value)) updateTerm({ lineHeight: value });
                }}
                onBlur={() => updateTerm({ lineHeight: normalizeLineHeight(draft.terminal.lineHeight) })}
              />
            </SettingsField>
            <SettingsField label={t(lang, "cursorStyleLabel")}>
              <select className="input compact-input" value={draft.terminal.cursorStyle || "block"} onChange={(event) => updateTerm({ cursorStyle: event.target.value })}>
                <option value="block">{t(lang, "cursorBlock")}</option>
                <option value="bar">{t(lang, "cursorBar")}</option>
                <option value="underline">{t(lang, "cursorUnderline")}</option>
              </select>
            </SettingsField>
            <SettingsField searchTerms="scrollback 回滚" label={t(lang, "scrollbackLabel")} hint={t(lang, "scrollbackHint")} wide={!standalone}>
              <input
                className="input compact-input"
                type="number"
                min={500}
                max={200000}
                step={500}
                value={draft.terminal.scrollbackLines}
                onChange={(event) => {
                  const value = event.currentTarget.valueAsNumber;
                  if (Number.isFinite(value)) updateTerm({ scrollbackLines: value });
                }}
                onBlur={() => updateTerm({ scrollbackLines: normalizeScrollbackLines(draft.terminal.scrollbackLines) })}
              />
            </SettingsField>
            <SettingsField searchTerms="font 字体" label={t(lang, "font")} wide={!standalone}><select className="input compact-input" value={draft.terminal.fontFamily} onChange={(event) => updateTerm({ fontFamily: event.target.value })}>{fontPresets.map((font) => <option key={font} value={font}>{font.split(",")[0].trim()}</option>)}</select></SettingsField>
            <SettingsField searchTerms="highlight 高亮" label={t(lang, "highlighting")} wide={!standalone}><select className="input compact-input" value={draft.highlightLevel || "off"} onChange={(event) => update({ highlightLevel: event.target.value })}><option value="off">{t(lang, "highlightOff")}</option><option value="basic">{t(lang, "highlightBasic")}</option><option value="full">{t(lang, "highlightFull")}</option></select></SettingsField>
            <SettingsField searchTerms="right click 右键" label={t(lang, "rightClickAction")} hint={t(lang, "rightClickActionHint")} wide={!standalone}>
              <select className="input compact-input" value={draft.terminal.rightClickAction || "menu"} onChange={(event) => updateTerm({ rightClickAction: event.target.value })}>
                <option value="menu">{t(lang, "rightClickActionMenu")}</option>
                <option value="paste">{t(lang, "rightClickActionPaste")}</option>
                <option value="smart">{t(lang, "rightClickActionSmart")}</option>
              </select>
            </SettingsField>
            <TerminalCompatibilityFields value={draft.terminal} onChange={updateTerm} locale={lang} />
            <SettingsField
              label={t(lang, "settingsLocalShell")}
              hint={t(lang, "settingsLocalShellHint")}
              wide={!standalone}
            >
              <input className="input compact-input" value={draft.terminal.localShell || ""} placeholder="auto" onChange={(event) => updateTerm({ localShell: event.target.value })} />
            </SettingsField>
            <SettingsField
              label={t(lang, "settingsLocalStartDir")}
              hint={t(lang, "settingsLocalStartDirHint")}
              wide={!standalone}
            >
              <input className="input compact-input" value={draft.terminal.localStartDirectory || ""} placeholder="~" onChange={(event) => updateTerm({ localStartDirectory: event.target.value })} />
            </SettingsField>
          </div>
          <div className={standalone ? "settings-toggle-grid" : "space-y-1.5"}>
            <SettingsToggle checked={draft.terminal.cursorBlink} onChange={(checked) => updateTerm({ cursorBlink: checked })} label={t(lang, "cursorBlinkLabel")} />
            <SettingsToggle checked={draft.terminal.copyOnSelect || false} onChange={(checked) => updateTerm({ copyOnSelect: checked })} label={t(lang, "copyOnSelect")} hint={t(lang, "copyOnSelectHint")} />
            <SettingsToggle checked={draft.smartHighlight !== false} onChange={(checked) => update({ smartHighlight: checked })} label={t(lang, "clickableLinks")} hint={t(lang, "clickableLinksHint")} />
            <SettingsToggle checked={draft.terminal.notifyOnLongCommand || false} onChange={(checked) => updateTerm({ notifyOnLongCommand: checked })} label={t(lang, "notifyOnLongCommand")} hint={t(lang, "notifyOnLongCommandHint")} />
          </div>
          <SettingsField label={t(lang, "alertKeywords")} hint={t(lang, "alertKeywordsHint")} wide>
            <input
              className="input compact-input font-mono"
              value={draft.terminal.alertKeywords || ""}
              placeholder="ERROR, FATAL, OOM, Build succeeded"
              onChange={(event) => updateTerm({ alertKeywords: event.target.value })}
            />
          </SettingsField>
          <HighlightRulesEditor rules={draft.highlightRules || []} onChange={(highlightRules) => update({ highlightRules })} locale={lang} />
          <SessionLogFields value={draft.sessionLog || defaultSessionLog} onChange={(sessionLog) => update({ sessionLog })} locale={lang} />
          <SessionLogRetentionFields value={draft.sessionLogRetention || defaultSessionLogRetention} onChange={(sessionLogRetention) => update({ sessionLogRetention })} language={lang} />
        </SettingsSection>
      )}

      {showCategory("connections") && (
        <>
          <SettingsSection category="connections" hideHeading={standalone && !isSearching} searchTerms="connections 自动化 连接" icon={<Activity size={15} />} title={t(lang, "settingsConnections")} description={t(lang, "settingsConnectionsHint")}>
            <div className="settings-grid">
              <SettingsField label={t(lang, "monitorInterval")}><input className="input compact-input" type="number" min={1} value={draft.monitorIntervalSec} onChange={(event) => update({ monitorIntervalSec: Number(event.target.value) })} /></SettingsField>
              <SettingsField searchTerms="timeout 连接超时" label={t(lang, "timeout")}><input className="input compact-input" type="number" min={1} value={draft.connectionTimeout} onChange={(event) => update({ connectionTimeout: Number(event.target.value) })} /></SettingsField>
              <SettingsField searchTerms="SSH KeepAlive 心跳 保活" label={t(lang, "keepAliveInterval")} hint={t(lang, "keepAliveIntervalHint")} wide>
                <input
                  className="input compact-input"
                  type="number"
                  min={0}
                  max={300}
                  step={5}
                  value={draft.keepAliveIntervalSec ?? 30}
                  onChange={(event) => {
                    const value = event.currentTarget.valueAsNumber;
                    if (Number.isFinite(value)) update({ keepAliveIntervalSec: value });
                  }}
                  onBlur={() => {
                    const current = draft.keepAliveIntervalSec ?? 30;
                    const normalized = current <= 0 ? 0 : Math.min(300, Math.max(10, Math.round(current)));
                    if (normalized !== draft.keepAliveIntervalSec) update({ keepAliveIntervalSec: normalized });
                  }}
                />
              </SettingsField>
            </div>
            <div className={standalone ? "settings-toggle-grid" : "space-y-1.5"}>
              <SettingsToggle checked={draft.monitorEnabled} onChange={(checked) => update({ monitorEnabled: checked })} label={t(lang, "enableMonitor")} />
              <SettingsToggle checked={draft.confirmOnDisconnect || false} onChange={(checked) => update({ confirmOnDisconnect: checked })} label={t(lang, "confirmClose")} />
            </div>
            <SettingsToggle
              checked={draft.restoreWorkspace || false}
              onChange={(checked) => update({ restoreWorkspace: checked })}
              label={t(lang, "settingsRestoreWorkspace")}
              hint={t(lang, "settingsRestoreWorkspaceHint")}
            />
          </SettingsSection>
          {!standalone && aiAccessSettings}

          <SettingsSection category="connections" searchTerms="proxy 代理 SOCKS HTTP" icon={<Globe size={15} />} title={t(lang, "settingsProxy")} description={t(lang, "settingsProxyHint")}>
            <div className="settings-grid">
              <SettingsField label={t(lang, "proxyMode")}>
                <select className="input compact-input" value={draft.proxy.mode} onChange={(event) => update({ proxy: new types.ProxySettings({ ...draft.proxy, mode: event.target.value }) })}>
                  <option value="system">{t(lang, "proxySystem")}</option>
                  <option value="direct">{t(lang, "proxyDirect")}</option>
                  <option value="manual">{t(lang, "proxyManual")}</option>
                </select>
              </SettingsField>
              {draft.proxy.mode === "manual" && <>
                <SettingsField label={t(lang, "proxyAddress")} hint={t(lang, "proxyAddressHint")} wide>
                  <input className="input compact-input" value={draft.proxy.url} placeholder="http://127.0.0.1:7890" onChange={(event) => update({ proxy: new types.ProxySettings({ ...draft.proxy, url: event.target.value }) })} />
                </SettingsField>
                <SettingsField label={t(lang, "proxyBypass")} hint={t(lang, "proxyBypassHint")} wide>
                  <input className="input compact-input" value={draft.proxy.bypass} placeholder="*.example.com,10.0.0.0/8,<local>" onChange={(event) => update({ proxy: new types.ProxySettings({ ...draft.proxy, bypass: event.target.value }) })} />
                </SettingsField>
              </>}
            </div>
            <SettingsToggle checked={draft.proxy.ssh} onChange={(ssh) => update({ proxy: new types.ProxySettings({ ...draft.proxy, ssh }) })} label={t(lang, "proxySSH")} hint={t(lang, "proxySSHHint")} />
          </SettingsSection>
        </>
      )}

      {showCategory("vault") && (
        <SettingsSection category="vault" hideHeading={standalone && !isSearching} searchTerms="vault credentials 密钥库" icon={<KeyRound size={15} />} title={t(lang, "secretVault")} description={t(lang, "secretVaultHint")}>
          <NamedSecretsManager language={lang} onNotify={onNotify} />
        </SettingsSection>
      )}

      {showCategory("security") && (
        <>
          {standalone && aiAccessSettings}
          <SettingsSection category="security" icon={<ShieldCheck size={15} />} title={t(lang, "settingsSystemIntegration")} description={t(lang, "settingsSystemIntegrationHint")}>
            <SettingsToggle checked={mdMenu} onChange={toggleMdMenu} label={t(lang, "mdContextMenu")} hint={t(lang, "mdContextMenuHint")} />
          </SettingsSection>
          {standalone && (
            <SettingsSection category="security" icon={<ShieldCheck size={15} />} title={t(lang, "knownHosts")} description={t(lang, "knownHostsHint")}>
              <KnownHostsManager language={lang} onNotify={onNotify} />
            </SettingsSection>
          )}
        </>
      )}

      {showCategory("data") && (
        <>
          <SettingsSection category="data" icon={<BookOpen size={15} />} title={t(lang, "settingsRunbooks")} description={t(lang, "settingsRunbooksHint")}>
            <div className="settings-action-grid">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  void SelectRunbookDir()
                    .then((dir) => {
                      const clean = (dir || "").trim();
                      if (!clean) return;
                      const current = draft.runbookDirs || [];
                      if (current.some((item) => item.toLowerCase() === clean.toLowerCase())) return;
                      update({ runbookDirs: [...current, clean] });
                    })
                    .catch((err) => onNotify?.(String(err), "error"));
                }}
              >
                <FolderPlus size={13} /> {t(lang, "runbooksAddDir")}
              </button>
            </div>
            {!(draft.runbookDirs && draft.runbookDirs.length > 0) ? (
              <p className="settings-field-hint">{t(lang, "runbooksEmpty")}</p>
            ) : (
              <div className="runbook-dir-list">
                {draft.runbookDirs.map((dir) => (
                  <div key={dir} className="runbook-dir-row">
                    <span className="runbook-dir-path" title={dir}>{dir}</span>
                    <button
                      type="button"
                      className="icon-btn compact-icon text-bad"
                      title={t(lang, "runbooksRemoveDir")}
                      aria-label={`${t(lang, "runbooksRemoveDir")} ${dir}`}
                      onClick={() => update({ runbookDirs: (draft.runbookDirs || []).filter((item) => item !== dir) })}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </SettingsSection>

          <SettingsSection category="data" icon={<Database size={15} />} title={t(lang, "settingsDataTrust")} description={t(lang, "settingsDataTrustHint")}>
            <div className="settings-action-grid">
              <button className="btn-secondary" onClick={onOpenData}><HardDrive size={13} /> {t(lang, "openData")}</button>
              <button className="btn-secondary" onClick={() => ExportHistory().catch(() => {})}><FileText size={13} /> {t(lang, "exportHistory")}</button>
              {onExportBackup && <button className="btn-secondary" disabled={dirty} onClick={onExportBackup}><Download size={13} /> {t(lang, "settingsExportBackup")}</button>}
              {onImportBackup && <button className="btn-secondary" disabled={dirty} onClick={onImportBackup}><RefreshCw size={13} /> {t(lang, "settingsImportBackup")}</button>}
            </div>
            {dirty && (onExportBackup || onImportBackup) && <p className="backup-hint">{t(lang, "settingsBackupSaveFirst")}</p>}
            <div className="settings-data-path"><HardDrive size={11} /><span>{dataDir}</span></div>
            {!standalone && <KnownHostsManager language={lang} onNotify={onNotify} />}
          </SettingsSection>

          <SettingsSection category="data" icon={<Download size={15} />} title={t(lang, "updateSection")} description={t(lang, "updateSectionDesc")}>
            <SettingsToggle checked={draft.updateCheckEnabled ?? false} onChange={(checked) => update({ updateCheckEnabled: checked })} label={t(lang, "updateCheckEnabled")} hint={t(lang, "updateCheckEnabledHint")} />
            <div className="settings-action-grid">
              <button className="btn-secondary" onClick={runUpdateCheck} disabled={checking}>
                <RefreshCw size={13} className={checking ? "animate-spin" : ""} /> {checking ? t(lang, "updateChecking") : t(lang, "updateCheckNow")}
              </button>
              {updateResult?.latest?.url && updateResult.updateAvailable && (
                <button className="btn-secondary" onClick={() => BrowserOpenURL(updateResult.latest!.url)}>
                  <Download size={13} /> {t(lang, "updateOpenPage")}
                </button>
              )}
            </div>
            <div className="settings-data-path">
              <span>{t(lang, "updateCurrent")}: {updateResult?.current || appVersion}</span>
            </div>
            {updateResult && (
              <div className="settings-field-hint">
                {updateResult.error
                  ? t(lang, "updateFailed", { reason: updateResult.error })
                  : updateResult.updateAvailable && updateResult.latest
                    ? t(lang, "updateAvailable", { version: updateResult.latest.version })
                    : t(lang, "updateUpToDate")}
              </div>
            )}
          </SettingsSection>
        </>
      )}
    </>
  );

  if (standalone) {
    return (
      <div className="settings-page settings-standalone" ref={settingsPageRef} onKeyDown={onKeyDown}>
        <aside className="settings-nav-rail" aria-label={t(lang, "settingsPreferences")}>
          <div className="settings-nav-header">
            <div className="settings-hero-icon"><Settings2 size={15} /></div>
            <div className="settings-nav-brand">
              <div className="settings-hero-title">{t(lang, "settingsPreferences")}</div>
              {appVersion && <span className="settings-nav-version">{appVersion}</span>}
            </div>
          </div>

          <div className="settings-search" role="search">
            <Search size={13} aria-hidden="true" />
            <input
              ref={searchInput} className="input settings-search-input"
              value={settingsQuery}
              onChange={(event) => setSettingsQuery(event.currentTarget.value)}
              placeholder={t(lang, "settingsSearchPlaceholder")}
              aria-label={t(lang, "search")}
              spellCheck={false}
            />
            {settingsQuery && (
              <button type="button" className="settings-search-clear" onClick={endSearch} aria-label={t(lang, "settingsEndSearch")} title={t(lang, "settingsEndSearch")}>
                <X size={12} />
              </button>
            )}
          </div>

          <nav
            className="settings-nav-list"
            ref={navListRef}
            data-indicator-ready={navIndicator.ready ? "true" : "false"}
            role="tablist"
            aria-orientation="vertical"
            onKeyDown={handleTabKeyDown}
          >
            <span
              className={clsx("settings-nav-indicator", navIndicator.animated && "sliding-indicator-animated")}
              aria-hidden="true"
              style={navIndicator.style}
            />
            {navItems.map((item) => {
              const active = !isSearching && category === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active} tabIndex={item.id === category ? 0 : -1}
                  title={item.label}
                  className={active ? "settings-nav-item settings-nav-item-active" : "settings-nav-item"}
                  onClick={() => selectCategory(item.id)}
                >
                  <span className="settings-nav-icon">{item.icon}</span>
                  <span className="settings-nav-label">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <div className="settings-main-pane">
          <div className="settings-main-header">
            {isSearching ? (
              <div className="settings-search-banner">
                <div>
                  <div className="settings-main-title" title={settingsQuery.trim()}>{t(lang, "settingsSearchResults", { query: settingsQuery.trim() })}</div>
                  <div className="settings-main-desc" role="status">{t(lang, "settingsSearchMatches", { count: String(searchMatchCount ?? 0) })}</div>
                </div>
                <button type="button" className="btn-secondary" onClick={endSearch}>
                  <X size={12} /> {t(lang, "settingsEndSearch")}
                </button>
              </div>
            ) : (
              <div>
                <div className="settings-main-title">{activeNav.label}</div>
                <div className="settings-main-desc">{activeNav.description}</div>
              </div>
            )}
          </div>

          <div className="settings-main-scroll" ref={mainScrollRef}>
            <div className="settings-main-inner ui-enter" key={isSearching ? "search" : category}>
              {sections}
              {isSearching && searchMatchCount === 0 && (
                <div className="settings-empty-search">
                  <Search size={18} />
                  <span title={settingsQuery.trim()}>{t(lang, "settingsSearchNoResults", { query: settingsQuery.trim() })}</span>
                </div>
              )}
            </div>
          </div>

          {conflictNotice}
          <footer className="settings-footer">
            <div className="settings-footer-status" role="status">
              <span className={dirty ? "settings-status-dot settings-status-dot-dirty" : "settings-status-dot"} />
              <span>{saving ? t(lang, "savingEllipsis") : dirty ? t(lang, "unsavedChangesHint") : t(lang, "settingsSavedState")}</span>
            </div>
            <div className="settings-footer-actions">
              {dirty && (
                <button type="button" className="btn-secondary" disabled={saving} onClick={discard}>
                  <RotateCcw size={12} /> {t(lang, "discardNoSave")}
                </button>
              )}
              <button type="button" className={dirty ? "btn-primary settings-save settings-save-dirty" : "btn-primary settings-save"} disabled={!dirty || saving || !!conflictMessage} onClick={() => void commit()} title="Ctrl+S">
                {savedFeedback && !dirty ? <span className="action-feedback-pop"><Check size={12} /></span> : <Save size={12} />} {dirty ? t(lang, "saveChanges") : t(lang, "save")}
              </button>
            </div>
          </footer>
        </div>
      </div>
    );
  }

  return (
    <div className="settings-page" ref={settingsPageRef} onKeyDown={onKeyDown}>
      <header className="settings-hero">
        <div className="settings-hero-top">
          <div className="settings-hero-icon"><Settings2 size={15} /></div>
          <div className="settings-hero-heading">
            <div className="settings-hero-title">{t(lang, "settingsPreferences")}</div>
            <div className="settings-hero-subtitle">
              {dirty
                ? <span className="settings-dirty-note">{t(lang, "unsavedChangesHint")}</span>
                : t(lang, "settingsHeroHint")}
            </div>
          </div>
          <button className={dirty ? "btn-primary settings-save settings-save-dirty" : "btn-primary settings-save"} disabled={!dirty || saving || !!conflictMessage} onClick={() => void commit()} title="Ctrl+S">
            {savedFeedback && !dirty ? <span className="action-feedback-pop"><Check size={12} /></span> : <Save size={12} />} {dirty ? t(lang, "saveChanges") : t(lang, "save")}
          </button>
        </div>
        {conflictNotice}
        <div className="settings-search" role="search">
          <Search size={13} aria-hidden="true" />
          <input
            ref={searchInput} className="input settings-search-input"
            value={settingsQuery}
            onChange={(event) => setSettingsQuery(event.currentTarget.value)}
            placeholder={t(lang, "settingsSearchPlaceholder")}
            aria-label={t(lang, "search")}
            spellCheck={false}
          />
          {settingsQuery && (
            <button type="button" className="settings-search-clear" onClick={endSearch} aria-label={t(lang, "settingsEndSearch")} title={t(lang, "settingsEndSearch")}>
              <X size={12} />
            </button>
          )}
        </div>
      </header>

      <div className="settings-sections">
        {sections}
      </div>
    </div>
  );
}
