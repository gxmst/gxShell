# Feature reference

gxShell is organized around a few connected workspaces rather than a single
terminal window.

## Sessions and terminal

- SSH password and private-key authentication, passphrases, ProxyJump, reconnect, resize, search, split view, floating terminals, and an adaptive tab bar with evenly sized labels.
- Local terminals beside remote sessions, synchronized broadcast input, clickable URLs and remote paths, and terminal recordings with an asciinema player.
- Per-profile start directories, environment variables, login commands, tunnel rules, and optional workspace restoration.
- Independent terminals for one saved server, named workspaces, and two- or four-pane layouts that can be restored together.
- Per-server terminal appearance, SSH character encoding, TERM, and Backspace/Delete preferences.
- Parameterized command templates (`{{var:default}}`, `<var>`, and session context tokens `{{host}}`, `{{user}}`, `{{port}}`, `{{name}}`, `{{cwd}}`) with remembered last values.
- Production host guardrails tied to the red environment color tag: automatic exclusion by default in broadcast and batch runs, newline paste confirmations, and high-impact snippet confirmations.
- Optional background long-command finish notifications, per-tab Watch bell toggles, and keyword/regex terminal alert rules.
- SSH Agent Forwarding (`ForwardAgent`) and one-click local public key deployment (`ssh-copy-id` over stdin) with optional switch to key authentication.
- Local terminal multi-shell and WSL distro discovery menu (`PowerShell 7`, `Windows PowerShell`, `CMD`, `Git Bash`, and installed WSL distros).
- Optional text session logs with separate opt-in cleanup by age and total size; active connections remain protected. See [session log retention](development/session-log-retention.md).

## Backup and migration

- Encrypted configuration backups cover server profiles, commands, global settings, highlight rules, named workspaces and trusted host keys.
- Optional 1Password backup channel (via the official `op` CLI) stores and restores the same locally encrypted `.gxbak` envelope as a 1Password Document tagged `gxshell-backup`, with zero account lock-in: passphrases stay local and local `.gxbak` files remain the default.
- Credentials and private keys are optional exports requiring native confirmation. Import previews show conflicts and AI configuration changes before applying them, with rollback on operation failures.
- External files and live sessions are not included. Local CLI/update opt-ins, proxy routing, document grants and log-cleanup preferences stay on the destination computer. See [backup and migration](development/backup-migration.md).

## Files and documents

- SFTP browsing with path navigation, search, sorting, selection, rename, delete, transfer progress, folder downloads, resumable transfers, conflict protection, remote `.tar.gz`/`.zip` compress & extract, and dual-pane directory diff highlighting.
- Remote document editor save-before line diff preview, optional sibling `.bak.<UTC>` pre-save snapshots with one-click diff & restore, and two-tab document comparison.
- Local and remote text/Markdown viewing and editing with sanitized rendering, code highlighting, Mermaid diagrams, table of contents, relative links/images, search, zoom, save, and refresh.
- Local and remote PDF viewing through authorized, range-capable document streams, plus JSON/JSONC/JSONL editing with validation and token-preserving formatting. JSONC formatting retains comments and trailing commas; NDJSON uses the JSON Lines workflow.
- Documents have a separate navigation entry with the current folder, file filter, refresh, reveal-current action and recent documents. Large folders show 200 files per page; filtering searches the entire listing and reveal-current selects the right page. Switching to an existing or restored document selects this panel; returning to a terminal restores its previous tool. Settings and AI remain available across tab switches.
- Terminal and document panels share the same width. A narrower window temporarily clamps it without losing the saved preference. Sidebar toggles change terminal geometry once, with a short panel fade instead of animating every intermediate width.
- Visible tabs share the available width, with a `+N` count linking to the complete picker when some tabs are folded away. Pinned tabs keep a separate area and a compact picker in narrow windows. The searchable all-tabs list groups terminals by server and documents separately, shows stable per-server terminal numbers and full host/path details, supports keyboard navigation and respects Chinese input composition. Context menus close other/right-hand tabs through serialized confirmations, preserving pinned tabs and stopping on cancellation. See [tab management](development/tab-management.md).
- JSON/JSONC/JSONL operations above 256 K UTF-16 code units run in a worker. Saving still validates the snapshot being written; formatting never replaces edits made while processing, and closing a document cancels pending parsing.
- Large text previews render only visible lines in a read-only source view, with full-document search and copying. SSH reconnects during JSON validation use the replacement connection for saving.
- Editable documents must contain UTF-8 text. Binary data and unsupported encodings are rejected before preview and before overwriting an existing local or remote file. Local document links and special files are excluded; directory authorization is rechecked at IO time.

Supported text extensions include `.md`, `.markdown`, `.txt`, `.log`, `.conf`,
`.cfg`, `.ini`, `.env`, `.json`, `.jsonc`, `.jsonl`, `.ndjson`, `.yaml`, `.yml`, `.toml`, `.xml`,
`.csv`, `.tsv`, `.sh`, `.bash`, `.zsh`, `.fish`, `.ps1`, `.bat`, `.cmd`, `.sql`,
and `.service`. Common source text (`.py`, `.js`, `.mjs`, `.cjs`, `.ts`, `.jsx`,
`.tsx`, `.go`, `.html`, `.htm`, `.css`) is also supported. HTML is shown as source
text. Named deployment files include `Dockerfile`, `Containerfile`, `Makefile`,
`GNUmakefile`, `Justfile`, `.gitignore`, `.gitattributes`, `.dockerignore`,
`.editorconfig`, `.bashrc`, `.zshrc`, `.profile`, and `.env.*` / `Dockerfile.*` /
`Containerfile.*` variants. PDF documents use the view-only `.pdf` workflow.
Office documents and standalone images are not document-tab formats.

## Remote operations

- Linux CPU, memory, disk, network, and process monitoring with short rolling history.
- Docker containers (including one-click `exec` terminal tabs) and logs, system services, firewall helpers, Cron jobs, websites, ping, and traceroute over SSH.
- Change audit timeline in the Activity Center summarizing GUI, AI, CLI, and MCP mutations with outcome status and backup links.
- Local, remote, and dynamic SOCKS tunnel management.

## AI and CLI

- OpenAI-compatible AI providers with streaming, model listing, usage, terminal context, and native confirmation before remote tools run.
- `gxshell-cli` and its local HTTP API for approved commands, jobs, file transfers, remote copies, and temporary loopback tunnels.
- Standard MCP server over stdio and Streamable HTTP for server discovery, command/script execution and background jobs, with the same native approval policy. See [mcp.md](mcp.md).
- Named `secret://` references keep credentials out of prompts, argv, confirmations, and command audits.

## Windows integration

- Tray menu, file associations, optional context-menu registration, drag-and-drop opening, and public-release update checks.
- [Application proxy](proxy.md) with system, direct and manual HTTP/HTTPS/SOCKS5 modes for AI/update requests and optional SSH first-hop proxying. Windows system mode supports static proxies, PAC and WPAD; local services always remain direct.
