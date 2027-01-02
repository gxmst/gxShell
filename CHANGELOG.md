# Changelog

All notable gxShell changes are documented here. Release notes are generated
from the version section in this file.

## [Unreleased]

## [1.9.1] - 2027-01-02

### English

- Open local `.md` and `.markdown` files from Explorer in a lightweight, tabbed reader. The first section appears while the rest of a long page renders. Open the SSH workbench from the reader whenever you need it.
- Click a paragraph to write in place, or double-click in a workbench tab. Switch to source with `Ctrl+/`, preview changes side by side, search a folder or use regular expressions to replace text in the editor.
- Edit tables and task lists, insert blocks with `/`, paste images and preview math and Mermaid diagrams. Choose a paper theme, adjust the column width and export offline HTML or print to PDF.
- Recover drafts and compare external changes before saving. Local Markdown supports manual, idle and focus-loss saves, keeps up to 30 earlier versions within 64 MiB per file and preserves BOM-marked UTF-16LE and UTF-16BE. SSH saves check the remote version after reconnecting.
- Copy an AI connection prompt or a Codex or Claude Code configuration from Settings. Choose scoped or full trust per server. Changes to the SSH destination or jump host revoke trust. Terminal backgrounds distinguish observation, other agent commands and failures, including in detached windows.
- Use `Ctrl+L` to edit the SFTP path, `Ctrl+F` to filter files and `F2` to rename the selected entry in the SFTP sidebar. Quick Connect accepts bracketed IPv6 addresses with a port.

### 中文

- 从资源管理器打开本地 `.md` 或 `.markdown` 文件时，直接进入轻量多标签阅读器。长文档分批渲染，首段就绪即可阅读。需要连接服务器时，可从阅读器打开 SSH 工作台。
- 在阅读器中单击段落即可原地写作，工作台文档标签支持双击编辑。按 `Ctrl+/` 切换源码，打开分栏预览查看排版。支持在当前目录搜索正文、在编辑器中用正则表达式查找替换。
- 支持编辑表格和任务清单，用 `/` 插入内容块，粘贴图片，预览公式和 Mermaid 图表。可以调整纸张主题和栏宽，导出离线 HTML 或打印为 PDF。
- 支持恢复草稿，保存前可对比外部修改。本地 Markdown 可选手动、空闲或失焦保存，每个文件最多保留 30 个历史版本，合计上限 64 MiB。保存时保留带 BOM 的 UTF-16LE 和 UTF-16BE 编码。SSH 重连后保存前会核对远端版本。
- 在设置中可复制 AI 接入提示词或 Codex、Claude Code 配置。每台服务器可选普通信任或完全信任，更改 SSH 目标或跳板机会撤销信任。终端用不同底色标出只读检查、其他 Agent 命令和执行失败，独立窗口同步显示。
- 在 SFTP 侧栏按 `Ctrl+L` 编辑路径、`Ctrl+F` 筛选文件、`F2` 重命名选中项。快速连接支持带端口的方括号 IPv6 地址。

## [1.9.0] - 2026-12-27

### English

- Upgrading from 1.8.4 also brings a searchable tab picker with a hidden-tab count, clearer Raw CLI results and fixes for Docker terminal disconnects.
- Filter tabs by server, switch the encoding of a single SSH terminal and watch a command in the background. When the shell reports an exit code, click it to return to the start of the output.
- Preview batch commands for each terminal and distinguish queued input from confirmed results. Review named steps from local Markdown runbooks, approve them individually and record the outcome in the audit history.
- Compare file contents in dual-pane SFTP, retry failed transfers and preview conflicts before merging a remote archive into a directory. Narrow panels now have separate sort buttons for name, size and modification time.
- Protect existing files when transfers resume or multiple windows write to the same destination. Stop an archive merge on disconnect, report partial results and clean up read-only staging directories.
- Keep the last lines of output when a Windows shell exits. Recheck the SSH target after a pending CLI connection to a previous address finishes. Use an account-private lock for crontab edits.
- Compare open drafts or saved versions of text documents. Keep edits across SSH reconnects and check the remote file version before saving.
- Coordinate local terminal input, resizing and shutdown on Windows. Avoid holding the window lock while hiding the main workbench.
- Check the live session before browsing files in a detached window. Prevent delayed display requests from reopening closed settings and quick-connect windows. Correct the welcome screen's single-click hint and preserve literal dollar signs and braces in translated prompts.
- In the separately built Android companion, preview and attach to remote tmux sessions, reload systemd services with a status check, and paste manually when the WebView cannot read the clipboard. The host editor now rejects nested jump hosts that would prevent connection and backup import.

### 中文

- 从 1.8.4 升级还可获得带隐藏数量的可搜索标签列表、更清晰的 Raw CLI 执行结果，以及 Docker 终端断线修复。
- 支持按服务器筛选标签、单独切换某个 SSH 终端的编码，以及在后台关注命令进度。Shell 上报退出码后，点击退出码可跳回输出起点。
- 批量命令可逐终端预览，区分输入已排队与已确认的执行结果。可从本地 Markdown 运维手册选择具名步骤，逐项审批，并在变更审计中记录复核结论。
- 双栏 SFTP 支持比对文件内容、重试失败项，远端解压合并前可预览并处理冲突。窄侧栏改用名称、大小和修改时间排序按钮。
- 修复断点续传和多窗口同时写入可能提前覆盖目标文件的问题。远端解压合并遇到断线会停止并报告已完成和未完成的数量，清理临时目录时可处理只读子目录。
- 修复 Windows 终端退出时可能丢失最后几行输出的问题。CLI 在旧地址的连接尝试结束后会重新核对 SSH 目标。编辑计划任务时改用当前账号的私有锁目录。
- 支持比较文档草稿或已保存版本。SSH 重连后保留编辑内容，保存前核对远端文件版本。
- 修复 Windows 本地终端同时输入、调整大小和关闭时的竞态，降低独立窗口打开时隐藏主窗口卡住的风险。
- 独立文件窗口先确认会话仍在线，再读取远端目录。修复设置、快速连接窗口关闭后可能再次弹出的问题。修正欢迎页的单击连接提示，保留弹窗中名称和错误信息里的美元符号与花括号。
- 单独构建的 Android 伴侣支持预览、接入远端 tmux 会话。重载 systemd 服务后会核对执行状态，WebView 无法读取剪贴板时可手动粘贴并确认发送。保存主机时会拦截导致连接和备份导入失败的多级跳板配置。

