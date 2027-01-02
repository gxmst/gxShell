package main

import (
	"context"
	"embed"
	"fmt"
	"net/http"
	"os"
	"sync"

	"gxShell/internal/app"
	"gxShell/internal/desktop"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed build/windows/icon.png
var trayIcon []byte

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	a := app.NewApp()
	// Send absolute paths even to older Wails instances.
	paths := app.LaunchDocuments(os.Args[1:], "")
	os.Args = append(os.Args[:1], paths...)
	for _, path := range paths {
		app.SetStartupFilePath(a, path)
	}
	hooks := app.NewHooks(a)
	mux := http.NewServeMux()
	mux.Handle("/__gxshell/document/", app.DocumentAssetHandler(a))
	mux.Handle("/", application.BundledAssetFileServer(assets))
	options := application.Options{
		Name:     "gxShell",
		Windows:  app.DisplayChangeOptions(),
		Services: []application.Service{application.NewService(a)},
		Assets:   application.AssetOptions{Handler: mux},
	}
	release, err := app.SingleInstance(&options, "gxshell-2f6c1d8a-single-instance", hooks)
	if err != nil || release == nil {
		return err
	}
	release = sync.OnceFunc(release)
	defer release()
	host := application.New(options)
	firstWindow := host.Window.NewWithOptions(app.InitialWindowOptions(a))
	ctx := desktop.WithWindow(host.Context(), firstWindow)
	if err := hooks.Startup(ctx); err != nil {
		return err
	}
	app.SetTrayIcon(a, trayIcon)
	hooks.PrepareWindow(ctx)
	shutdown := sync.OnceFunc(func() {
		release()
		hooks.Shutdown(context.Background())
	})
	host.OnShutdown(shutdown)
	defer shutdown()
	return desktop.Run(host, release)
}
