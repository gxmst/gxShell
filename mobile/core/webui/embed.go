package webui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var rawDist embed.FS

// FS returns the embedded mobile web distribution rooted at dist/ and reports
// whether index.html is present (i.e. mobile/web has been built).
func FS() (fs.FS, bool) {
	sub, err := fs.Sub(rawDist, "dist")
	if err != nil {
		return nil, false
	}
	f, err := sub.Open("index.html")
	if err != nil {
		return sub, false
	}
	_ = f.Close()
	return sub, true
}

// FallbackHTML is served when the embedded UI bundle has not been built yet.
const FallbackHTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>gxShell Mobile</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #0b101b; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; padding: 24px; box-sizing: border-box; }
    .card { max-width: 420px; border: 1px solid #1e293b; border-radius: 16px; background: #111827; padding: 20px; }
    code { display: block; margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: #020617; color: #7dd3fc; font-size: 13px; }
  </style>
</head>
<body>
  <div class="card">
    <h1 style="margin:0 0 8px;font-size:18px;">gxShell Mobile UI 尚未构建</h1>
    <p style="margin:0;color:#94a3b8;font-size:14px;line-height:1.5;">请先构建移动端前端静态资源，然后重启核心服务：</p>
    <code>cd mobile/web && npm install && npm run build</code>
  </div>
</body>
</html>`
