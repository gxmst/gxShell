# gxShell Mobile (Android Companion)

Zero-server embedded-WebView companion for gxShell ("Android Wails"):

- **Go Core (`mobile/core`)**: Reuses `gxShell/backend/*` (`ssh`, `monitor`, `docker`, `services`, `config`, `backup`) locally on `127.0.0.1:0` with a per-launch 256-bit token + `HttpOnly; SameSite=Strict` cookie and AES-256-GCM encrypted secret vault (`secrets.enc`).
- **Mobile UI (`mobile/web`)**: Lean React 18 + TypeScript + xterm.js UI built into `mobile/core/webui/dist` and embedded into the Go binary via `//go:embed`.
- **Android Shell (`mobile/android`)**: Thin Kotlin foreground service (`CoreService`) + Android Keystore master key wrapper (`KeystoreHelper`) + WebView hosting the local Go core (`gxshellcore.aar`).

## Terminal history and display preferences

The visible terminal subscribes to output and acknowledges each update after
xterm parses it. Background sessions send unread indicators. After a gap, the
core can replay the most recent 64 KiB for that session. The session picker
keeps the last eight disconnected terminals available for read-only review
until the core stops. These snapshots stay in memory.

Android stores theme, language and terminal font size in app preferences so
they survive a change of loopback port. A standalone browser preview uses
local storage for its current origin.

## Check a running tmux task

Connect to the same server and account that started the task. Open the SSH
terminal and choose **More actions → Remote tmux sessions**. This lists existing
sessions on the account's default tmux socket, with their IDs, window counts
and attached client counts. The remote account needs a POSIX shell and tmux
3.2 or later on the SSH command path. The `-N` and `ignore-size` flags were
added in [tmux 3.2](https://github.com/tmux/tmux/blob/3.2/CHANGES). The
workflow was tested with tmux 3.5a.

Select a session to read its active pane. **Refresh** takes a new snapshot.
Each snapshot includes the visible screen and up to 100 lines of history.
The reader rejects incomplete responses and results over 128 KiB. Browsing
uses short-lived SSH command channels and leaves the interactive shell,
tmux clients, window sizes and paste buffers alone.

Choose **Attach to session** and confirm to open an interactive terminal.
The phone shares the session's active window and can send input. It uses
the tmux `ignore-size` flag to preserve other clients' window sizes. If the
SSH connection, tmux session or current pane changes before confirmation,
refresh the preview before attaching again.

Choose **More actions → Detach phone** to close just this client. The original SSH
terminal remains in the session picker. Disconnecting that SSH terminal
also closes its child channels. Remote tmux settings still govern the lifetime
of a session when its last client leaves.

## Local Preview (No Android SDK Needed)

1. Build the embedded mobile UI:
   ```powershell
   Set-Location mobile\web
   npm install
   npm run build
   ```
2. Run the standalone dev runner:
   ```powershell
   Set-Location ..\..
   go run ./mobile/cmd/gxshell-mobile --listen 127.0.0.1:18920
   ```
   Open the printed tokenized `http://127.0.0.1:18920/?token=...` URL in your browser (DevTools mobile mode).

3. To preview inside **MuMu Player**:
   ```powershell
   go run ./mobile/cmd/gxshell-mobile --listen 0.0.0.0:18920
   ```
   Then open the printed `http://10.0.2.2:18920/?token=...` URL in MuMu's browser.

## Cloud APK Build (GitHub Actions)

Trigger `.github/workflows/android.yml` (`workflow_dispatch`, or push changes under `mobile/**` / `backend/backup/**`). Download the `gxShell-mobile-apk` artifact (`arm64` + `amd64` dual-arch), then drag `gxShell-mobile-debug.apk` into MuMu Player or run:

```powershell
& "C:\Program Files\Netease\MuMu\nx_main\adb.exe" install -r gxShell-mobile-debug.apk
```
