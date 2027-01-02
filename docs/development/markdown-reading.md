# Markdown reading, writing and Mermaid diagrams

## Local Markdown in gxShell

Opening `.md` or `.markdown` files from Explorer with gxShell starts a standalone reader in
`gxShell.exe`. A cold launch creates one WebView. The reader loads the first
document, its recovery record and the renderer in parallel. An unclaimed read
expires after three seconds. Click a paragraph to write, drag to select text,
or open the sidebar to browse nearby files and the outline. Ctrl+O opens a
file, Ctrl+N creates one, Ctrl+Tab switches tabs and Ctrl+W closes a tab.

**Open workbench** creates or focuses the workbench alongside the reader.
The windows have separate launch queues. Later Markdown launches focus the
existing tab when possible. The reader leaves workspace restoration to the
workbench, which skips files already open in the reader. Mixed file launches
use the workbench. A file drop opens in the window that received it.

## Editing and navigation

- In the workbench, double-click a rendered paragraph, heading, list item,
  quote, table or code block to edit at its source position. A single click
  also works in the standalone reader. **Read** shows the current
  draft. **Write** shows inline formatting and exposes the Markdown on the
  active line or block. **Source** shows the underlying text with line
  numbers and folding. Ctrl+/ switches between writing and source. Split
  preview follows the source position and stacks vertically in narrow panes.
- In writing mode, type / at the start of a line for block insertions.
  Select text for inline formatting. Ctrl+B, Ctrl+I, Ctrl+K and Ctrl+1
  through Ctrl+6 apply common formats. Ctrl+click follows a link. Click a
  task checkbox to toggle it or a table cell to edit it. Tab and Shift+Tab
  move between cells, skipping the divider. Tab in the last cell adds a row.
- Ctrl+F finds text across inline styles. Ctrl+H opens replacement. Source
  search supports case, whole words, regular expressions and capture groups.
  Enter and Shift+Enter move between results in the Find field. In Replace,
  Enter changes one result and Ctrl+Enter changes all. Regex and large-file
  scans run in a cancellable worker. More than 100,000 results require a
  narrower query for Replace All. Ctrl+G goes to a line, Ctrl+D selects the
  next occurrence, Alt+click adds a cursor and Alt+Z toggles source wrapping.
- The Documents sidebar searches the saved Markdown files in the current
  local directory by literal, case-insensitive text. Each result opens its
  original line. Search stops at 200 matching lines, 2,000 files or a 128 MiB
  scan budget. An existing tab keeps its unsaved draft.
- Typography controls include zoom, paper theme, font, size, line spacing,
  column width, code wrapping, typewriter scrolling and paragraph focus.
  Changes are shared across tabs. The focus button enters Zen mode.

## Saving and recovery

- Ctrl+S saves Markdown in place. Escape returns to reading after dismissing
  an open menu or search and asks before discarding edits. The Documents
  sidebar creates a new local Markdown file through the system save dialog.
  Ctrl+Shift+S opens a copy of the current text in a new tab. Both operations
  require a new filename. Relative links stay as written.
- Local Markdown accepts UTF-8 with or without a BOM and BOM-marked UTF-16LE
  and UTF-16BE. Saving retains the encoding. The status bar shows the cursor,
  word and character counts, encoding and line ending. Changing LF or CRLF is
  undoable. Local saves use a sibling temporary file and an atomic replace.
- **Document actions** defaults to manual saving. For local Markdown, choose
  automatic saving after 1.5 seconds of inactivity or on tab/window blur.
  This preference is shared across tabs. Changing it in another tab leaves
  an existing background draft pending until its next edit or explicit save.
  Automatic saves use the same version check as a manual save. Composition,
  conflicts and recovery choices defer automatic writes. Restored drafts and
  historical versions require a manual save before automatic saving resumes.
- Visible local Markdown tabs check the disk version on focus and every two
  seconds. Clean documents refresh automatically. **Review changes** compares
  the current disk file with the unsaved draft, including line endings. Both
  reload and overwrite check the version displayed in that comparison. If
  another write intervenes, the editor asks again. If a file disappears,
  **Recreate file** creates the path exclusively with the draft's encoding.
  A file that reappears goes back through comparison. Saving verifies the
  full disk version independently of the polling cache.
- After 650 ms without input or on window blur, gxShell stores a recovery
  draft in `markdown-drafts/` under its data directory. Reopening the same
  document offers the draft with its original base version. Saving, explicitly
  discarding or undoing back to the loaded contents clears pending recovery.
- Each changed local Markdown save keeps the preceding file in
  `markdown-history/`, up to 30 versions and 64 MiB per path. Restoring a
  version applies an undoable change to the draft. Windows protects new history and draft records with a dedicated DPAPI
  purpose. Other platforms encrypt them with AES-GCM using a dedicated key
  in the system keyring, falling back to a private 0600 markdown.key file in
  the data directory when the keyring is unavailable. Older records stay
  readable and use the new format on their next write.
- Standalone SSH Markdown windows also keep local recovery drafts, keyed by
  the native window's endpoint, account, route, terminal instance and path.
  A disconnected transport can be replaced while editing. Remote writes are
  explicit and check the loaded version on the current session. Backup
  restoration checks both versions shown in the preview.

## Images and publishing

- Paste, drop or import a PNG, JPEG, GIF or WebP up to 8 MiB into a local
  document. The image is written immediately under `assets/` and stays there
  through undo and discard. Drag the handle in writing mode to set a width,
  stored as `![label|180](assets/photo.png)`. **Document actions** includes
  the image browser, with preview, insertion and replacement of direct image
  references. The reference worker skips fenced examples and ordinary links.
