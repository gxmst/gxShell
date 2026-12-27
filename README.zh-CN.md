# gxShell

[![最新版本](https://img.shields.io/github/v/release/gxmst/gxShell?display_name=tag)](https://github.com/gxmst/gxShell/releases/latest)
[![CI](https://github.com/gxmst/gxShell/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/gxmst/gxShell/actions/workflows/verify.yml)
[![许可证](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
![Windows](https://img.shields.io/badge/platform-Windows%20x64-0078d4.svg)

gxShell 是一个基于 Go、Wails 和 WebView2 构建的 Windows SSH 工作台，
以小巧、简洁的桌面界面整合终端、SFTP、监控与远程文件编辑。

你可以配置自己的兼容模型 API 使用内置 AI 助手，也可以让 Claude Code、Codex
等支持 CLI 或 MCP 的工具复用已有 SSH 连接。Agent 用别名指定服务器，无需把 SSH
密码或私钥交给它；远程操作受授权控制和限时信任管理，外部 CLI / MCP 接入默认关闭。

[下载](#下载) · [演示](#演示) · [Agent 使用规范](docs/agent-guide.md) · [English](README.md)

[![gxShell 浅色工作台中的 SSH 终端、连接质量监控和独立 SFTP 文件窗口](docs/assets/workbench-light.zh-CN.webp)](docs/assets/workbench-light.zh-CN.webp)

*以下图片和视频均使用真实界面，服务器、命令、指标与文档都是虚构演示数据，
不包含个人服务器信息。*

## 下载

**[下载 Windows x64 版](https://github.com/gxmst/gxShell/releases/latest)** · [1.9.0 更新内容](CHANGELOG.md#190---2026-12-27)

运行需要 Windows 10/11 x64 和 Microsoft WebView2 Runtime。请从同一发布页下载 Windows
压缩包和 `SHA256SUMS.txt`。以 1.9.0 为例，在下载目录运行以下命令，将结果与校验文件比对。

```powershell
Get-FileHash .\gxShell-v1.9.0-windows-amd64.zip -Algorithm SHA256
```

校验一致后解压，双击根目录的 `gxShell.exe` 启动。程序尚未签名，首次运行时 Windows
可能显示 SmartScreen 提示。可选 CLI 和使用说明位于 `CLI/`，便携 Skill 位于 `skills/gxshell/`。

**1.9.0** 支持按服务器筛选标签、单独切换一个 SSH 终端的编码，以及逐步审阅并执行
Markdown 运维手册。双栏 SFTP 可比对文件内容、重试失败项，并在解压合并前预览冲突。

[Android 伴侣](mobile/README.md) 单独构建，可从 [Android Actions](https://github.com/gxmst/gxShell/actions/workflows/android.yml) 下载调试版 APK。

## 接入 AI 客户端

在设置中开启「CLI / MCP 服务」并重启 gxShell，再给需要开放的服务器启用访问
并设置别名。使用期间保持 gxShell 运行。

MCP 在 AI 客户端的全局或项目设置中注册一次即可，同一范围的新对话无需重复配置。
从解压后的发布目录生成 stdio 配置片段：

```powershell
.\CLI\gxshell-cli.exe mcp config --client claude --transport stdio
.\CLI\gxshell-cli.exe mcp config --client codex --transport stdio
```

将对应片段合入客户端设置；这两个命令只输出配置，不会自动注册。stdio 自动
读取本机令牌，无需将令牌写进配置；也可使用需要令牌认证的 Streamable HTTP
入口 `http://127.0.0.1:56789/mcp`。详见 [MCP 接入指南](docs/mcp.zh-CN.md)。
能够执行本机命令的客户端仍可使用 [CLI 和 Agent 规范](docs/agent-guide.md)，
两种入口共用审批和 SSH 会话。

[gxshell Skill](skills/README.md) 包含 Agent 规范和 CLI 参考文档。在解压目录或仓库根目录
运行 `.\scripts\install-skill.ps1 -Client claude` 或 `.\scripts\install-skill.ps1 -Client codex` 即可安装。

## 演示

[![终端、远程文档与命令授权的动态预览，点击下载完整视频](docs/marketing/assets/readme/demo-preview.gif)](https://github.com/gxmst/gxShell/raw/refs/heads/main/docs/marketing/assets/gxshell-english-demo.mp4)

**[下载完整 39 秒演示（MP4，1080p）](https://github.com/gxmst/gxShell/raw/refs/heads/main/docs/marketing/assets/gxshell-english-demo.mp4)**
· [英文字幕](docs/marketing/assets/gxshell-english-demo.srt)

上方短动图展示三个场景。完整静音视频依次演示服务器检查、远程说明文档与配置文件，
以及审阅外部 Agent 请求、只批准其中的只读检查。视频界面与说明为英文。

## 主要功能

### 内置 AI，兼顾外部 Agent 调用

内置助手可以使用终端上下文和远程工具；可选的本地 CLI 让外部 Agent 复用已保存
的连接，无需把 SSH 凭据复制到提示词或 Agent 配置中。`secret://` 引用也能避免
把命名密钥的值放进提示词和命令参数。

在「设置 → 凭据库」的掩码输入框中录入凭据，可替换、删除及复制引用。
CLI/MCP 结果和 AI 上下文中已识别的凭据会在送往模型前捕获到本地凭据库，
返回可复用引用；捕获失败时遮蔽原值。通过 CLI 的 `--secret` 选项或 MCP 工具
的 `secrets` 对象，将引用绑定到环境变量后使用。

内置助手支持 OpenAI 兼容、Anthropic、Gemini 和 Ollama 四类协议。巡检 Agent
生成带 AI 观点、证据引用和人工确认的结构化报告；多主机模式为 2～12 台已连接
服务器分别运行独立的 Agent 实例，最多同时运行 3 台。流程、限制和评测方式见
[AI 巡检说明](docs/ai-inspection.md)。

在「设置 → 备份与更新 → 本地 Runbook 知识库」添加目录后，打开「工具 → 命令 → 运维手册」，
或按 `Ctrl+K` 搜索「运维手册」。检索 Markdown 手册，选择具名步骤和 SSH 终端，核对原文后逐步审批。
可选择独立收集退出码或发送到交互终端，并从「通知中心 → 变更审计」记录人工复查结论。
[手册写法与执行范围](docs/features.md#named-runbook-steps)

逐项审阅操作，只批准需要执行的内容。普通信任可按 1、4、8、24 小时授予，敏感和
高风险操作仍需确认。另可经原生确认开启「完全信任 1 小时」，CLI/MCP 命令（包括
凭据使用）不再弹执行审批，输出保护及已识别的主机自毁拦截仍生效。信任到期自动
失效，也可主动撤销；复制或导入不会继承授权。这些机制不是任意脚本的执行沙箱。
详见[安全模型](docs/security.md)。

[![命令授权界面：取消服务重启，只选中两项只读检查](docs/marketing/assets/readme/agent-review.webp)](docs/marketing/assets/03-agent-review.png)

### 在终端旁浏览文件与文档

浏览远程目录、阅读 Markdown 运维说明、编辑部署配置，都可以在同一工作台完成。
比对两份文档时默认包含未保存的草稿，也可右键单击文本标签，选择「对比已保存版本」。

| SFTP 与终端 | 远程说明文档 |
| --- | --- |
| [![SSH 终端旁的远程 SFTP 目录](docs/marketing/assets/readme/files.webp)](docs/marketing/assets/02-files.png) | [![带文件导航和大纲的远程 Markdown 文档](docs/marketing/assets/readme/documents.webp)](docs/marketing/assets/02-documents.png) |

<details>
<summary>查看配置编辑器</summary>

[![虚构的 YAML 部署配置处于编辑模式](docs/marketing/assets/readme/editor.webp)](docs/marketing/assets/02-editor.png)

</details>

<details>
<summary>展开完整功能列表</summary>

- 本地 CLI 和 HTTP API，让脚本和 AI agent 借助本应用操作服务器：只能用 alias 指定目标、原生确认、限时信任，以及 `secret://` 引用（凭据不进入模型提示词和进程参数）。
- [MCP 服务](docs/mcp.zh-CN.md)：同时支持 stdio 和 Streamable HTTP，供 Claude Code、Codex 等客户端接入，复用现有授权和 SSH 连接。
- [应用代理](docs/proxy.zh-CN.md)：AI 和更新请求支持跟随系统、直连或手动 HTTP/HTTPS/SOCKS5，可单独开启 SSH 第一跳代理。
- 内置 AI 助手支持 OpenAI 兼容、Anthropic、Gemini 和 Ollama 四类协议，支持流式回复和终端上下文，远程工具调用前必须确认。
- 多会话 SSH 终端，同一服务器可开多个独立终端，支持二／四分屏、命名工作区、重连和同步广播输入。可见标签均衡分配宽度，`+N` 可打开完整可搜索列表；固定标签保留独立区域，并支持按服务器分组、稳定终端编号和经过确认的批量关闭。
- 按服务器保存终端外观、SSH 字符编码、TERM 类型及退格／删除键配置。
- SFTP 浏览、流水线上传、下载、暂停／取消及带临时文件内容校验的断点续传，以及本地/远程文档工作流。
- 通过 SSH 提供 Linux 和 Windows 主机监控、Docker、隧道、服务、防火墙、Cron 和网站工具。
- 本地／远程文档导航与编辑，支持 Markdown、JSON／JSONC／JSONL／NDJSON、源码和部署文件；支持 Mermaid 缩放、PDF 只读查看和大文本按需预览。
- 加密配置备份，支持导入预览、冲突处理、可选凭据／私钥，以及导入失败回滚。
- 终端录制为 asciinema `.cast` 文件，内置播放器；另可启用文本日志，并按保留期和总量自动清理。
- Windows 托盘、文件关联、拖放打开和更新提示。

</details>

## 快捷键

| 快捷键 | 操作 |
| --- | --- |
| `Ctrl+K` | 搜索服务器、会话、命令和工作区操作 |
| `Ctrl+F` | 在终端或文档中搜索 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 切换前后标签 |
| `Alt+1` … `Alt+9` | 跳转到对应标签 |
| `Ctrl+Shift+W` | 关闭当前标签 |
| `Ctrl+S` | 保存已编辑文档 |

## 安全

- 密码、密钥口令和 AI API Key 使用系统凭据存储或加密回退存储。
- CLI 默认关闭；明确开启后仅监听本机，使用令牌保护，按 profile 显式启用，并受原生确认保护。
- AI 和 CLI 执行前会检查危险命令和敏感路径。
- 命名凭据原值，以及 CLI/MCP 结果和 AI 上下文中已识别的凭据，在交付前由本地保护；任意变换及未知的无标签凭据仍可能避过识别。
- 应用不发送遥测；可选的公开 Release 检查默认关闭。

详见[安全模型](docs/security.md)。

## 文档

| 主题 | 文档 |
| --- | --- |
| 功能说明 | [docs/features.md](docs/features.md) |
| 加密备份与迁移 | [docs/development/backup-migration.md](docs/development/backup-migration.md) |
| 会话日志清理 | [docs/development/session-log-retention.md](docs/development/session-log-retention.md) |
| CLI 和本地 API | [docs/cli.md](docs/cli.md) |
| MCP 接入 | [docs/mcp.zh-CN.md](docs/mcp.zh-CN.md) |
| 应用代理 | [docs/proxy.zh-CN.md](docs/proxy.zh-CN.md) |
| 标签管理 | [docs/development/tab-management.md](docs/development/tab-management.md) |
| Agent 执行规范 | [docs/agent-guide.md](docs/agent-guide.md) |
| 架构说明 | [docs/architecture.md](docs/architecture.md) |
| 开发 | [docs/development.md](docs/development.md) |
| 发布流程 | [docs/releasing.md](docs/releasing.md) |
| 变更记录 | [CHANGELOG.md](CHANGELOG.md) |

## 已知限制

- 正式发布支持 Windows x64；Linux 和 macOS 桌面构建仅是实验性 CI 产物。
- WebView2、托盘、系统凭据存储和文件关联在非支持版本上可能存在差异。
- 监控 Windows 主机需要能通过 SSH 调用 PowerShell。Docker 管理通过 SSH 调用远端的 Docker 命令行工具。
- ProxyJump 支持一层跳板机；终端分屏最多同时显示四个终端。
- 文本编辑支持最大 5 MiB 的 UTF-8 文件；PDF 为只读查看，最大 50 MiB。

## 许可证

gxShell 使用 [GNU Affero General Public License v3.0](LICENSE) 授权。

允许商业使用。衍生作品必须以相同许可证发布；如果你把修改后的版本作为网络服务运
行，服务的使用者有权获得该版本的源码。此前使用的是 CC BY-NC-SA 4.0——它不是软件
许可证，且禁止商业使用；v1.5.2 及更早的发布仍可按原条款获取。
