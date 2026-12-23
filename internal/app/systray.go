package app

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"gxShell/backend/types"
	"gxShell/internal/desktop"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const trayQuickConnectLimit = 8

func (a *App) setupSystemTray() *application.SystemTray {
	w := desktop.MainWindow(a.ctx.Get())
	if w == nil {
		return nil
	}
	host := application.Get()
	show := func() {
		w.Show()
		if w.IsMinimised() {
			w.UnMinimise()
		}
		w.Focus()
	}
	return a.installTray(host, show)
}

func (a *App) installTray(host *application.App, show func()) *application.SystemTray {
	lang := a.trayLanguage()
	labels := trayLabelsForLanguage(lang)
	tray := host.SystemTray.New()
	tray.SetIcon(a.trayIcon).SetTooltip(labels.tooltip)
	tray.SetMenu(a.buildTrayMenu(host, show, labels, a.trayProfiles()))
	tray.OnClick(show)

	a.trayMu.Lock()
	a.tray = tray
	a.trayHost = host
	a.trayShow = show
	a.trayMu.Unlock()
	return tray
}

// refreshSystemTray rebuilds the native tray menu and tooltip so language
// switches and profile edits appear immediately without restarting gxShell.
func (a *App) refreshSystemTray() {
	a.trayMu.Lock()
	tray := a.tray
	host := a.trayHost
	show := a.trayShow
	a.trayMu.Unlock()
	if tray == nil || host == nil {
		return
	}
	labels := trayLabelsForLanguage(a.trayLanguage())
	profiles := a.trayProfiles()
	application.InvokeAsync(func() {
		tray.SetTooltip(labels.tooltip)
		tray.SetMenu(a.buildTrayMenu(host, show, labels, profiles))
	})
}

func (a *App) trayLanguage() string {
	if a.store != nil {
		if settings, err := a.store.GetSettings(); err == nil && settings.Language != "" {
			return settings.Language
		}
	}
	return readTrayLanguage()
}

func (a *App) trayProfiles() []types.Profile {
	if a.store == nil {
		return nil
	}
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return nil
	}
	return profiles
}

func selectTrayQuickProfiles(profiles []types.Profile, limit int) []types.Profile {
	if len(profiles) == 0 || limit <= 0 {
		return nil
	}
	ranked := make([]types.Profile, 0, len(profiles))
	for _, p := range profiles {
		if strings.TrimSpace(p.Host) == "" || strings.TrimSpace(p.ID) == "" {
			continue
		}
		ranked = append(ranked, p)
	}
	sort.SliceStable(ranked, func(i, j int) bool {
		if ranked[i].Favorite != ranked[j].Favorite {
			return ranked[i].Favorite
		}
		if !ranked[i].LastConnectedAt.Equal(ranked[j].LastConnectedAt) {
			return ranked[i].LastConnectedAt.After(ranked[j].LastConnectedAt)
		}
		li := strings.ToLower(strings.TrimSpace(ranked[i].Name))
		if li == "" {
			li = strings.ToLower(strings.TrimSpace(ranked[i].Host))
		}
		lj := strings.ToLower(strings.TrimSpace(ranked[j].Name))
		if lj == "" {
			lj = strings.ToLower(strings.TrimSpace(ranked[j].Host))
		}
		return li < lj
	})
	if len(ranked) > limit {
		ranked = ranked[:limit]
	}
	return ranked
}

func trayProfileLabel(p types.Profile) string {
	name := strings.TrimSpace(p.Name)
	host := strings.TrimSpace(p.Host)
	label := name
	if label == "" {
		label = host
	} else if host != "" && !strings.EqualFold(name, host) {
		label = fmt.Sprintf("%s (%s)", name, host)
	}
	if p.Favorite {
		return "★ " + label
	}
	return label
}

func (a *App) buildTrayMenu(host *application.App, show func(), labels trayLabels, profiles []types.Profile) *application.Menu {
	menu := host.NewMenu()
	add := func(label string, action func()) {
		menu.Add(label).OnClick(func(*application.Context) {
			if show != nil {
				show()
			}
			action()
		})
	}
	add(labels.showWindow, func() {})
	menu.AddSeparator()

	quick := selectTrayQuickProfiles(profiles, trayQuickConnectLimit)
	sub := menu.AddSubmenu(labels.quickConnect)
	if len(quick) == 0 {
		sub.Add(labels.noSavedServers).SetEnabled(false)
	} else {
		for _, p := range quick {
			profileID := p.ID
			sub.Add(trayProfileLabel(p)).OnClick(func(*application.Context) {
				if show != nil {
					show()
				}
				host.Event.Emit("tray:connect-profile", profileID)
			})
		}
	}

	add(labels.newConnection, func() { host.Event.Emit("tray:new-connection") })
	add(labels.openTextFile, func() { host.Event.Emit("tray:open-markdown") })
	menu.AddSeparator()
	add(labels.settings, func() { host.Event.Emit("tray:settings") })
	menu.AddSeparator()
	add(labels.quit, a.requestFrontendClose)
	return menu
}

type trayLabels struct {
	tooltip          string
	showWindow       string
	showWindowTip    string
	quickConnect     string
	noSavedServers   string
	newConnection    string
	newConnectionTip string
	openTextFile     string
	openTextFileTip  string
	settings         string
	settingsTip      string
	quit             string
	quitTip          string
}

func loadTrayLabels() trayLabels {
	return trayLabelsForLanguage(readTrayLanguage())
}

func trayLabelsForLanguage(lang string) trayLabels {
	if lang == "zh-CN" {
		return trayLabels{
			tooltip:          "gxShell - SSH 客户端",
			showWindow:       "显示窗口",
			showWindowTip:    "显示主窗口",
			quickConnect:     "常用服务器",
			noSavedServers:   "暂无保存的服务器",
			newConnection:    "新建 SSH 连接",
			newConnectionTip: "创建新的 SSH 连接",
			openTextFile:     "打开文本文件",
			openTextFileTip:  "打开文本文件",
			settings:         "设置",
			settingsTip:      "打开设置",
			quit:             "退出",
			quitTip:          "退出应用",
		}
	}
	return trayLabels{
		tooltip:          "gxShell - SSH Client",
		showWindow:       "Show Window",
		showWindowTip:    "Show the main window",
		quickConnect:     "Quick Connect",
		noSavedServers:   "No saved servers",
		newConnection:    "New SSH Connection",
		newConnectionTip: "Create a new SSH connection",
		openTextFile:     "Open Text File",
		openTextFileTip:  "Open a text file",
		settings:         "Settings",
		settingsTip:      "Open settings",
		quit:             "Quit",
		quitTip:          "Quit the application",
	}
}

func readTrayLanguage() string {
	base, err := os.UserConfigDir()
	if err != nil {
		return "en"
	}
	data, err := os.ReadFile(filepath.Join(base, "gxShell", "settings.json"))
	if err != nil {
		return "en"
	}
	var settings struct {
		Language string `json:"language"`
	}
	if err := json.Unmarshal(data, &settings); err != nil || settings.Language == "" {
		return "en"
	}
	return settings.Language
}
