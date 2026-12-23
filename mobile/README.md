# gxShell Mobile (Android Companion)

Zero-server embedded-WebView companion for gxShell ("Android Wails"):

- **Go Core (`mobile/core`)**: Reuses `gxShell/backend/*` (`ssh`, `monitor`, `docker`, `services`, `config`, `backup`) locally on `127.0.0.1:0` with a per-launch 256-bit token + `HttpOnly; SameSite=Strict` cookie and AES-256-GCM encrypted secret vault (`secrets.enc`).
- **Mobile UI (`mobile/web`)**: Lean React 18 + TypeScript + xterm.js UI built into `mobile/core/webui/dist` and embedded into the Go binary via `//go:embed`.
- **Android Shell (`mobile/android`)**: Thin Kotlin foreground service (`CoreService`) + Android Keystore master key wrapper (`KeystoreHelper`) + WebView hosting the local Go core (`gxshellcore.aar`).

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
