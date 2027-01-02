# Security model

gxShell is designed to make remote operations explicit and to keep saved
credentials away from ordinary profile data and terminal input.

## Credentials and local data

- Saved SSH passwords, key passphrases, and AI API keys use the operating-system credential store when available.
- The fallback store uses AES-256-GCM and wraps its key with Windows DPAPI.
- Profile credential updates restore the previous native value if fallback
  cleanup fails. A failed restoration is reported with the cleanup error; native
  values are not overwritten when a rollback snapshot cannot be read.
- Older plaintext profile secrets are migrated on startup and removed from normal profile JSON.
- Named secrets are resolved only at the execution boundary and exact values are redacted from captured output.
- Settings → Credential vault provides masked manual entry, metadata-only listing,
  reference copying, explicit replacement and confirmed deletion. Saved values
  are not returned to the renderer or exposed by a CLI/MCP value-reading operation.
  New names cannot silently overwrite existing credentials, and failed writes or
  deletions are reported rather than acknowledged as successful. This uses the
  existing OS/encrypted storage; there is no separate vault master password.

## AI and CLI controls

- Built-in host inspections, service diagnoses and disk diagnoses require an in-app approval for a fixed,
  read-only query catalog. Their backend runner pins the target and model and
  cannot accept model-supplied shell commands. Inspection history contains
  redacted evidence and reports in the local data directory; incomplete tasks
  are marked interrupted on restart without automatic remote execution.
  Service diagnoses accept validated service names and ports; TCP probes are
  fixed to the server's loopback address. Report-format repairs have tools
  disabled and do not repeat remote queries. Markdown exports include the
  redacted evidence and are written only to the native save dialog's destination.
  Disk scans use fixed directories, a 12-second timeout and lower priority.
  Human confirmations are an independently stored overlay with local OS
  account and time; they cannot overwrite AI conclusions or remote evidence.
  Two separate action templates (selected-service restart and archived-journal
  vacuum older than seven days) require a fresh approval every time, showing the
  exact command, impact and target. Journal vacuum permanently deletes archived
  logs. Commands use current account permissions without elevation. Stored plan
  IDs are consumed once; uncertain/interrupted results never automatically
  replay. Execution is followed by an independently recorded read-only diagnosis.
  Report follow-ups retain the original report, explicitly label inherited
  evidence and refresh selected queries within the same restricted catalog.
  They require approval and cannot move to a replaced SSH target. A read-only
  approval is remembered for the app run per saved server, workflow, provider,
  model, endpoint and host background revision; action plans are never
  remembered. Before the renderer registers, the native dialog is the fallback.
  Host background is editable expectation with revision/source/reviewer history;
  it never overrides current measurements. Each task sends its captured
  background to the selected model after disclosing this in confirmation.
  Diagnostic trace stores reasons, metadata, evidence references and the
  redacted raw text of corrected or rejected report answers, not private
  model reasoning. Feedback is an audit overlay. Model evaluation sends fixed
  simulated evidence to the saved provider with tools disabled and never uses
  SSH; raw judgments are scored before deterministic rules correct them.
  Cases saved from flagged reports hold redacted real evidence locally;
  evaluating them names the cases, servers and receiving model in the approval
  panel every time, and a rejection sends nothing.

- CLI access is globally disabled by default and is additionally opt-in per profile.
- Requests stay on `127.0.0.1` and require a local bearer token.
- The CLI exposes aliases rather than hostnames, usernames, ports, profile IDs, or jump-host details.
- CLI session reuse and uploaded-file previews are scoped to the saved profile and SSH route, including its jump host. An active connection to a previous route cannot satisfy a request for the new route.
- External CLI `exec` requests use behavior-based T0-T3 risk tiers. Inside a
  scoped trust window, T1 scoped, recoverable changes and T2 bounded local operations
  run without a prompt. T2 operations the classifier cannot statically resolve,
  or whose effect leaves the machine, still require a native click, and T3 uses
  an immediate individual click and never joins a batch under scoped trust.
  Prompted commands include a short classifier-derived explanation of their
  recognized behavior and target.
- The profile editor offers full trust for one hour or until gxShell exits.
  The latter grant lives in process memory and is scoped to the profile,
  alias and connection endpoint. After the native
  activation confirmation, CLI and MCP commands of all tiers run without
  execution approval prompts until expiry or revocation. Known host
  self-destruction (critical-directory removal, disk destruction, fork bombs)
  is blocked outright. This is a static guard, not a sandbox for arbitrary code.
  Trust mode and deadline are cleared on duplication, export and import.
- Named-credential bindings are T3 even when the command only observes state.
  Values are retrieved after approval; scoped trust never skips that confirmation.
  Full trust includes credential use and sensitive-file reads, but keeps local
  output/context protection enabled.
- Recognized secret fields, authorization headers and private-key blocks in
  CLI/MCP results and built-in AI tool output are captured in the encrypted/native
  credential vault before model-facing delivery. References expose no values and
  work through environment-binding execution. Saved SSH/jump passwords and named
  values are matched by value too. Automatic references persist until deleted;
  matching field names never authorize overwriting them.