## [1.8.6] - 2026-12-23

### English

- Make crowded tab bars easier to read with evenly sized visible tabs and a `+N` count for hidden tabs. Keep every tab searchable in the full picker and preserve pinned-tab access and keyboard navigation as the window changes size.
- Show queued input separately from confirmed command results for batch sends and broadcast input.
- Update the Go toolchain to 1.26.12 and golang.org/x/net to v0.64.0. Fix Android SDK setup and the dual-architecture mobile build.

### 中文

- 等宽显示当前可见的标签，并用 `+N` 标明收起数量，提升标签较多时的可读性。完整列表仍可搜索全部标签；窗口缩放时保留固定标签入口和键盘导航。
- 批量发送和广播输入单独显示“已入队”，区分输入排队与远端命令的执行结果。
- 将 Go 工具链更新到 1.26.12、golang.org/x/net 更新到 v0.64.0，修复 Android SDK 安装和双架构构建。

## [1.8.5] - 2026-12-23

### English

- Keep Docker exec tabs disconnected after a container shell exits. Stop sending later lines and repetitions to a host after a failed batch send, and show how many inputs were queued, failed or skipped.
- Apply SSH timeouts from channel setup onward. Preserve Raw CLI device output and flag commands whose exit status could not be verified.
- Check crontab reads and staged writes before replacing jobs. Confirm archive overwrites, protect unsaved document edits and verify both file versions when restoring a remote snapshot.
- Preserve concurrent command-template changes, reject oversized configuration saves and restore the default SSH keepalive interval for older backups.
- Add a mobile workspace for switching between SSH sessions, working with files and running operations. Bind edits to the original connection and check for conflicts before saving or importing a backup.
- Recognize credential fields in Chinese, URLs and nested logs. Preserve command options, placeholders and ordinary words that share characters with short passwords.
- Animate tab changes, panels, menus and notifications. Respect reduced motion and keep keyboard focus on the selected tab during navigation.

### 中文

- 容器 Shell 退出后，Docker exec 标签保持断开。批量发送失败后跳过该主机的后续行和重复轮次，单独统计已入队、失败和跳过的数量。
- SSH 超时从建立通道开始计时。Raw CLI 保留设备回显，并在无法确认退出状态时标记结果为未验证。
- 替换计划任务前检查 crontab 读取结果和暂存内容。远端压缩遇到同名文件时先确认，恢复快照时保护未保存的编辑并核对原文件与快照的版本。
- 并发修改命令模板时保留各次更新，保存前拦截超大配置，导入旧备份时恢复缺失的 SSH 保活默认值。
- 新增移动工作台，可切换 SSH 会话、编辑文件和执行运维操作。文件编辑绑定原始连接，保存及备份导入前检查冲突。
- 识别中文凭据字段、URL 和嵌套日志中的敏感值，保留普通命令参数、模板占位符和包含短口令片段的正常词语。
- 为标签切换、面板、菜单和通知增加过渡，支持减少动态效果，并在键盘导航时保持标签焦点。

## [1.8.4] - 2026-11-27

### English

- Open terminals, server forms, SFTP, transfers, monitoring, remote documents and approvals in independent Wails 3.1 windows. Windows remember their size and position and recover when a display is disconnected.
- Test the SSH connection before saving a new server. Drop files into the current remote directory from either SFTP view and confirm before overwriting.
- Play session recordings in the workbench. Monitoring now labels 1-, 5- and 15-minute load averages and shows connection latency and loss.
- Adjust interface scale independently of terminal font size. Windows load their own components on demand, and terminal margins follow the session theme.
- Ship a portable gxshell skill for Claude Code and Codex, with a shared installer, current CLI guidance and CI checks that keep bundled references synchronized with project documentation.

### 中文

- 升级到 Wails 3.1。终端、服务器表单、SFTP、传输、监控、远程文档和审批支持独立窗口，可记住窗口位置和大小，显示器断开后能回到可见区域。
- 新建服务器时可先测试 SSH 连接。主界面和独立 SFTP 窗口都支持拖放上传，覆盖同名文件前会询问。
- 会话录制在工作台主区域播放。监控明确标注 1、5、15 分钟平均负载，并显示连接延迟及丢包情况。
- 界面缩放和终端字号可单独设置，各窗口按需加载组件，终端四周留白跟随会话主题。
- 提供 Claude Code 和 Codex 可安装的 gxshell Skill，附统一安装脚本和当前 CLI 指引；通过 CI 校验保证随 Skill 提供的参考文档与项目规范同步。

## [1.8.3] - 2026-11-14

### English

