# Feature reference

gxShell is organized around a few connected workspaces rather than a single
terminal window.

## Sessions and terminal

- SSH password and private-key authentication, passphrases, ProxyJump, reconnect, resize, search, split view, floating terminals, and an adaptive tab bar with evenly sized labels.
- Local terminals beside remote sessions, synchronized broadcast input, clickable URLs and remote paths, and terminal recordings with an asciinema player.
- Per-profile start directories, environment variables, login commands, tunnel rules, and optional workspace restoration.
- Independent terminals for one saved server, named workspaces, and two- or four-pane layouts that can be restored together.
- The [Android companion](../mobile/README.md#check-a-running-tmux-task) can preview an existing remote tmux session, attach on confirmation and detach the phone independently.
- Per-server terminal appearance, SSH character encoding, TERM, and Backspace/Delete preferences.
- Parameterized command templates (`{{var:default}}`, `<var>`, and session context tokens `{{host}}`, `{{user}}`, `{{port}}`, `{{name}}`, `{{cwd}}`) with remembered last values.
- Production host guardrails tied to the red environment color tag: automatic exclusion by default in broadcast and batch runs, newline paste confirmations, and high-impact snippet confirmations.
- The Watch bell follows a terminal in the background. With shell integration (OSC 133 or 633), the next reported finish clears the watch. The status bar shows the reported exit code when available. Click it to jump to the start of the output while that line is still in scrollback. These markers come from terminal output and cannot verify queued commands.
- Without shell markers, three seconds of silence produces an informational alert and leaves the watch active. Automatic alerts use an eight-second threshold for a running command or sustained output. Keyword rules recognize text split across output chunks, including split color codes.
- Batch templates preview each terminal separately. Templates using `{{cwd}}` recheck the reported directory before sending. A change during a batch stops later sends to that terminal.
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
- Remote extraction requires `tar` with `-k` support or `unzip` for ZIP archives. Extracting into a new directory also requires `mv -nT`. Merging into an existing directory requires `sha256sum`, `shasum` or `sha256` on the remote host.
- For archive conflicts, gxShell reads the existing file over SFTP during preview, when applying the plan and immediately before replacing it. These checks detect changes even when the size and timestamp match. Large conflicts can take time on slow connections.
- Remote document editor save-before line diff preview, optional sibling `.bak.<UTC>` pre-save snapshots with one-click diff & restore, and two-tab document comparison.
- Document comparisons include unsaved drafts by default. Right-click a text tab and select **Compare saved versions** to read both files from storage. With more than six candidates, filter by name or path. Large diffs render the current viewport and mark simplified or omitted sections.
- Open local Markdown from Explorer in a tabbed reader. Click a paragraph to edit it, or double-click in the workbench. Switch between reading, writing, source and split preview. Use the outline or search the current folder for a saved passage.
- Markdown supports code highlighting, Mermaid diagrams, math, task lists, tables and relative images. Export a self-contained HTML page or print the current draft.
- Local Markdown defaults to manual saves. Optional idle and focus-loss saves check for conflicts. Review external changes alongside the draft, recover interrupted edits or restore a saved version. See [Markdown editing and recovery](development/markdown-reading.md).
- Local and remote PDF viewing through authorized, range-capable document streams, plus JSON/JSONC/JSONL editing with validation and token-preserving formatting. JSONC formatting retains comments and trailing commas; NDJSON uses the JSON Lines workflow.
- Documents have a separate navigation entry with the current folder, file filter, refresh, reveal-current action and recent documents. Large folders show 200 files per page; filtering searches the entire listing and reveal-current selects the right page. Switching to an existing or restored document selects this panel; returning to a terminal restores its previous tool. Settings and AI remain available across tab switches.
- Terminal and document panels share the same width. A narrower window temporarily clamps it without losing the saved preference. Sidebar toggles change terminal geometry once, with a short panel fade instead of animating every intermediate width.
- Visible tabs share the available width, with a `+N` count linking to the complete picker when some tabs are folded away. Pinned tabs keep a separate area and a compact picker in narrow windows. The searchable all-tabs list groups terminals by server and documents separately, shows stable per-server terminal numbers and full host/path details, supports keyboard navigation and respects Chinese input composition. Context menus close other/right-hand tabs through serialized confirmations, preserving pinned tabs and stopping on cancellation. See [tab management](development/tab-management.md).
- JSON/JSONC/JSONL operations above 256 K UTF-16 code units run in a worker. Saving still validates the snapshot being written; formatting never replaces edits made while processing, and closing a document cancels pending parsing.
- Large text previews render only visible lines in a read-only source view, with full-document search and copying. SSH reconnects during JSON validation use the replacement connection for saving.
- Text editing supports UTF-8 files up to 20 MiB. Local Markdown also accepts BOM-marked UTF-16LE and UTF-16BE and preserves the encoding on save. Files are validated before preview and again before replacement. Local document access excludes links and special files and rechecks directory authorization at IO time.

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

- Linux and Windows monitoring with short rolling history. Windows collection uses PowerShell over SSH.
- Docker containers (including one-click `exec` terminal tabs) and logs, system services, firewall helpers, Cron jobs, websites, ping, and traceroute over SSH.
- Crontab updates use an account-private lock. With `flock`, the system releases the lock when the last holder exits. On hosts without `flock`, a forced shutdown can leave `~/.gxshell-crontab-<uid>/fallback` behind. If updates keep reporting busy, verify that all updates using that home directory have ended before removing the empty `fallback` directory.
- Change audit timeline in the Activity Center summarizing GUI, AI, CLI, and MCP mutations with outcome status and backup links.
- Local, remote, and dynamic SOCKS tunnel management.

## Named runbook steps

1. In **Settings → Backup & updates → Local runbooks**, add a folder and save.
2. Put a named block like the following in a UTF-8 `.md` file. Leave the opening fence at the start of the line.

```sh name="Check uptime"
uptime
```

3. Open **Tools → Commands → Runbooks** or press `Ctrl+K` and search for “Runbooks”. Search by keyword or file name, or search for `.md` to find manuals. Inspect the numbered source, select one step and one connected SSH terminal, then review the exact command and destination in the approval window. Production targets require a separate acknowledgement. Back up important data before approving changes.
4. Open **Notification center → Audit** to revisit the result. Check the actual host state before recording **Verified** or **Needs attention**. A review is saved once with an optional note. It preserves the original exit code and timestamp. Keep credentials out of manuals and notes.

An AI runbook search result can open the same search locally. A completed inspection can also open the manual picker, pinned to its original SSH session. Neither path runs model-generated text. The application rereads the local step after approval and checks the connection, saved route and production marker. A changed source or a reconnect requires a fresh preview. The manual is never modified.

| Mode | What to expect |
| --- | --- |
| Collect exit status | A separate SSH exec channel uses the remote login shell and its starting directory. The last shell status applies to the whole block. Output is limited to 32 KiB per stream. After 30 seconds or a missing exit status, check the host before retrying. |
| Send to terminal | The block is sent as input with a final newline. Verify the shell is waiting at a prompt. Queued input has no observed exit code. For steps containing literal tabs, choose **Collect exit status** to avoid triggering shell completion. |

Supported fences use backticks or tildes and `sh`, `bash` or `shell` followed by `name=identifier` or `name="Step title"`. The language label does not install or invoke a different interpreter. Steps must be complete, nonempty and at most 120 lines and 4,000 bytes, with names up to 160 bytes. There is no automatic sequencing, retry, variable substitution or broadcast. Local terminals, attached containers and raw CLI connections are excluded.

The latest 200 audit entries share the existing local retention and clear controls. Runbook entries include the step name, relative citation, file revision, target, mode, outcome and optional inspection ID. They omit command text and output. **View original step** rereads the exact revision from the configured folder. If the source has changed or moved, the record remains available without substituting new content. Normal terminal logging or recording still applies to interactive input.

## AI and CLI

- The assistant supports OpenAI-compatible, Anthropic, Gemini and Ollama APIs, with streaming, model listing, usage, terminal context, and native confirmation before remote tools run.
- Local runbook searches rotate through configured folders within a 500-file budget. The tool reports incomplete scans and distinguishes identical relative paths using root numbers assigned in sorted path order.
- `gxshell-cli` and its local HTTP API for approved commands, jobs, file transfers, remote copies, and temporary loopback tunnels.
- Standard MCP server over stdio and Streamable HTTP for server discovery, command/script execution and background jobs, with the same native approval policy. See [mcp.md](mcp.md).
- Named `secret://` references keep credentials out of prompts, argv, confirmations, and command audits.

## Windows integration

- Tray menu, file associations, optional context-menu registration, drag-and-drop opening, and public-release update checks.
- [Application proxy](proxy.md) with system, direct and manual HTTP/HTTPS/SOCKS5 modes for AI/update requests and optional SSH first-hop proxying. Windows system mode supports static proxies, PAC and WPAD; local services always remain direct.