- Export HTML writes a self-contained copy of the current text through a
  native save dialog. The backend restricts tags, attributes, links and
  embedded images and supplies its own content policy and styles. The export embeds available local resources, rendered
  Mermaid images and MathML. Missing and network images use text placeholders.
  Ctrl+P opens the system print dialog for the same isolated page. A PDF
  destination is available when provided by the system. Lightweight documents
  export their full source. The HTML output limit is 64 MiB.

## Rendering

Reading and split preview reuse the latest matching rendering. Full-width
editing defers preview work until visible. For dense or long documents the
renderer lexes once to preserve references, source offsets and heading IDs.
It sanitizes complete blocks in batches, publishes the first section early
and yields to input. A long leading table or list gets a temporary 40-row
preview before the intact structure is mounted. Raw HTML containers are
sanitized in one piece. Switching documents cancels superseded work.

Code highlighting, KaTeX and Mermaid load near the viewport. Highlighting
runs in short frame batches and leaves individual blocks larger than 32 Ki
UTF-16 code units as plain code. Each visible preview requests relative
images within 600 pixels of its viewport, up to three at a time. Hidden text
surfaces release their DOM after 90 seconds or when more than three are idle.
The draft, editor selection and Markdown undo history survive suspension.

The reported Chinese workflow is a valid Mermaid flowchart. Missing labels
came from SVG sanitization removing `foreignObject` HTML labels; the current
Mermaid/DOMPurify combination can remove them inside Mermaid as well. Rendering
now uses native SVG text with strict Mermaid security. The final SVG sanitizer
also supports a small HTML label vocabulary with an explicit namespace boundary;
scripts, handlers, frames and form controls remain filtered.

Mermaid source metadata is URI-encoded before Markdown sanitization. Literal
`-->` in an HTML attribute is rejected by XML-safe sanitization, so storing raw
flowchart source in an attribute lost the source needed for retries and copying.

### Diagram and reading behavior

- Graphs follow the chosen paper or application theme. Rendering is lazy and
  configuration/rendering share a queue, so concurrent documents cannot exchange
  themes. Cancelled work cannot overwrite a newer document or theme. Successful
  graphs are retained across tab switches and zoom changes.
- Each diagram has zoom, 100%, fit width, source, copy and expanded-view controls.
  Large graphs scroll within their viewport. The expanded dialog uses one SVG
  instance, retains the inline document height and restores its previous zoom
  and scroll position when closed. Escape closes the dialog.
- A parse error retains copyable source, exposes the parser's line information
  and offers retry. Following paragraphs and diagrams remain readable. Temporary
  Mermaid measurement elements are removed on both success and failure.
- Layout changes retain the reading anchor. Find follows asynchronous diagram
  updates and excludes SVG CSS and controls. Search offsets are measured
  against original Unicode text.
- The document sidebar shares its space between the folder listing and outline.
  Each section folds independently, and the active heading stays in view. A
  standalone viewer without a sidebar retains the internal outline; below 640 px
  that outline opens over the document and closes after selection or Escape.
  Toolbar controls wrap and Find occupies its own row in narrow panes.
  Below 520 px of window width, the workbench shows the document list as a
  temporary drawer and preserves the regular sidebar preference.
- Reading positions persist per file. Only the position metadata is stored
  in the reading-position cache.
- Markdown above 1 Mi UTF-16 code units or 12,000 lines opens as virtualized source
  with a simplified-layout notice. Search, copying and heading navigation remain
  available, while rich rendering and diagrams stay within that budget.

## Verification

- From the repository root run `go test ./...` and `go vet ./...`.
  In `frontend` run `npm test`, `npm run lint` and `npm run build`.
  The build includes TypeScript, bindings, i18n, version and stylesheet checks.
- `frontend/src/test/fixtures/mermaid-workflows.md` preserves the reported
  example. Unit tests cover sanitization, source retention, search, cancellation,
  theme races, cached rendering, copying and retry.
- `frontend/scripts/smoke-markdown.mjs` uses real Mermaid in Microsoft Edge with
  isolated mocked Wails APIs. It checks all 11 Chinese flowchart labels, light
  and dark rendering, 1440/900/540 px layouts, zoom, expanded view, copying,
  search, errors and additional label/diagram forms. Screenshots go to a unique
  system temporary directory. Run from `frontend` with Playwright on Node's
  module search path (as with `scripts/smoke-workbench.mjs`). Use `--preview`
  after a build to verify that opening plain Markdown skips the terminal,
  editor, highlighting and diagram bundles. The script also checks relative
  image loading, repeated saves, external changes, draft recovery, creating
  a file and saving a copy. Writing checks cover table navigation, task marks,
  commands, paper changes, image resizing, regex replacement, history undo,
  asset references, narrow-pane layout, HTML and print cleanup.
- `node scripts/smoke-markdown.mjs --preview --benchmark` adds a warm-up
  and seven rounds of opening prose and code-heavy documents. It reports
  medians for the first heading's layout and final block attachment, plus
  the counts of initially mounted blocks and retained previews. These times
  cover a running browser with a mock file bridge. For desktop startup,
  measure from process launch or second-instance forwarding to the first
  document layout. The renderer emits `document-first-layout` and records
  `document-launch-layout` for a launch with file arguments.
- `frontend/scripts/smoke-documents.mjs --preview` checks the production document
  bundle, sidebar outline and saved reading positions, shared surface colors,
  large Markdown fallback, and typography controls in narrow and short windows.

The smoke tests use isolated Wails mocks. Check the Windows file and print
dialogs separately. After building `frontend/dist`, run
`./scripts/build.ps1 -DesktopOnly -Development` on Windows to embed that
bundle in `build/bin/gxShell-dev.exe`. The regular desktop build uses
`./scripts/build.ps1 -DesktopOnly` and writes `build/bin/gxShell.exe`.
