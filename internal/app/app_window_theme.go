package app

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	runtime "gxShell/internal/desktop"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type windowThemeSpec struct {
	name           string
	bg             application.RGBA
	dark           bool
	titleBar       application.RGBA
	titleBarMuted  application.RGBA
	titleText      application.RGBA
	titleTextMuted application.RGBA
	border         application.RGBA
}

var windowThemeTable = map[string]windowThemeSpec{
	"Light": {
		name:           "Light",
		bg:             application.NewRGB(230, 235, 242),
		dark:           false,
		titleBar:       application.NewRGB(239, 243, 248),
		titleBarMuted:  application.NewRGB(230, 235, 242),
		titleText:      application.NewRGB(26, 34, 48),
		titleTextMuted: application.NewRGB(83, 96, 117),
		border:         application.NewRGB(205, 215, 229),
	},
	"Slate Contrast": {
		name:           "Slate Contrast",
		bg:             application.NewRGB(223, 230, 240),
		dark:           false,
		titleBar:       application.NewRGB(237, 242, 248),
		titleBarMuted:  application.NewRGB(223, 230, 240),
		titleText:      application.NewRGB(22, 32, 48),
		titleTextMuted: application.NewRGB(80, 96, 119),
		border:         application.NewRGB(196, 208, 224),
	},
	"Yuzu Study": {
		name:           "Yuzu Study",
		bg:             application.NewRGB(244, 236, 220),
		dark:           false,
		titleBar:       application.NewRGB(247, 240, 226),
		titleBarMuted:  application.NewRGB(238, 228, 210),
		titleText:      application.NewRGB(46, 32, 20),
		titleTextMuted: application.NewRGB(99, 78, 56),
		border:         application.NewRGB(217, 197, 167),
	},
	"Sakura Mist": {
		name:           "Sakura Mist",
		bg:             application.NewRGB(244, 229, 236),
		dark:           false,
		titleBar:       application.NewRGB(247, 236, 241),
		titleBarMuted:  application.NewRGB(238, 221, 229),
		titleText:      application.NewRGB(53, 31, 45),
		titleTextMuted: application.NewRGB(114, 80, 103),
		border:         application.NewRGB(223, 192, 208),
	},
	"Matcha Green": {
		name:           "Matcha Green",
		bg:             application.NewRGB(226, 239, 231),
		dark:           false,
		titleBar:       application.NewRGB(234, 243, 237),
		titleBarMuted:  application.NewRGB(220, 234, 225),
		titleText:      application.NewRGB(22, 41, 29),
		titleTextMuted: application.NewRGB(68, 98, 78),
		border:         application.NewRGB(186, 212, 195),
	},
	"Dark": {
		name:           "Dark",
		bg:             application.NewRGB(9, 10, 13),
		dark:           true,
		titleBar:       application.NewRGB(16, 18, 23),
		titleBarMuted:  application.NewRGB(12, 14, 18),
		titleText:      application.NewRGB(237, 240, 246),
		titleTextMuted: application.NewRGB(139, 147, 163),
		border:         application.NewRGB(34, 38, 46),
	},
	"Deep Blue": {
		name:           "Deep Blue",
		bg:             application.NewRGB(4, 16, 31),
		dark:           true,
		titleBar:       application.NewRGB(7, 26, 50),
		titleBarMuted:  application.NewRGB(5, 19, 38),
		titleText:      application.NewRGB(237, 245, 255),
		titleTextMuted: application.NewRGB(142, 182, 222),
		border:         application.NewRGB(30, 66, 107),
	},
	"Ember Terminal": {
		name:           "Ember Terminal",
		bg:             application.NewRGB(10, 11, 9),
		dark:           true,
		titleBar:       application.NewRGB(17, 20, 15),
		titleBarMuted:  application.NewRGB(13, 15, 11),
		titleText:      application.NewRGB(242, 252, 230),
		titleTextMuted: application.NewRGB(168, 192, 142),
		border:         application.NewRGB(44, 57, 38),
	},
	"Twilight Amber": {
		name:           "Twilight Amber",
		bg:             application.NewRGB(18, 13, 9),
		dark:           true,
		titleBar:       application.NewRGB(26, 18, 13),
		titleBarMuted:  application.NewRGB(20, 14, 10),
		titleText:      application.NewRGB(255, 246, 235),
		titleTextMuted: application.NewRGB(212, 184, 154),
		border:         application.NewRGB(74, 50, 34),
	},
}

func resolveWindowThemeSpec(themeName string) windowThemeSpec {
	if spec, ok := windowThemeTable[strings.TrimSpace(themeName)]; ok {
		return spec
	}
	return windowThemeTable["Light"]
}

func winColorRef(c application.RGBA) *uint32 {
	v := uint32(c.Red) | uint32(c.Green)<<8 | uint32(c.Blue)<<16
	return &v
}

func (s windowThemeSpec) chromeColors(active bool) (titleBar, titleText, border uint32) {
	bar := s.titleBarMuted
	text := s.titleTextMuted
	if active {
		bar = s.titleBar
		text = s.titleText
	}
	return *winColorRef(bar), *winColorRef(text), *winColorRef(s.border)
}