- Refresh the sidebar and tool panels with clearer spacing, theme contrast and an All/Favorites/Recent server picker with search. Preserve group folding while filtering, improve document layout, and support keyboard navigation in server and log tabs.
- Reduce terminal reflow and repeated PTY updates during window and split resizing. Serialize slow resize calls and keep floating-terminal resizing working after parent renders, during initialization and after docking.
- Harden Kubernetes Secret protection for escaped keys, aliases, merged mappings and unsupported containers; withhold malformed Secret YAML before capturing credentials. Protect complete credential-file results and apply temporary masks consistently across result fields.
- Prefer the latest encrypted fallback credentials over stale native copies. Restore the previous native credential when fallback cleanup fails, preserving both stores across failed saves and restarts.
- Cancel pending CLI transfer, tunnel and named-secret approvals with their caller, and recheck cancellation before execution. Improve AI risk explanations and individual critical-action approval; retain Gemini streamed text on truncation and reject invalid Anthropic tool indexes.
- Validate restored AI protocol and endpoint settings, require safe HTTPS update links, and protect credentials in retry errors.

### 中文

- 调整侧栏及工具面板的间距和主题对比度；服务器列表支持「全部／收藏／最近」切换与搜索。筛选时保留分组折叠状态，优化文档布局，并补齐服务器和日志标签的键盘导航。
- 减少窗体及分屏缩放时的终端重排和重复 PTY 更新，串行处理较慢的缩放请求；修复浮窗终端在父组件重渲染、初始化和停靠后的缩放响应。
- 加固 Kubernetes Secret 的转义键、别名、合并映射和异常容器保护；破损的 Secret YAML 在捕获凭据前即停止输出。完整保护凭据文件结果，并在各结果字段统一应用临时遮蔽。
- 凭据读取优先使用最新的加密回退值，避免旧原生副本覆盖新值；回退清理失败时恢复此前的原生凭据，保留保存失败和重启前后的存储状态。
- CLI 文件传输、隧道和命名凭据的待审批请求随调用方取消，执行前再次检查取消状态。改善 AI 风险说明及高风险操作的逐项审批；Gemini 流截断时保留已收到文本，Anthropic 拒绝异常工具索引。
- 验证备份恢复中的 AI 协议和服务地址，更新链接必须是安全的 HTTPS 地址，并保护重试错误中的凭据。

## [1.8.2] - 2026-11-11

### English

- Build with Go 1.26.11 to fix the reachable net/http MaxBytesReader header race (GO-2026-6859); CI uses the same minimum toolchain from go.mod.
- Add a credential vault in Settings for manually adding, replacing, deleting and copying named references without revealing saved values. Explicit **Full trust for 1 hour** lets CLI/MCP commands skip execution approvals while retaining output protection and recognized host-destruction guards; expiration, revocation, duplication and imports do not carry the grant forward.
- Pipeline SFTP uploads with bounded concurrent writes and prefix reads, retain pause/cancel and approval hashing, and verify interrupted partial contents before resuming.
- Fix failed CLI credential deletion reporting success, delayed large-document search missing its scroll target, Kubernetes SecretList/nested Secret output escaping credential capture, and CSS checks failing when the checkout path contains spaces. Preserve large JSON metadata integers during Secret protection.
- Capture recognized credentials from CLI/MCP results and built-in AI context into the local credential vault, return reusable references, and protect every provider request before history compaction. Failed captures mask values; background output is buffered until completion to protect split credentials.
- Require individual approval for named-credential use outside full trust, retrieve values after approval, and close scoped-trust gaps for critical paths, firewall/account/process changes, Docker volume removal and credential reads. Fix `bash --norc -c` analysis and expand recognized host-destruction guards while keeping full trust free of execution prompts.
- Release the inspection server slot with its terminal state so a completed report can immediately start the next inspection.
- Wrap service names, descriptions and summary text, show resource usage on its own line, and move controls below service details in narrow sidebars to prevent clipped content.

### 中文

- 改用 Go 1.26.11，修复可达的 net/http MaxBytesReader 请求头竞态漏洞（GO-2026-6859）；CI 从 go.mod 读取相同的最低工具链版本。
- 设置新增凭据库，可手动添加、替换、删除命名凭据及复制引用，不回显已保存原值。显式开启「完全信任 1 小时」后，CLI/MCP 命令免执行审批，保留输出保护和已识别的主机自毁拦截；到期、撤销、复制和导入均不会延续授权。
- SFTP 上传使用有界并发写入和前缀读取，保留暂停／取消及审批哈希校验，并在续传前核对中断临时文件的实际内容。
- 修复 CLI 凭据删除失败仍返回成功、大文档延迟查找不滚动定位、Kubernetes SecretList／嵌套 Secret 输出遗漏凭据捕获，以及仓库路径含空格时 CSS 检查失败；Secret 保护保留 JSON 大整数元数据精度。
- 将 CLI/MCP 结果及内置 AI 上下文中已识别的凭据捕获到本地凭据库，返回可调用引用，并在历史压缩前保护每次模型请求。捕获失败时遮蔽原值；后台输出在结束后统一返回，防止分段凭据漏过。
- 完全信任之外，命名凭据使用必须单独审批，原值在审批后读取；补齐关键路径、防火墙／账户／进程变更、Docker 卷删除及凭据读取的普通信任分级。修复 `bash --norc -c` 分析，并扩展已识别的主机自毁拦截，保留完全信任免执行审批。
- 巡检进入结束状态时同步释放服务器占用，避免报告已完成后立即开始下一次巡检仍被拒绝。
- 服务名称、描述及顶部摘要支持换行，资源用量单独显示；窄侧栏下将操作按钮移至卡片底部，避免内容被截断。

## [1.8.1] - 2026-11-04

### English

