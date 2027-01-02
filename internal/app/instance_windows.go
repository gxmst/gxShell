package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"
	"unsafe"

	"gxShell/backend/i18n"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

// Keep the Wails 3.1 names and WM_COPYDATA format so desktop shortcuts and
// file associations pointing at an older build still reach the same app.
// Wails drops the CreateMutex handle and uses an unbounded SendMessage.
var (
	user32             = windows.NewLazySystemDLL("user32.dll")
	sendMessageTimeout = user32.NewProc("SendMessageTimeoutW")
	unregisterClass    = user32.NewProc("UnregisterClassW")
)

// COPYDATASTRUCT with a typed pointer. The receiver may only read the
// sender's buffer during the window procedure.
type instanceMessage struct {
	kind uintptr
	size uint32
	data *uint16
}

// SingleInstance returns a release function for the primary process, or nil
// after forwarding. Acquire and release on the Wails UI thread.
func SingleInstance(_ *application.Options, id string, hooks Hooks) (func(), error) {
	release, err := acquireInstance(id, hooks)
	if err != nil {
		// Explorer launches have no stderr. Keep the warning bounded too,
		// even if the user double-clicks repeatedly and walks away.
		dialog := user32.NewProc("MessageBoxTimeoutW")
		if dialog.Find() == nil {
			message := i18n.Text(readTrayLanguage(),
				"无法启动或唤醒 gxShell。请稍后重试。如果问题持续，请在任务管理器中查看 gxShell 的运行状态。",
				"Could not start or activate gxShell. Try again shortly. If this continues, check gxShell in Task Manager.")
			dialog.Call(0, uintptr(unsafe.Pointer(w32.MustStringToUTF16Ptr(message))),
				uintptr(unsafe.Pointer(w32.MustStringToUTF16Ptr("gxShell"))),
				windows.MB_OK|windows.MB_ICONWARNING|windows.MB_SETFOREGROUND, 0, 10000)
		}
	}
	return release, err
}