- Kubernetes Secret values are decoded and protected in JSON and YAML objects,
  lists and multi-document output. YAML escapes, alias keys and merge keys are
  resolved with explicit-field and merge-sequence precedence preserved;
  invalid containers also mask external alias targets. Malformed recognized
  Secret YAML, invalid/cyclic merges and excessive merge expansion are withheld.
  A known credential-file `cat` returns a reference to the complete stdout,
  even when only some fields have recognizable labels; individually recognized
  credentials remain available in the local inventory. Truncated or unsupported
  file output is masked rather than saved as a usable complete credential.
  Capture failures retain temporary masks across all fields of the same result,
  including copies with trailing line endings removed.
- Every built-in provider request passes the local credential boundary, including
  pinned inspection requests, history, terminal context and tool arguments. This
  protection occurs before history clipping. Failed capture masks the value; an
  unreadable saved-value inventory withholds the context. CLI job output is held
  until completion to avoid leaking secrets split across output events. Pattern
  recognition cannot cover every secret or arbitrary transformation and does not
  constrain code running under full trust.
- The native dialog is authoritative. The in-app coloured risk card is
  informational and cannot approve execution.
- Transfer/copy sensitive-path policy can still block an operation outright.
  The built-in AI assistant retains its known-pattern command preflight and
  short-lived, single-use native authorizations. It does not yet share the
  external CLI's tier path.
- Local transfers, tunnels, and secret changes always require native
  confirmation. Remote copies may skip it only when both profiles are trusted.

## Terminal and files

- CLI commands use short-lived SSH exec channels rather than typing into the interactive PTY.
- Terminal highlighting and links are display-layer decorations; they do not rewrite SSH output or inject ANSI data.
- Local text-file access is limited to files the user selected through a native dialog, OS open action, drag-and-drop, or authorized siblings.
- Local document grants capture the directory identity for the session. Reads, PDF streams and atomic text replacement use Go directory-root operations, reject links/special files, and cannot follow a later symlink/junction outside that root. Replacing an authorized directory requires explicitly reopening the document. Markdown relative resources use the same directory boundary.
- Local Markdown reads decode BOM-marked UTF-16LE and UTF-16BE before UTF-8 and binary control-byte checks. Other text files require UTF-8. Local and remote saves recheck the existing file as well as the new text before replacement. Remote rereads add network IO and cannot provide an atomic snapshot against another remote writer.
- Windows protects Markdown recovery drafts and local version history with user-scoped DPAPI. Restoring an earlier version updates the draft and requires an explicit save. Exported HTML and imported images are ordinary files at the chosen destination and in the document's `assets/` directory. [Markdown recovery and export](development/markdown-reading.md)
- Workspace restore accepts only paths recorded by the backend in the config directory's `document-access.dat`. Renderer storage alone cannot grant access. Missing or invalid history leaves documents unauthorized; documents opened before this record existed need to be selected or confirmed once again. The history contains paths, not document contents, and cannot be opened as an editable text sibling.
- SFTP resume binds partial files to a source identity, path, size, and modification time, then compares the full existing prefix before appending. A changed prefix restarts the transfer; legacy partials are not resumed. Verification reads the prefix again and adds network I/O. This does not provide a snapshot of a source that changes during the transfer.
- Directory downloads keep an open local directory root for child-directory creation, temporary writes, replacement, rollback and cleanup. Links introduced before or during a transfer cannot redirect these operations outside that root. Windows case collisions and trailing-dot/space aliases are rejected before any downloaded entries are written.
- Remote editor saves write a sibling temporary file and promote it only after writing and closing succeed. Failure to create that temporary file or replace the destination is reported without falling back to truncating the original. Saving therefore requires the directory permissions needed for a temporary file and rename.
- Login commands are deliberately raw and appear in terminal history/scrollback; never put credentials in them.

## Network and privacy

- gxShell sends no telemetry.
- The optional update check is disabled by default. When enabled, it performs an unauthenticated read of the public GitHub release feed.
- CLI tunnels bind only to loopback and are temporary; close them after use.
- The CLI's HTTP listener address is hard-coded to `127.0.0.1:56789` and cannot
  be configured. There is no setting that exposes it on a routable interface —
  the only switch is on or off. A side effect worth naming since the project is
  AGPL-3.0: an unmodified gxShell has no remote network users, so section 13
  does not come into play in ordinary desktop use.

This model is a set of guardrails, not a sandbox. In particular, a shell script,
an uploaded program, an interpreter or build-tool invocation, or code that is
decoded or compiled on the server can perform actions that do not resemble its
outer command text. Risk classification helps a cooperative client and reviewer;
it is not containment against a malicious local token holder. A non-blocked
result is not a claim that the operation is safe.
Review the complete source, command, destination, and secret/network use before
approving or trusting automation. Rotate any credential that appears in a
prompt, process argument, terminal capture, or log.
