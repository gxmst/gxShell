# gxShell Architecture Decisions (ADR)

This document records durable engineering constraints for gxShell so future sessions and contributors do not accidentally undo deliberate trade-offs.

## ADR-001 · Zero-CGO Single-Binary Distribution & No Vector/SQLite Bloat

- **Decision**: Keep the Go backend pure Go (no CGO, no embedded SQLite/vector database) and deliver self-contained desktop (`gxShell.exe`) and CLI (`gxshell-cli.exe`) binaries.
- **Rationale**: Pure-Go SQLite or vector engines add ~15–30 MB and complicate cross-platform builds. Deterministic keyword/substring search over white-listed local runbook files is fast, exact, auditable, and avoids RAG semantic hallucination.
- **Boundary**: Local runbook search (`backend/runbook`) scans only user-configured directories in read-only mode and returns verbatim line-numbered slices.

## ADR-002 · Native Approval & Risk-Tier Gate Is Authoritative

- **Decision**: Risk tiers (T0–T3), native confirmation dialogs, scoped trust, and explicit time-limited trust (`CliTrustUntil`) are enforced in Go. Permanent silent auto-approval (`CliAutoApprove`) is permanently retired and must never be revived.
- **Rationale**: In-app coloured cards and LLM prompts are advisory only; the Go boundary and native confirmation dialog are the real authorization gate.
- **Backup rule**: Any AI / CLI / MCP guidance must explicitly warn about irreversible operations and require creating a backup (e.g., `cp -a file file.bak.<ts>` or snapshot) before destructive or in-place mutations whenever practical.

## ADR-003 · Credential Isolation via `secret://` References

- **Decision**: Passwords, private-key passphrases, and named vault secrets live in the OS credential store / vault, never in `profiles.json`, `settings.json`, argv, or model context.
- **Rationale**: Agents receive only `secret://<alias>` references and bind them to environment variables resolved by gxShell over SSH stdin.

## ADR-004 · Window Name Capability Tokens & Singleton Reuse Boundary

- **Decision**: Wails v3 child window names (`approval-*`, `connection-new-*`, `connection-edit-*`, `document-*`, `sftp-*`, `terminal-*`) act as capability tokens checked on the Go side. Only non-privileged singleton windows (`settings`, `connection-quick`) may use hide-on-close reuse (`reusable: true`).
- **Rationale**: Prevents a child renderer from calling bindings belonging to another session or approval panel while keeping frequently reopened singleton windows near-instant.

## ADR-005 · Minimal Network Device Compatibility (`raw-cli`), Not a Full NetDevOps Parser

- **Decision**: Default SSH automation targets Linux/POSIX hosts (`cliMode: "posix"`). Non-POSIX network devices (Huawei VRP, H3C Comware, Cisco IOS, Ruijie RGOS, etc.) are supported via an explicit opt-in minimal mode (`cliMode: "raw-cli"`) using raw PTY I/O, quiet-window/prompt completion, automatic pager advance (`--More--` / `---- More ----`), and a conservative read-only allowlist (`show ` / `display `).
- **Rationale**: Keeps zero runtime overhead for Linux sessions and avoids maintaining brittle vendor-specific config parsers or auto-privilege-escalation scripts. Complex privilege transitions remain an explicit human action.

## ADR-006 · Honest Verification Over Optimistic Summaries

- **Decision**: Batch commands, AI tool calls, and system mutations must report per-target outcomes (`queued`, `succeeded`, `partial`, `failed`, `cancelled`, `unverified`). Batch and broadcast terminal input reports `queued` when the local write queue accepts every input, `partial` when only some targets accept all inputs, and `failed` when none do. Execution results require separate observation of the remote command.
- **Rationale**: A zero exit code only proves a command ran, not that the desired remote state converged. Separate read-back verification (`postCheck` / `Verified`) is preferred for state-changing operations.