- Stabilized tab widths, separated pinned tabs from the scrolling strip, and added overflow arrows and a visible tab count. The searchable list groups terminals by server and documents separately, with stable terminal numbers. Context menus can close other/right-hand tabs while preserving pinned tabs and serializing unsaved-change confirmations; narrow windows provide a compact pinned picker. Tabs pinned while a batch waits for confirmation remain open.
- Added an MCP server using the official Go SDK, with stdio and token-authenticated Streamable HTTP transports. Shared tools expose authorized server aliases, command/script execution and background jobs through the existing CLI policy and request protection. Added Claude Code/Codex configuration generators and bilingual setup guides.
- Added application proxy settings with system, direct and manual HTTP/HTTPS/SOCKS5 modes for AI and update requests, plus optional SSH first-hop proxying. Settings apply to new requests without restarting; loopback traffic remains direct and backup restoration preserves local routing.
- Fixed tunnel removal leaving accepted connections alive, SOCKS5 negotiation selecting an unoffered authentication method, and startup update checks ignoring an opt-out during the startup delay.
- Updated the Go toolchain/network libraries and frontend dependencies to address current security advisories. Added targeted KaTeX and minimatch overrides while retaining the Mermaid and ESLint major versions; dependency audits are clear.

### 中文

- 标签栏统一宽度，固定标签独立于普通滚动区，增加溢出箭头及标签数量；搜索列表按服务器和文档分组，同服务器终端使用稳定编号。右键支持关闭其他／右侧标签，保留固定标签并串行处理未保存确认；窄窗口提供固定标签收纳列表。批量关闭等待确认期间新固定的标签也会保留。
- 使用官方 Go SDK 增加 MCP 服务，同时支持 stdio 和令牌认证的 Streamable HTTP。共用工具支持已授权服务器别名、命令／脚本执行和后台任务，沿用 CLI 审批及请求去重；新增 Claude Code／Codex 配置生成命令与中英文接入指南。
- 增加应用代理设置，支持跟随系统、直连、手动 HTTP/HTTPS/SOCKS5，覆盖 AI 和更新请求，并可单独开启 SSH 第一跳代理。新请求无需重启即可生效；回环流量直连，备份恢复保留本机代理策略。
- 修复移除隧道后已有连接仍继续、SOCKS5 选择客户端未提供的认证方式，以及启动等待期间关闭更新检查仍会联网的问题。
- 更新 Go 工具链／网络库及前端依赖以修复当前安全公告；保留 Mermaid、ESLint 主版本，定向更新 KaTeX 和 minimatch，依赖审计已清零。

## [1.8.0] - 2026-09-28

### English

- Refined all themes with layered shadows, clearer active surfaces and improved light-terminal contrast. Server hover actions retain dedicated space; long names, tabs and monitoring summaries are easier to read.
- Added compact two-line remote file rows and a bounded, per-session directory cache with background refresh and invalidation after changes.
- Remote writes protect temporary contents before writing and preserve destination ownership and permissions, including root IDs and mode 0000. Failed metadata restoration preserves the original; definitive upload metadata failures remove the temporary file without disconnecting healthy sessions. SFTP servers must support FSTAT and, unless files are already private, FSETSTAT.
- CLI execution now reports request IDs, offers bounded in-process retry deduplication and distinguishes confirmed remote exit from an unconfirmed cancellation. Explicit retry IDs are limited to exec commands; no automatic retries are added.
- Fixed cancellation during connection/channel setup, cancelled approval batches, stale panel callbacks and saved drafts surviving unmount. Newer edits remain intact when an older save finishes.
- Included additional fixes for terminal WebGL lifetime, floating-panel and IME interactions, server-scoped notifications, command risk classification, SSH port detection and localized errors.

### 中文

- 重新调整各主题的分层阴影、活动区域及浅色终端对比度；服务器悬浮按钮保留独立空间，改善长名称、标签和监控摘要的可读性。
- 远程文件浏览器增加窄面板双行布局，以及按会话隔离、有容量上限的目录缓存；后台刷新并在文件操作后失效。
- 远程写入先保护临时文件，再恢复目标属主和权限，包括 root 属主及 0000 权限。恢复失败保留原文件，确定性元数据失败清理上传临时文件，并避免误断开健康连接。服务器需支持 FSTAT；文件尚非私有权限时还需支持 FSETSTAT。
- CLI 执行返回请求编号，支持进程内限时重试去重，并区分已确认退出与未确认终止。显式重试编号仅适用于 exec 系列，不增加自动重试。
- 修复连接／通道建立期间取消、整批审批取消、面板过期回调及卸载后已保存草稿未清理；旧保存完成不会覆盖后续编辑。
- 合入终端 WebGL 生命周期、浮动面板与输入法交互、按服务器隔离通知、命令风险分类、SSH 端口探测及错误本地化等修复。

## [1.7.0] - 2026-09-12

### English

