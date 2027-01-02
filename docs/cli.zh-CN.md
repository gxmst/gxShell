# gxShell CLI 使用说明

同一个授权开关也支持 MCP stdio 和 Streamable HTTP。Claude Code、Codex 的
接入方法见 [MCP 中文指南](mcp.zh-CN.md)。

`gxshell-cli.exe` 是可选的本机自动化工具。它让脚本或 AI Agent 通过正在运行的
gxShell 桌面应用，对用户明确授权的服务器执行命令；它不会直接读取已保存的 SSH
密码、私钥口令或真实主机信息。

仅仅在发布包里看到或保留这个文件，不会自动开启 CLI。gxShell 默认不启动 CLI
服务，也不会向 CLI 暴露任何服务器。如果不需要自动化功能，可以忽略或删除
`gxshell-cli.exe`。

## 启用方法

1. 启动 gxShell，打开“设置”。
2. 开启“启用 AI 接入”，保存设置并重启 gxShell。
3. 编辑需要授权的服务器配置，开启“允许外部 AI 访问”。
4. 设置一个不重复的 AI 访问别名，例如 `prod-web`。
5. 在 PowerShell 中进入解压目录，先执行诊断和列表命令：

```powershell
.\gxshell-cli.exe doctor
.\gxshell-cli.exe ping
.\gxshell-cli.exe list
```

关闭设置中的“启用 AI 接入”并重启 gxShell 后，本机监听器不会启动，CLI 将完全
不可用；关闭单个服务器的“允许外部 AI 访问”则只撤销该服务器的授权。

## 常用命令

```powershell
# 查看 CLI 可访问的服务器别名
.\gxshell-cli.exe list

# 查看已连接的 CLI 会话
.\gxshell-cli.exe status

# 执行命令；建议自动化调用始终使用结构化 JSON
.\gxshell-cli.exe exec prod-web "uptime" --json

# 长任务可显式增加超时时间
.\gxshell-cli.exe exec prod-web "journalctl -u nginx -n 200" --timeout 10m --json

# 多行脚本必须使用 exec-file 或 exec-stdin，并明确指定 shell
.\gxshell-cli.exe exec-file prod-web .\check.sh --shell bash --json
Get-Content .\check.sh -Raw | .\gxshell-cli.exe exec-stdin prod-web --shell bash --json

# 单文件上传和下载；覆盖已有文件必须额外提供 --overwrite
.\gxshell-cli.exe transfer push .\app.tar.gz prod-web:/srv/app/app.tar.gz --mkdir --json
.\gxshell-cli.exe transfer pull prod-web:/srv/app/app.log .\downloads\app.log --json
```

运行 `.\gxshell-cli.exe help` 或具体命令的 `--help` 可查看完整参数。英文完整参考见
同目录的 `CLI-README.md`；AI Agent 在使用前还必须阅读 `agent-guide.md`。

## 手动管理凭据

在“设置 → 凭据库”中手动添加密码或 API 密钥，内容使用密码掩码输入，并保存到
系统凭据库或加密回退存储。Windows 下回退密钥由当前系统账户的 DPAPI 保护；
目前没有独立的凭据库主密码。保存后不会回显原值，支持复制引用、明确替换和确认删除。

例如手动保存 `teldrive-api-id` 和 `teldrive-api-hash` 后，只把两个引用交给 AI：
`secret://teldrive-api-id`、`secret://teldrive-api-hash`。AI 可以列出引用：

```powershell
.\gxshell-cli.exe secret list --json
.\gxshell-cli.exe secret status teldrive-api-hash --json
```

执行时通过 `--secret API_HASH=teldrive-api-hash` 绑定环境变量；MCP 同样支持这些
命名引用。普通或限时普通信任下，每次绑定凭据都需要单独确认，完全信任期间免
执行审批。内容在审批通过后由本地后端解析和注入，绑定凭据目前仅支持同步执行。

工具输出和 AI 请求离开 gxShell 前，会把识别到的密码、API Key 和私钥存入本地
凭据库，并替换成可调用的 `secret://...` 引用。已有值复用引用；字段名只辅助发现，
不会覆盖已有凭据；Base URL 等公开信息保留。已知值及常见编码形式也会脱敏。
异步命令的输出会等执行结束、完成凭据保护后才发布。完整规则见
[代理指南](agent-guide.md)。未知、无标记或任意变换的秘密仍可能漏过识别，所以
授权时应核对命令用途和目标地址。手动录入期间不要让 AI 读取输入框内容，保存完成后
再继续自动化任务。

## 安全边界

在“编辑服务器 → 高级选项 → 外部 AI 限时信任”中选择“完全信任 1 小时”或
“完全信任直到程序关闭”。保存并完成原生确认后，该服务器的 CLI / MCP 所有 T1、T2、T3
命令免执行审批。后者仅在本次进程内生效，隐藏工作台时继续有效，退出 gxShell 后失效。
点击服务器信任标记可随时撤销。删除系统关键目录、毁坏磁盘及
fork bomb 等已识别的主机自毁命令仍会直接拦截，返回 `blockedBy: "self-destructive"`。
完全信任的放行结果记录 `approval: "full-trust"`。
复制、导出和导入服务器不会携带完全信任；通用程序和动态脚本仍不是沙箱。

- CLI 服务只监听 `127.0.0.1:56789`，并使用 gxShell 生成的本机令牌认证。
- CLI 只返回用户设置的别名，不返回主机名、IP、用户名、端口、配置 ID 或跳板机信息。
- 每个服务器都必须单独开启“允许外部 AI 访问”，默认不会暴露任何服务器。
- 外部 CLI 命令按可见行为分为 T0-T3：T0 只读观测不询问；T1 是范围明确、可恢复的
  变更；T2 是有界破坏、不透明执行或外部操作；T3 是不可逆、自锁、凭据或公开操作。
