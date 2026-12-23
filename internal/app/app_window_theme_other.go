//go:build !windows

package app

import "github.com/wailsapp/wails/v3/pkg/application"

func applyNativeWindowChrome(_ *application.WebviewWindow, _ windowThemeSpec, _ *bool) {}