- Workspace restoration no longer pulls focus away from a document opened before or during reconnection. User-initiated connections keep focus-following, and the restored-server selection only runs when no document is active.
- Added independent terminal instances for the same saved server, including named workspace and split-layout restoration.
- Added encrypted configuration backups with import previews, conflict handling, optional credentials/private keys, and rollback on failed imports.
- Credential-inclusive backups preserve legacy passwords, key passphrases and API keys while secure-storage migration is incomplete. Export skips deleted-server workspace entries, repairs focus/layout references, and reports any omissions without changing local workspaces.
- Added SSH character encodings, selectable TERM values, and per-server Backspace/Delete mappings.
- Fixed Mermaid Chinese labels and added diagram zoom, source copying, expanded reading, theme-aware rendering, and improved Markdown search and narrow-pane layouts.
- Fixed navigation buttons disappearing when opening or switching documents with the sidebar collapsed; expanding the sidebar still reveals the current file.
- Added dedicated document navigation with folder filtering, refresh and current-file reveal; existing/restored document tabs select it automatically and terminals restore their previous tool.
- Unified sidebar geometry across modes, retained preferred widths across window resizing, and replaced per-frame width animation with a single layout change and short fade.
- Improved long tab titles with more room, active-tab visibility after resizing, and a searchable full-name menu with host/path details.
- Added JSONC/NDJSON, deployment filenames and common source-text formats; JSONC formatting preserves comments, trailing commas and numeric precision.
- Protected tab/document search during IME composition, added keyboard navigation and viewport bounds to the tab picker, and completed document-toolbar translations.
- Paged large document directories, moved large JSON validation/formatting to cancellable workers, and preserved edits made during processing. Hardened document authorization against link/directory replacement and prevented binary files from entering text editing or being overwritten by stale drafts.
- Virtualized large read-only text previews, retained full-document search/copy, and fixed saving across SSH reconnects during background validation. Restored server selection now waits for committed tabs; sidebar fade no longer plays on initial mount.
- Backup previews now disclose AI configuration changes and reject oversized merged files before import. New exports use 600,000 PBKDF2 rounds while existing 210,000-round backups remain readable.
- Automatic reconnect keeps its attempt limit across network and window visibility changes. Unchanged terminal preferences no longer rebuild every terminal's highlights.
- Added opt-in global session-log retention by age and total size, protecting active connections and preserving the local cleanup policy during backup imports.
- Hardened repeated workspace-open requests and centralized backup, diagram, terminal compatibility and log-setting translations.
- Updated vulnerable frontend build/test dependencies and added npm audit to verification and release checks. Refreshed both READMEs for the current workspace, backup, document and log features.
- Unified desktop, CLI, frontend and build metadata at version 1.7.0.

### 中文

- 工作区恢复不再把焦点从恢复前或恢复过程中打开的文档上抢走；用户手动连接仍跟随焦点，只有当前没有活动文档时才执行"选中上次服务器"。
- 同一服务器支持多个独立终端，并可随命名工作区和分屏布局恢复。
- 新增加密配置备份，支持导入预览、冲突处理、可选凭据／私钥，以及导入失败回滚。
- 包含凭据的备份会保留尚未迁移完成的旧版密码、私钥口令和 API 密钥。导出时跳过工作区中已删除的服务器、修正焦点与分屏引用，并列出跳过项；本地工作区保持不变。
- 新增 SSH 字符编码、TERM 类型及服务器级退格／删除键配置。
- 修复 Mermaid 中文标签，增加图表缩放、源码复制、展开阅读和主题适配，并优化 Markdown 搜索及窄窗口布局。
- 修复侧栏收起时打开或切换文档导致主导航按钮消失的问题，展开侧栏后仍会定位当前文件。
- 新增独立文档导航，支持同目录文件筛选、刷新和定位；切换或恢复文档标签时自动进入，返回终端时恢复原来的工具面板。
- 统一两种模式的侧栏尺寸，窗口缩放保留自定义宽度；收缩改为一次布局变化与短淡入，避免每帧重排终端。
- 长标签保留更多显示空间，窗口缩放后当前标签保持可见；全部标签菜单可搜索并显示完整名称、主机或路径。
- 补充 JSONC／NDJSON、常见部署文件名和源码文本格式；JSONC 格式化保留注释、尾逗号及数字精度。
- 保护中文输入法组词期间的标签与文档查找操作，补齐标签选择器键盘导航、视口高度限制和文档工具栏翻译。
- 大目录按页展示，大 JSON 校验与格式化移至可取消的后台线程，并保留处理期间的新编辑；加固文档授权以防链接或目录替换，阻止二进制文件进入文本编辑及被旧草稿覆盖。
- 大文本只读预览按需渲染，保留全文查找和复制；后台校验期间 SSH 重连后仍可正确保存。工作区在标签就绪后恢复选中服务器，侧栏淡入不再于首次挂载时播放。
- 备份预览明确展示 AI 配置变化，并在导入前拒绝合并后超限的文件。新备份使用 60 万次 PBKDF2 派生，继续兼容已有的 21 万次备份。
- 自动重连次数不再因网络或窗口可见性变化而重置；终端配置未变时，不再反复重建所有终端的高亮。
- 新增可选的全局会话日志保留期与总量限制，保护活动连接，备份导入保留本机的清理选择。
- 加固重复打开工作区的处理，并统一备份、图表、终端兼容与日志设置的中英文文案。
- 更新存在安全告警的前端构建／测试依赖，并在验证及发布流程中加入 npm audit；同步中英文 README 的工作区、备份、文档与日志功能说明。
- 桌面端、CLI、前端和构建元数据版本统一为 1.7.0。

## [1.6.3] - 2026-09-05

### English

- Updated golang.org/x/crypto (together with x/sys, x/net, and x/text) to clear every reachable govulncheck finding, including the malicious-peer connection deadlock fixed in v0.56.0.
- Built with Go 1.26.8, which also clears every reachable standard-library finding of the 1.26.0 toolchain; the `go` directive in go.mod now pins it as the minimum.
- The release pipeline now runs the same reachable-vulnerability scan as verify, so a failing security check can no longer publish a tag.

### 中文

- 升级 golang.org/x/crypto（连同 x/sys、x/net、x/text），清零所有可达漏洞，包括 v0.56.0 才修复的恶意对端连接死锁。
- 改用 Go 1.26.8 构建，同时清除 1.26.0 工具链的全部可达标准库告警；go.mod 的 `go` 指令现在将其固定为最低版本。
- 发布流水线现在运行与 verify 相同的可达漏洞扫描，安全检查不过不再发布。

## [1.6.2] - 2026-09-05

### English

