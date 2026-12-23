//go:build windows

package app

import (
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/w32"
)

func applyNativeWindowChrome(win *application.WebviewWindow, spec windowThemeSpec, activeOverride *bool) {
	if win == nil {
		return
	}
	ptr := win.NativeWindow()
	if ptr == nil {
		return
	}
	if w32.IsCurrentlyHighContrastMode() || !w32.SupportsThemes() {
		return
	}
	hwnd := uintptr(ptr)
	w32.SetTheme(hwnd, spec.dark)
	if !w32.SupportsCustomThemes() {
		return
	}
	active := w32.GetForegroundWindow() == w32.HWND(hwnd)
	if activeOverride != nil {
		active = *activeOverride
	}
	titleBar, titleText, border := spec.chromeColors(active)
	w32.SetTitleBarColour(hwnd, titleBar)
	w32.SetTitleTextColour(hwnd, titleText)
	w32.SetBorderColour(hwnd, border)
}
