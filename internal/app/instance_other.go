//go:build !windows

package app

import "github.com/wailsapp/wails/v3/pkg/application"

// SingleInstance delegates ownership and forwarding to Wails on other platforms.
func SingleInstance(options *application.Options, id string, hooks Hooks) (func(), error) {
	options.SingleInstance = &application.SingleInstanceOptions{
		UniqueID: id,
		OnSecondInstanceLaunch: func(data application.SecondInstanceData) {
			if len(data.Args) > 0 {
				paths := LaunchDocuments(data.Args[1:], data.WorkingDir)
				application.InvokeAsync(func() {
					if hooks.CanLaunch() {
						hooks.SecondInstanceLaunch(paths)
					}
				})
			}
		},
	}
	return func() {}, nil
}
