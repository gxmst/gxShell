import { types } from "../wailsjs/go/models";

export type Drawer = "monitor" | "sftp" | "documents" | "commands" | "tunnels" | "logs" | "containers" | "services" | "firewall" | "cron" | "websites" | "recordings" | "ai" | "settings";

export type SplitDirection = "horizontal" | "vertical" | "grid";

export type RunbookLaunch = {
  query?: string;
  sessionId?: string;
  inspectionId?: string;
  entry?: types.ChangeAuditEntry;
};

export type SplitPane = {
  left: string;
  right: string;
  direction: SplitDirection;
  ratio: number;
  bottom?: [string, string];
  rowRatio?: number;
};

export type MarkdownSource = "local" | "remote";

export type MarkdownOpenTarget =
  | { source: "local"; path: string; heading?: string }
  | { source: "remote"; sessionId: string; path: string; heading?: string };

export type RecentMarkdownItem = {
  id: string;
  source: MarkdownSource;
  path: string;
  title: string;
  openedAt: number;
  sessionId?: string;
  profileId?: string;
  runtimeId?: string;
  endpointId?: string;
  host?: string;
};

export type Tab = {
  id: string;
  /** First session ID, carried forward only by an explicit replacement. */
  workbenchId?: string;
  /** Backend runtime. A disconnected tab may share it with a new connection. */
  runtimeId?: string;
  connectionGeneration?: number;
  endpointId?: string;
  host?: string;
  port?: number;
  username?: string;
  connectedName?: string;
  connectedColor?: string;
  profileId: string;
  instanceId?: string;
  title: string;
  /** Workbench label including the stable terminal number. Never persisted. */
  displayTitle?: string;
  encoding?: string;
  state: string;
  unread?: boolean;
  pinned?: boolean;
  customTitle?: boolean;
  local?: boolean;
  error?: string;
  type?: 'ssh' | 'local' | 'markdown';
  filePath?: string;
  markdownSource?: MarkdownSource;
  editOnOpen?: boolean;
  documentMatch?: { line: number; text: string } | { heading: string };
  remotePath?: string;
  remoteSessionId?: string;
};

/**
 * The short-lived notification shown in the lower corner of the window.
 *
 * `tone` and the first three fields are intentionally kept compatible with
 * the original toast API.  The optional activity fields let the same event
 * be promoted to the Activity Center without forcing every existing caller
 * to change at once.
 */
export type ToastTone = "info" | "error" | "success" | "warning";

export type ActivitySeverity = ToastTone;

export type ActivityCategory =
  | "connection"
  | "transfer"
  | "automation"
  | "security"
  | "terminal"
  | "update"
  | "system"
  | "other";

export type ActivityAction = {
  id: string;
  label: string;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  /** Runtime-only callback. It is deliberately not persisted to disk. */
  onClick?: () => void;
};

export type Toast = {
  id: string;
  closing?: boolean;
  tone: ToastTone;
  text: string;
  title?: string;
  category?: ActivityCategory;
  scope?: string;
  scopeLabel?: string;
  actions?: ActivityAction[];
};

/** A durable, reviewable item in the Activity/Notification Center. */
export type ActivityRecord = {
  id: string;
  timestamp: number;
  text: string;
  title?: string;
  tone: ActivitySeverity;
  severity: ActivitySeverity;
  category: ActivityCategory;
  scope?: string;
  scopeLabel?: string;
  dedupeKey?: string;
  unread: boolean;
  /** Number of coalesced occurrences when a producer uses `dedupeKey`. */
  occurrences?: number;
  detail?: string;
  actions?: ActivityAction[];
  source?: string;
  metadata?: Record<string, string | number | boolean>;
};

export type NotifyOptions = {
  text: string;
  title?: string;
  tone?: ToastTone;
  /** Alias for tone for callers that use the activity vocabulary. */
  severity?: ActivitySeverity;
  category?: ActivityCategory;
  /** Stable scope identifier, for example a session/profile id. */
  scope?: string;
  /** Human-readable scope shown in the center, for example a server name. */
  scopeLabel?: string;
  /** Repeated events with the same key are coalesced in the history. */
  dedupeKey?: string;
  detail?: string;
  actions?: ActivityAction[];
  source?: string;
  metadata?: Record<string, string | number | boolean>;
  /** Keep this item in the durable activity history (default: true for the object API). */
  persist?: boolean;
  /** Show the short-lived toast (default: true). */
  toast?: boolean;
  /**
   * Whether this item should count towards the activity badge. Defaults to true
   * for error and warning tones and false otherwise, so the badge means "there
   * is something to deal with" rather than "something happened". Set it
   * explicitly for an informational item that still needs to be noticed.
   */
  attention?: boolean;
  /** Auto-dismiss delay for the short-lived toast. */
  durationMs?: number;
};

export type NotifyInput = string | NotifyOptions;

export type AutomationActivitySource = "ai" | "cli";
export type AutomationActivityPhase = "started" | "completed" | "failed" | "unverified" | "cancelled";

export type AutomationActivityEvent = {
  sessionId: string;
  runtimeId?: string;
  generation?: number;
  activityId: string;
  batchId?: string;
  batchSize?: number;
  source: AutomationActivitySource;
  phase: AutomationActivityPhase;
  tool?: string;
  command?: string;
  output?: string;
  error?: string;
  exitCode?: number;
  durationMs?: number;
  truncated?: boolean;
  riskTier?: string;
  riskLabel?: string;
  approval?: string;
};

export type AutomationActivityRecord = AutomationActivityEvent & {
  timestamp: number;
  title?: string;
};

export type AutomationIndicator = {
  source: AutomationActivitySource;
  phase: AutomationActivityPhase;
  running: number;
  updatedAt: number;
};

export type CliRiskSpan = {
  start: number;
  end: number;
  class: "tier-driver" | "amplifier" | "opaque" | "credential" | "network";
  note?: string;
};

export type CliApprovalEvent = {
  id: string;
  alias?: string;
  phase: "pending" | "approved" | "denied";
  command?: string;
  riskTier?: string;
  riskLabel?: string;
  strength?: "click";
  riskLines?: string[];
  spans?: CliRiskSpan[];
};

// One reviewable row in the approval panel. `text` is the raw command, path or
// description and `spans` index into it as UTF-8 byte offsets, so the panel can
// highlight the tokens that drove the risk tier. `detail` is the formatted
// explanation the native dialog used to show.
export type CliApprovalPanelItem = {
  id: string;
  kind: string;
  text: string;
  detail?: string;
  riskTier?: string;
  riskLabel?: string;
  riskLines?: string[];
  spans?: CliRiskSpan[];
  note?: string;
};

// Emitted as "cli:approval-panel". The item list is deliberately unbounded: the
// panel scrolls, so hiding commands would hide the ones worth judging.
export type CliApprovalPanelRequest = {
  id: string;
  source: string;
  server?: string;
  summary?: string;
  critical?: boolean;
  items: CliApprovalPanelItem[];
};

export type SecretRequest = {
  profile: types.Profile;
  mode: "connect" | "reconnect";
  sessionId?: string;
  instanceId?: string;
  preserveActiveTab?: boolean;
};

export type GlobalSearchResult = {
  type: string;
  title: string;
  subtitle: string;
  action: () => void;
};
