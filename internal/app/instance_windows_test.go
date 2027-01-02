package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"testing"
	"time"

	"gxShell/internal/desktop"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

// Each Wails host needs a fresh process. Reuse the same instance ID on
// restart, independent of any real gxShell running on the developer's PC.
func TestWindowsDesktopRestart(t *testing.T) {
	const document = "打开 文档.md"
	id := os.Getenv("GXSHELL_TEST_DESKTOP_ID")
	if id == "" {
		id = fmt.Sprintf("gxShell-test-%d", os.Getpid())
		for _, sender := range []string{"wails", "current"} {
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestWindowsDesktopRestart$", "-test.v")
			data := t.TempDir()
			// WebView2 releases BrowserMetrics files asynchronously, after its
			// parent process has exited. Give it time before TempDir cleanup.
			t.Cleanup(func() {
				deadline := time.Now().Add(5 * time.Second)
				for time.Now().Before(deadline) {
					if os.RemoveAll(filepath.Join(data, "webview")) == nil {
						return
					}
					time.Sleep(50 * time.Millisecond)
				}
			})
			cmd.Env = append(os.Environ(), "GXSHELL_TEST_DESKTOP_ID="+id, "GXSHELL_TEST_SENDER="+sender, "APPDATA="+data)
			out, err := cmd.CombinedOutput()
			cancel()
			if err != nil || !bytes.Contains(out, []byte("desktop cleanup verified")) {
				t.Fatalf("launch with %s sender: %v\n%s", sender, err, out)
			}
		}
		return
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil {
		t.Fatal(err)
	}
	defer windows.CoUninitialize()

	secondary := os.Args[len(os.Args)-1] == document
	if secondary && os.Getenv("GXSHELL_TEST_SENDER") == "wails" {
		// Older builds forward and exit inside application.New.
		application.New(application.Options{SingleInstance: &application.SingleInstanceOptions{UniqueID: id}})
		t.Fatal("legacy sender failed to find the primary")
	}
	forwarded := make(chan []string, 1)
	// A current sender must retry when it encounters a closing receiver.
	rejectOnce := os.Getenv("GXSHELL_TEST_SENDER") == "current"
	release, err := acquireInstance(id, Hooks{
		CanLaunch: func() bool {
			if rejectOnce {
				rejectOnce = false
				return false
			}
			return true
		},
		SecondInstanceLaunch: func(args []string) { forwarded <- args },
	})
	if err != nil {
		t.Fatal(err)
	}
	if secondary {
		if release != nil {
			release()
			t.Fatal("second process acquired the primary lock")
		}
		return
	}
	if release == nil {
		t.Fatal("could not acquire the primary lock")
	}
	a := NewApp()
	var stopped, cleaned int
	host := application.New(application.Options{
		Name:    id,
		Windows: application.WindowsOptions{WndClass: id, WebviewUserDataPath: filepath.Join(os.Getenv("APPDATA"), "webview")},
		OnShutdown: func() {
			stopped++
			a.shutdown(context.Background())
		},
		PostShutdown: func() { cleaned++ },
	})
	win := host.Window.NewWithOptions(application.WebviewWindowOptions{
		Name: "main", Hidden: true, HTML: "<p>test</p>",
	})
	a.ctx.Set(desktop.WithWindow(host.Context(), win))
	icon, err := os.ReadFile(filepath.Join("..", "..", "build", "windows", "icon.png"))
	if err != nil {
		t.Fatal(err)
	}
	SetTrayIcon(a, icon)
	SetupSystemTray(a)
	probe := sync.OnceFunc(func() {
		ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestWindowsDesktopRestart$", "--", document)
		cmd.Dir = t.TempDir()
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Errorf("forwarding process: %v\n%s", err, out)
		} else {
			select {
			case args := <-forwarded:
				if len(args) == 0 || args[len(args)-1] != filepath.Join(cmd.Dir, document) {
					t.Errorf("unexpected forwarded arguments: %q", args)
				}
			case <-ctx.Done():
				t.Error("second launch never reached the primary")
			}
		}
		a.CloseWindow()
	})
	win.OnWindowEvent(events.Windows.WebViewNavigationCompleted, func(*application.WindowEvent) { probe() })
	err = desktop.Run(host, release)
	if err != nil {
		t.Fatal(err)
	}
	if stopped != 1 || cleaned != 1 {
		t.Fatalf("shutdown hooks ran %d times, completed cleanup %d times", stopped, cleaned)
	}
	// Verify before this process exits, while any leaked handles still exist.
	handle, err := windows.OpenMutex(windows.SYNCHRONIZE, false, w32.MustStringToUTF16Ptr("wails-app-"+id+"-sim"))
	if err == nil {
		windows.CloseHandle(handle)
	}
	if !errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		t.Fatalf("mutex survived shutdown: %v", err)
	}
	t.Log("desktop cleanup verified")
}

func TestWindowsLaunchTimeout(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	id := fmt.Sprintf("gxShell-unresponsive-%d", os.Getpid())
	release, err := acquireInstance(id, Hooks{CanLaunch: func() bool { return true }, SecondInstanceLaunch: func([]string) {}})
	if err != nil || release == nil {
		t.Fatalf("create instance: %v", err)
	}
	defer release()
	hwnd := w32.FindWindowW(w32.MustStringToUTF16Ptr("wails-app-"+id+"-sic"), w32.MustStringToUTF16Ptr("wails-app-"+id+"-siw"))
	if hwnd == 0 {
		t.Fatal("no instance window")
	}
	// Keep the owner alive but deliberately don't pump its messages.
	result := make(chan error, 1)
	go func() { result <- forwardLaunch(hwnd, os.Args, 100*time.Millisecond) }()
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("reported success forwarding to an unresponsive window")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("second launch blocked indefinitely")
	}
}