- Restricted local workspace document restoration to backend-persisted authorization history. Documents from older versions need to be opened or confirmed once to establish that history.
- Directory-listing siblings now receive session-scoped authorization only: listing a folder no longer persists read access after a restart, and persisting one opened document no longer carries other session authorizations with it.
- Bound SFTP partial files to their source and verified the complete existing prefix before resuming, preventing mixed-source results even when size and modification time match. Rejected nonregular partials and concurrent writes to an active partial; legacy partials restart from zero.
- Removed the remote editor's in-place write fallback on temporary-file permission errors, preserving the original document when saving cannot complete.
- Rebound remote documents on manual, automatic, CLI, and quick-session replacement while preserving drafts and discarding stale reads. Excluded document tabs from SSH connection selection and transfer retries.
- Corrected terminal link coordinates in scrollback and wrapped lines, including wide and combining characters, with regression coverage for the affected workflows.
- Derived server operating-system labels from monitor probes only, replacing the spoofable terminal-output heuristic; probe results now update the label instead of freezing on the first detection.
- Updated the security, CLI, and agent documentation to match the actual automation-trust behavior: a trust window auto-approves T1 and bounded local T2 operations, while undecidable, external, credential, self-locking, and all T3 commands still require a native click.
- Hardened service and Docker argument validation to reject values starting with a dash, preventing flag injection into interpolated remote `systemctl`/`docker` commands.
- Blocked AI tool commands are now recorded in the audit log with hashed and redacted fields instead of the raw command text.
- Added CI hardening (race detector, govulncheck, Dependabot) and community files (SECURITY.md, CONTRIBUTING.md, issue templates).
- Bumped the application, frontend, CLI, and release metadata version to 1.6.2.

### 中文

- 本地工作区文档恢复改为核对后端持久化授权记录；旧版本的文档需要重新打开或确认一次，以建立记录。
- 同目录文档的授权改为仅本次会话有效：列目录不再把访问权写进持久记录，单独持久化某个已打开文档也不会带上其他会话内授权。
- SFTP 续传临时文件绑定来源，追加前校验整个已有前缀，防止大小和修改时间相同的不同内容被拼接；拒绝非普通临时文件和对正在使用的临时文件并发写入，旧版残留从零重传。
- 移除远程编辑器在临时文件权限不足时的原地写入回退，保存失败时保留原文。
- 手动、自动、CLI 及快速连接替换会话时同步重新绑定远程文档，保留草稿并丢弃过期读取；SSH 连接选择及传输重试排除文档标签。
- 修复终端链接在滚动历史和折行中的坐标，覆盖宽字符、组合字符，并为上述流程补充回归测试。
- 服务器系统标识改为只来自监控探针，不再从终端输出猜测，且随探针结果更新而不是首次判定后固定。
- 更新安全模型、CLI 与 Agent 文档，使其与实际的限时信任行为一致：信任窗口自动放行 T1 与影响局部的有界 T2 操作；无法判定、跨系统、凭据、可能断联及所有 T3 命令仍需原生点击确认。
- 加固 services 与 Docker 参数校验，拒绝以连字符开头的取值，防止拼接远程 `systemctl`/`docker` 命令时注入旗标。
- AI 被拦截命令的审计日志改为哈希与脱敏字段，不再写入原始命令文本。
- 增强 CI（竞态检测、govulncheck、Dependabot），补充社区文件（SECURITY.md、CONTRIBUTING.md 与 issue 模板）。
- 将应用、前端、CLI 与发布元数据版本统一为 1.6.2。

## [1.6.1] - 2026-09-03

### English

- Fixed frontend dependency lockfile consistency, mutually exclusive TabBar menus, and Rocky/AlmaLinux OS detection.
- Refined server-row actions and operating-system icons for clearer visual separation and easier scanning.
- Reworked terminal theming: added the Sakura Mist and Matcha Green themes, completed bright-color palettes, and softened the Dark and gx Dark terminal background to #0b0e13.
- Unified the application, frontend, CLI, and release metadata version at 1.6.1.

### 中文

- 修复前端依赖锁文件一致性、TabBar 下拉菜单互斥逻辑，以及 Rocky/AlmaLinux 系统识别顺序。
- 调整服务器行操作按钮和操作系统图标，增强视觉区分并提升扫描效率。
- 重做终端主题：新增樱雾与抹茶青主题，补全明亮色板，Dark 与 gx Dark 终端背景调整为更柔和的 #0b0e13。
- 将应用、前端、CLI 与发布元数据版本统一为 1.6.1。

## [1.6.0] - 2026-08-22

### English

- Redesigned the Windows desktop shell with a frameless top bar, activity rail, clearer content hierarchy, compact modals, a resizable persisted sidebar, and keyboard-accessible sizing controls.
- Added an Activity Center with deduplicated failure history and attention-only badges, plus a fuzzy command palette with MRU ordering, richer searchable metadata, and more consistent connection-state feedback.
- Improved terminal workflows with multiline-paste protection, safer batch-command previews, OSC 7-aware SFTP navigation, and generation-aware reconnect ownership that avoids duplicate tabs and preserves terminal buffers.
- Refined SFTP transfers with clearer conflict handling, accurate paused byte counts, smoother progress reporting, and better transfer and monitor layouts.
- Expanded time-limited CLI trust to cover bounded local T2 operations while retaining native approval for undecidable, external, credential, self-locking, and all T3 commands. Classification now catches compound working-directory deletes, broad `find`, firewall flushes, cluster-wide deletes, and cloud-side mutations.
- Unified native close handling for the title bar, Alt+F4, and taskbar exits; unsaved documents, settings, server profiles, and command templates are protected. Proxy Jump profiles are also validated against unsupported multi-hop chains.

### 中文