func acquireInstance(id string, hooks Hooks) (func(), error) {
	name := "wails-app-" + id
	mutex := w32.MustStringToUTF16Ptr(name + "-sim")
	class := w32.MustStringToUTF16Ptr(name + "-sic")
	title := w32.MustStringToUTF16Ptr(name + "-siw")
	deadline := time.Now().Add(5 * time.Second)
	for {
		handle, err := windows.CreateMutex(nil, false, mutex)
		if err == nil {
			stop, err := listenForLaunch(class, title, hooks)
			if err != nil {
				windows.CloseHandle(handle)
				return nil, err
			}
			return func() {
				stop()
				windows.CloseHandle(handle)
			}, nil
		}
		if !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
			return nil, fmt.Errorf("create instance mutex: %w", err)
		}
		// CreateMutex also returns a live handle to an existing mutex.
		// Don't pin the primary's lock while it is shutting down.
		windows.CloseHandle(handle)
		if hwnd := w32.FindWindowW(class, title); hwnd != 0 {
			err := forwardLaunch(hwnd, os.Args, time.Until(deadline))
			if err == nil || !retryLaunch(err) {
				return nil, err
			}
		}
		// The owner may be creating its window or finishing shutdown.
		if time.Now().After(deadline) {
			return nil, errors.New("gxShell is running but its launch window is unavailable")
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func retryLaunch(err error) bool {
	// SMTO_ERRORONEXIT can report a destroyed receiver with a zero last error.
	return errors.Is(err, windows.ERROR_INVALID_WINDOW_HANDLE) || errors.Is(err, windows.ERROR_SUCCESS) ||
		errors.Is(err, windows.ERROR_TIMEOUT) || errors.Is(err, errLaunchRejected)
}

func forwardLaunch(hwnd w32.HWND, args []string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	dir, _ := os.Getwd()
	payload, err := json.Marshal(application.SecondInstanceData{Args: args, WorkingDir: dir})
	if err != nil {
		return err
	}
	buf, err := windows.UTF16FromString(string(payload))
	if err != nil {
		return err
	}
	msg := instanceMessage{kind: w32.WMCOPYDATA_SINGLE_INSTANCE_DATA, size: uint32(len(buf) * 2), data: &buf[0]}
	// Older Wails receivers return 0 or 1 on success. A current receiver
	// returns a sequence number. Wait for dispatch so a close between
	// WM_COPYDATA and the posted message cannot silently lose this launch.
	sequence, err := sendLaunchMessage(hwnd, w32.WM_COPYDATA, 0, &msg, deadline)
	if err != nil || sequence <= 1 {
		return err
	}
	for {
		delivered, err := sendLaunchMessage(hwnd, launchStatus, sequence, nil, deadline)
		if err != nil || delivered == 1 {
			return err
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func sendLaunchMessage(hwnd w32.HWND, message uint32, wp uintptr, data *instanceMessage, deadline time.Time) (uintptr, error) {
	timeout := time.Until(deadline)
	if timeout <= 0 {
		return 0, windows.ERROR_TIMEOUT
	}
	// SMTO_BLOCK | SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT
	var result uintptr
	ok, _, err := sendMessageTimeout.Call(hwnd, uintptr(message), wp, uintptr(unsafe.Pointer(data)),
		0x01|0x02|0x20, uintptr(max(1, timeout.Milliseconds())), uintptr(unsafe.Pointer(&result)))
	if ok == 0 {
		return 0, fmt.Errorf("existing gxShell instance did not respond: %w", err)
	}
	if result == launchRejected {
		return 0, errLaunchRejected
	}
	return result, nil
}

var errLaunchRejected = errors.New("existing gxShell instance could not accept the launch")

const (
	launchRejected = ^uintptr(0)
	dispatchLaunch = w32.WM_APP + 1
	launchStatus   = w32.WM_APP + 2
)

func listenForLaunch(class, title *uint16, hooks Hooks) (func(), error) {
	// Receive, dispatch and teardown all run on the HWND owner. Deferring to a
	// posted message lets the sender return before WebView2 pumps nested events.
	queued, delivered := uintptr(1), uintptr(1)
	var requests [][]string
	var dispatching, stopped bool
	proc := windows.NewCallback(func(hwnd w32.HWND, msg uint32, wp, lp uintptr) uintptr {
		if msg == launchStatus {
			if stopped || wp > queued || !hooks.CanLaunch() {
				return launchRejected
			}
			if wp <= delivered {
				return 1
			}
			return 0
		}
		if msg == dispatchLaunch {
			if !dispatching && !stopped {
				dispatching = true
				for len(requests) > 0 && hooks.CanLaunch() {
					args := requests[0]
					requests = requests[1:]
					hooks.SecondInstanceLaunch(args)
					delivered++
				}
				dispatching = false
			}
			return 0
		}
		if msg != w32.WM_COPYDATA {
			return w32.DefWindowProc(hwnd, msg, wp, lp)
		}
		if stopped || lp == 0 || len(requests) >= 16 || !hooks.CanLaunch() {
			return launchRejected
		}
		// LPARAM is an integer for many messages. Copy only the system-provided
		// COPYDATASTRUCT from this process while its native buffer is valid.
		var packet instanceMessage
		if err := windows.ReadProcessMemory(windows.CurrentProcess(), lp, (*byte)(unsafe.Pointer(&packet)), unsafe.Sizeof(packet), nil); err != nil {
			return launchRejected
		}
		if packet.kind != w32.WMCOPYDATA_SINGLE_INSTANCE_DATA || packet.data == nil ||
			packet.size < 2 || packet.size > 1<<20 {
			return launchRejected
		}
		// Wails 3.1 includes an extra byte after the UTF-16 terminator.
		raw := windows.UTF16ToString(unsafe.Slice(packet.data, packet.size/2))
		var data application.SecondInstanceData
		if json.Unmarshal([]byte(raw), &data) != nil || len(data.Args) == 0 {
			return launchRejected
		}
		if !w32.PostMessage(hwnd, dispatchLaunch, 0, 0) {
			return launchRejected
		}
		requests = append(requests, LaunchDocuments(data.Args[1:], data.WorkingDir))
		queued++
		return queued
	})
	wc := w32.WNDCLASSEX{ClassName: class, Instance: w32.GetModuleHandle(""), WndProc: proc}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if w32.RegisterClassEx(&wc) == 0 {
		return nil, errors.New("could not register gxShell instance window class")
	}
	unregister := func() {
		unregisterClass.Call(uintptr(unsafe.Pointer(class)), wc.Instance)
	}
	hwnd := w32.CreateWindowEx(0, class, title, 0, 0, 0, 0, 0, w32.HWND_MESSAGE, 0, wc.Instance, nil)
	if hwnd == 0 {
		unregister()
		return nil, errors.New("could not create gxShell instance window")
	}
	return func() {
		stopped = true
		requests = nil
		w32.DestroyWindow(hwnd)
		unregister()
	}, nil
}