func applyWindowThemeOptions(options *application.WebviewWindowOptions, themeName string) {
	spec := resolveWindowThemeSpec(themeName)
	options.BackgroundColour = spec.bg
	activeTheme := &application.WindowTheme{
		BorderColour:    winColorRef(spec.border),
		TitleBarColour:  winColorRef(spec.titleBar),
		TitleTextColour: winColorRef(spec.titleText),
	}
	inactiveTheme := &application.WindowTheme{
		BorderColour:    winColorRef(spec.border),
		TitleBarColour:  winColorRef(spec.titleBarMuted),
		TitleTextColour: winColorRef(spec.titleTextMuted),
	}
	if spec.dark {
		options.Windows.Theme = application.Dark
		options.Windows.CustomTheme.DarkModeActive = activeTheme
		options.Windows.CustomTheme.DarkModeInactive = inactiveTheme
	} else {
		options.Windows.Theme = application.Light
		options.Windows.CustomTheme.LightModeActive = activeTheme
		options.Windows.CustomTheme.LightModeInactive = inactiveTheme
	}
}

func appendURLThemeParam(rawURL, themeName string) string {
	return appendURLWindowParams(rawURL, themeName, "")
}

func appendURLWindowParams(rawURL, themeName, lang string) string {
	spec := resolveWindowThemeSpec(themeName)
	base := strings.TrimSpace(rawURL)
	if base == "" {
		base = "/"
	}
	parsed, err := url.Parse(base)
	if err != nil {
		return rawURL
	}
	query := parsed.Query()
	query.Set("theme", spec.name)
	if trimmedLang := strings.TrimSpace(lang); trimmedLang != "" {
		query.Set("lang", trimmedLang)
	}
	parsed.RawQuery = query.Encode()
	return parsed.String()
}

// ApplyInitialMainWindowTheme reads the persisted theme and language before
// creating the main native window so frame 0 matches the user's palette and
// locale instead of flashing defaults.
func ApplyInitialMainWindowTheme(options *application.WebviewWindowOptions) {
	themeName := "Light"
	lang := ""
	if base, err := os.UserConfigDir(); err == nil {
		if raw, err := os.ReadFile(filepath.Join(base, "gxShell", "settings.json")); err == nil {
			var persisted struct {
				ThemeName string `json:"themeName"`
				Language  string `json:"language"`
			}
			if json.Unmarshal(raw, &persisted) == nil {
				if persisted.ThemeName != "" {
					themeName = persisted.ThemeName
				}
				lang = persisted.Language
			}
		}
	}
	applyWindowThemeOptions(options, themeName)
	options.URL = appendURLWindowParams(options.URL, themeName, lang)
}

func normalizeUIScale(scale int) int {
	if scale < 50 || scale > 200 {
		return 100
	}
	return scale
}

func (a *App) windowRuntimePrefs() (themeName, lang string, scale int) {
	a.windowMu.Lock()
	themeName = a.activeTheme
	lang = a.activeLang
	scale = a.activeScale
	a.windowMu.Unlock()
	if themeName != "" && scale > 0 {
		return themeName, lang, scale
	}

	resolvedTheme := "Light"
	resolvedLang := ""
	resolvedScale := 100
	if a.store != nil {
		if settings, err := a.store.GetSettings(); err == nil {
			if settings.ThemeName != "" {
				resolvedTheme = resolveWindowThemeSpec(settings.ThemeName).name
			}
			resolvedLang = strings.TrimSpace(settings.Language)
			resolvedScale = normalizeUIScale(settings.UIScale)
		}
	}

	a.windowMu.Lock()
	if a.activeTheme == "" {
		a.activeTheme = resolvedTheme
	}
	if a.activeLang == "" && resolvedLang != "" {
		a.activeLang = resolvedLang
	}
	if a.activeScale <= 0 {
		a.activeScale = resolvedScale
	}
	themeName = a.activeTheme
	lang = a.activeLang
	scale = a.activeScale
	a.windowMu.Unlock()
	return themeName, lang, scale
}

func (a *App) currentThemeName() string {
	themeName, _, _ := a.windowRuntimePrefs()
	return themeName
}

func (a *App) updateWindowRuntimePrefs(themeName, lang string, scale int) {
	spec := resolveWindowThemeSpec(themeName)
	a.windowMu.Lock()
	a.activeTheme = spec.name
	a.activeLang = strings.TrimSpace(lang)
	a.activeScale = normalizeUIScale(scale)
	a.windowMu.Unlock()
}

// syncOpenWindowThemes pushes updated native background and OS titlebar/border
// chrome to the main window and every open child window when the theme changes.
func (a *App) syncOpenWindowThemes(themeName string) {
	spec := resolveWindowThemeSpec(themeName)
	ctx := a.ctx.Get()
	var targets []*application.WebviewWindow
	if main := runtime.MainWindow(ctx); main != nil {
		targets = append(targets, main)
	}
	a.windowMu.Lock()
	a.activeTheme = spec.name
	for _, view := range a.viewWindows {
		if view != nil && view.window != nil {
			targets = append(targets, view.window)
		}
	}
	a.windowMu.Unlock()
	if len(targets) == 0 {
		return
	}
	application.InvokeAsync(func() {
		for _, win := range targets {
			win.SetBackgroundColour(spec.bg)
			applyNativeWindowChrome(win, spec, nil)
		}
	})
}