- 终端中 T0 只读命令显示绿色背景，T1 至 T3 及未分级命令显示黄色背景。执行失败后整段命令变为浅红色，输出保留原有格式。
- 普通信任可选 1 或 12 小时，自动放行 T1 以及影响局部的有界 T2 操作。
  普通信任下，不透明或跨系统的 T2 始终需要点击原生框；T3 不进入批量“全部允许”，
  每条命令都必须单独点击确认。
- 任何需要确认的命令，原生框都会在命令下方显示一段根据已识别行为和目标生成的简短
  “作用说明”。它只帮助用户快速理解，不代表分类器能够证明命令安全；不透明或伪装执行
  仍至少按 T2 处理。
- 远程复制/传输仍有独立的敏感路径限制；内置 AI 助手仍使用原有的已知模式预检。外部
  CLI 的 `exec` 不再把永久命令黑名单当作安全边界。
- 本地文件传输只支持单个普通文件，默认禁止覆盖；不要把密码或令牌直接放进命令行、
  脚本参数、提示词或日志，优先使用 CLI 的命名 secret 功能。
- CLI 创建的本地转发或 SOCKS 隧道是临时资源，只允许绑定回环地址；任务结束后应主动
  关闭并用 `tunnel list` 确认没有遗留。

## AI Agent 使用要求

自动化工具必须把 CLI 别名作为唯一目标身份，先用小型只读命令确认目标，再执行有副
作用的操作。多行脚本必须通过 `exec-file` 或 `exec-stdin` 传输，不能把 heredoc 塞进
普通 `exec` 参数。请检查 JSON 中的 `outcome`、`errorKind`、`blockedBy`、`exitCode`、
`timedOut`、`truncated`、`riskTier`、`riskCategories`、`approval` 和
`approvalStrength`，不要只根据进程退出码猜测远端状态。最终授权只来自原生框；应用内
彩色风险卡只是同步说明，不能单独授权。

### 脚本不是安全边界

`exec-file` 和 `exec-stdin` 只是脚本传输方式，不是沙箱。风险分类器只能分析可见文本，
无法判断任意 Python、Node、Perl、Ruby、`awk`、构建钩子、编译后的程序或解码后载荷
实际会做什么。

AI Agent 不得用其他程序把被禁止的操作改头换面，包括：

- 上传或生成脚本后再执行；
- 使用解释器的 `-c`、`-e` 参数或 `sh -c` 等包装器；
- 先下载、解码、解压、编译代码再运行；
- 用库函数或系统 API 掩盖本应更高档审批、或用户并未授权的操作。

文件传输的确认只覆盖“移动文件”，不覆盖“执行文件”。限时自动化信任自动放行 T1 与影
响局部的有界 T2 操作；解释器、上传脚本和其他不透明执行属于无法判定的 T2，仍会弹
框。这个机制约束的是守规矩的
自动化，不是对恶意 token 持有者或刻意伪装程序的隔离。只有在用户明确授权了完整源码、
目标、副作用、网络去向和 secret 使用方式时，才能执行这类脚本；优先使用可检查的
单条命令或专用 CLI 操作。

JSON 中的 `blocked: false` 只表示 gxShell 没有停止这次请求，不表示操作只读、无害或
已经经过完整审查。

完整的模型无关执行规范见同目录的 `agent-guide.md`。

## 常见问题

- `gxShell daemon is not running`：确认 gxShell 正在运行、CLI 服务已开启，并在改动后重启应用。
- `No CLI-enabled servers configured`：至少为一个服务器开启“允许外部 AI 访问”并设置别名。
- `server "<alias>" is not available to CLI`：检查别名拼写和该服务器的 CLI 授权。
- 只能在解压目录运行：执行 `doctor`，再按其提示把可执行文件所在目录加入 `PATH`。
- 远端命令超时：先检查远端进程、服务或容器的实际状态，再决定是否重试；不要假设超时
  等于命令完全没有执行。


## 请求重试与取消状态

日常命令用法不变。`exec`、`exec-file`、`exec-stdin` 自动生成请求编号，JSON 结果包含 `requestId`、`requestProtected` 和 `replayed`。
自动化客户端需要重试同一个请求时，可选用 `--request-id <原编号>`，保持目标、命令或脚本、超时和其他参数不变；GUI 会返回原结果，而不会重复执行。编号与请求内容不一致时拒绝执行。普通的新调用仍是独立操作。

保护仅覆盖同一个 GUI 进程内完成后 30 分钟，重启后不保留。不要在 GUI 重启或保护过期后盲目重试修改操作。缓存有容量限制；结果无法保留时，仍保留编号并拒绝重复执行。旧版 GUI 不支持这一能力时，显式携带重试编号的新版 CLI 会在发送命令前退出。

Raw CLI 设备未返回命令退出状态时，结果为 `outcome: unverified`、`remoteState: unknown`，保留输出并省略 `exitCode`。CLI 返回 1。后台任务的 `unverified` 状态表示已结束输出采集，请核对设备状态后再决定是否重试。

`cancelRequested` 只表示取消已请求。`remoteState` 的 `not_started` 表示命令尚未启动，`exited` 表示已收到远端 shell 退出结果，`unknown` 表示需要检查远端进程或服务。shell 退出不代表后台子进程全部结束。