- 重新设计 Windows 桌面框架，加入无边框顶栏、活动侧轨、更清晰的内容层级、紧凑弹窗、可持久化调整的侧栏，以及支持键盘操作的尺寸调节控件。
- 新增活动中心，对重复失败进行归并记录并仅在需要处理时显示角标；命令面板支持模糊搜索、最近使用排序、更完整的检索字段和更一致的连接状态反馈。
- 改进终端工作流：增加多行粘贴保护、更安全的批量命令预览、基于 OSC 7 的 SFTP 目录跳转，以及带运行代次隔离的重连归属管理，避免重复标签并保留终端缓冲区。
- 优化 SFTP 传输的冲突处理、暂停时字节统计、进度上报，以及传输中心和监控面板的布局与反馈。
- 限时 CLI 信任扩展为可自动放行服务器内影响局部的 T2 操作；无法判断、跨系统、凭据、可能断联及所有 T3 命令仍需原生确认。分类器现在能识别复合工作目录删除、宽范围 `find`、防火墙清空、集群级删除和云端变更。
- 顶栏关闭、Alt+F4 与任务栏退出统一经过原生关闭门禁，未保存的文档、设置、服务器配置和命令模板都会得到保护；跳板机配置也会阻止不受支持的多跳链路。

## [1.5.6] - 2026-08-19

### English

- Replaced the external CLI's blacklist-style execution gate with T0-T3 risk classification. Automation trust now auto-approves only scoped, recoverable T1 work; opaque T2 operations and critical T3 operations always require native confirmation, with every T3 request reviewed separately.
- Added localized, classifier-derived explanations to command confirmations and hardened script workflows against upload-and-execute bypasses. Upload approvals now include a hash and preview, execution of remembered uploaded scripts repeats that provenance, and arbitrary interpreters or generated programs are treated as opaque code rather than trusted transport.
- Expanded the document workspace with local and remote PDF viewing through authorized, range-capable streams, and automatically reveals and scrolls the sidebar to the active local document.
- Added syntax-aware JSON and JSONL editing, validation, and formatting while preserving large integers, exponent spellings, and negative zero. Large documents defer full validation until save to keep typing responsive.
- Reduced document-opening work by lazily loading the source editor and Markdown renderer, cancelling stale directory and render requests, and correctly rendering visible non-active split panes without enabling their global shortcuts.
- Added regression coverage for CLI risk tiers and approval behavior, PDF authorization and range handling, JSON numeric fidelity and performance, document navigation, and asynchronous rendering races.

### 中文

- 外部 CLI 的执行门禁由黑名单式判断升级为 T0-T3 风险分级。自动化信任现在只会自动批准范围明确、可恢复的 T1 操作；不透明的 T2 和关键 T3 操作始终需要原生确认，每条 T3 请求必须单独审核。
- 命令确认增加由分类器生成的本地化操作说明，并强化脚本流程以防止通过“上传后执行”绕过审核。上传确认会展示哈希和内容预览；随后执行已记录的上传脚本时会再次展示这些来源信息；任意解释器或生成程序按不透明代码处理，而不是当作可信传输方式。
- 文档工作区加入本地与远程 PDF 查看，通过授权且支持 Range 的流式接口读取；打开本地文档时会自动展开侧栏并滚动定位当前文件。
- 新增带语法支持的 JSON/JSONL 编辑、校验与格式化，并保留大整数、指数写法和负零等原始数值文本。大型文档延后到保存时做完整校验，避免输入卡顿。
- 文档打开路径改为按需加载源码编辑器和 Markdown 渲染器，取消过期的目录与渲染请求，并确保分屏中可见但非活动的文档正常渲染且不会注册全局快捷键。
- 为 CLI 风险分级与审批、PDF 授权与分段读取、JSON 数字保真与性能、文档导航及异步渲染竞态补充了回归测试。

## [1.5.4] - 2026-08-13

### English

- Disabled the local CLI server and automatic startup update checks by default. Existing installations without a deliberate profile-level CLI opt-in migrate to the safer CLI default once; explicit CLI users and later opt-ins are preserved.
- Reorganized release packages so the desktop executable remains unambiguous at the archive root, while the optional CLI is grouped under `CLI/` with English and Chinese usage guides plus the agent safety contract.
- Clarified in Settings and the security documentation that CLI access opens an additional token-protected localhost control surface and that update checks are the app's only optional automatic network request.

### 中文

- 本机 CLI 服务和启动时自动检查更新改为默认关闭。没有明确 profile 级 CLI 授权的旧安装会一次性迁移到更安全的默认值；已明确使用 CLI 的用户以及之后的手动开启会被保留。
- 调整发布包结构：桌面主程序继续清晰地放在压缩包根目录，可选 CLI 则统一收进 `CLI/` 子目录，并附中英文使用说明和 Agent 安全规范。
- 在设置和安全文档中明确说明：CLI 会增加一个受令牌保护的本机控制接口，而更新检查是应用唯一可选的自动网络请求。

## [1.5.3] - 2026-08-13

### English

- Made document zoom dragging responsive on large previews and in the source editor by using compositor-only live previews and committing layout once on release.
- Reduced repeated work in document tabs: cached heading measurements with frame-scheduled scroll tracking, debounced full-document word counts, reused loaded Markdown images and Mermaid diagrams, and isolated hidden viewers from rendering.
- Improved all drag-heavy surfaces, including the document outline, terminal split divider, floating terminals, and floating cards. Pointer capture and frame-scheduled DOM updates now avoid a React render for every pointer sample.
- Streamed authorized local PDFs through the Wails asset server with range-request support instead of transferring Base64 copies through the frontend, substantially reducing peak memory use.
- Bounded log previews to the latest 1 MiB while preserving long single-line tails, and allowed transient Markdown image failures to retry when a tab becomes active again.
- Added focused performance and regression coverage for zooming, image retries and reuse, editor statistics, terminal splitting, PDF authorization and ranges, and bounded log reads.
- Relicensed gxShell under AGPL-3.0 starting with this release. Commercial use is permitted, while modified versions remain available under the same terms; releases through v1.5.2 keep their original license.

### 中文

- 大文档预览和源码编辑器的缩放拖动改为合成层实时预览，松手时才提交一次真实布局，拖动响应更跟手。
- 减少文档标签页的重复工作：缓存标题位置并按帧跟踪滚动、延迟全文字数统计、复用已加载的 Markdown 图片和 Mermaid 图表，并隔离隐藏预览的渲染。
- 优化文档目录、终端分屏、浮动终端和浮动卡片等拖动密集界面；通过指针捕获和按帧直接更新 DOM，避免每个指针采样都触发 React 渲染。
- 本地 PDF 改由 Wails 资源服务在授权后流式传输并支持 Range 请求，不再通过前端传递 Base64 副本，显著降低峰值内存占用。
- 日志预览限制为最新 1 MiB，同时保留超长单行日志的尾部；Markdown 图片的临时加载失败会在标签页再次激活时重试。
- 为缩放、图片重试与复用、编辑器统计、终端分屏、PDF 授权与分段读取、日志读取上限补充了针对性性能与回归测试。
- 从本版本起，gxShell 改用 AGPL-3.0 许可证。商业使用被允许，修改后的版本需继续按相同条款开放；v1.5.2 及更早发布仍沿用原许可证。

## [1.5.2] - 2026-08-10

### English

- Updated `dompurify` to 3.4.13, `mermaid` to 11.16.1, and two build-time dependencies, clearing five advisories. DOMPurify sanitizes Markdown fetched from remote hosts, so it is on the path that handles untrusted input; the Markdown and Mermaid rendering paths now have direct test coverage.
- Reorganized the repository: the desktop implementation moved from the repository root into `internal/app`, and the guides moved under `docs/`. The root now holds twelve files instead of sixty-six.
- Rewrote the README around a download-first landing page with a Chinese translation, and split the feature, security, development, and release reference into `docs/`.
- Releases are now built and published by a tagged GitHub Actions workflow with a fixed two-asset layout, replacing hand-assembled uploads whose contents differed in every version. `SHA256SUMS.txt` is now LF-terminated so `sha256sum -c` accepts it.
- No change to application behavior. This release exists to publish the reorganized repository and the dependency updates through the new workflow.

### 中文

- 升级 `dompurify` 到 3.4.13、`mermaid` 到 11.16.1 以及两个构建期依赖，清掉 5 条安全公告。DOMPurify 负责净化从远程主机取回的 Markdown，处于处理不可信输入的路径上；Markdown 与 Mermaid 渲染路径现在有了直接的测试覆盖。
- 重新整理仓库结构：桌面实现从仓库根目录移入 `internal/app`，各类说明文档收进 `docs/`。根目录从 66 个文件降到 12 个。
- 重写 README，改为以下载为先的首页并提供中文版；功能、安全、开发和发布说明拆分到 `docs/`。
- 发布改由推 tag 触发的 GitHub Actions 工作流构建和上传，资产固定为两个文件，取代此前每个版本内容都不一样的手工上传。`SHA256SUMS.txt` 改为 LF 换行，`sha256sum -c` 现在可以直接校验。
- 应用行为没有变化。这一版的目的是通过新流程发布整理后的仓库和依赖升级。

## [1.5.1] - 2026-08-09

### English

- Added an adaptive tab bar that keeps crowded workspaces usable with shrinking tabs, horizontal scrolling, an all-tabs menu, keyboard navigation, and automatic focus scrolling.
- Improved terminal highlighting with xterm decorations, keeping visual annotations out of SSH input and output streams.
- Added safer delete, disconnect, and unsaved-change confirmations, while preventing duplicate submissions and retry-created sessions.
- Expanded global search across connections, open tabs, commands, and workspace actions, with clearer terminal search counts and navigation.
- Made workspace restoration explicitly opt-in and added top-level error handling plus accessibility and keyboard interaction improvements.

### 中文

- 新增自适应标签栏：标签过多时自动收缩并支持横向滚动、全部标签菜单、键盘导航和自动滚动定位。
- 终端高亮改用 xterm decoration，仅影响显示，不再向 SSH 输入输出流注入 ANSI 内容。
- 补充删除、断开连接和未保存更改确认，并避免异步重复提交和重试时重复创建会话。
- 全局搜索覆盖连接、已打开标签、命令和工作区操作；终端搜索增加清晰的匹配计数与导航。
- 工作区恢复改为显式开关，并增加顶层错误兜底、辅助功能和键盘交互改进。

[1.9.1]: https://github.com/gxmst/gxShell/releases/tag/v1.9.1
[1.9.0]: https://github.com/gxmst/gxShell/releases/tag/v1.9.0
[1.8.4]: https://github.com/gxmst/gxShell/releases/tag/v1.8.4
[1.8.3]: https://github.com/gxmst/gxShell/releases/tag/v1.8.3
[1.6.0]: https://github.com/gxmst/gxShell/releases/tag/v1.6.0
[1.5.6]: https://github.com/gxmst/gxShell/releases/tag/v1.5.6
[1.5.4]: https://github.com/gxmst/gxShell/releases/tag/v1.5.4
[1.5.3]: https://github.com/gxmst/gxShell/releases/tag/v1.5.3
[1.5.2]: https://github.com/gxmst/gxShell/releases/tag/v1.5.2
[1.5.1]: https://github.com/gxmst/gxShell/releases/tag/v1.5.1
