declare global {
  interface Window {
    AndroidBridge?: {
      saveExportFile?: (requestId: string, filename: string, content: string) => void;
      setLightTheme?: (light: boolean) => void;
    };
    onGxExportResult?: (requestId: string, status: ExportStatus) => void;
    onGxBack?: () => boolean;
  }
}

export type ExportStatus = "saved" | "cancelled" | "busy" | "failed" | "requested";

export async function saveExportFile(filename: string, content: string): Promise<ExportStatus> {
  const bridge = window.AndroidBridge;
  if (!bridge?.saveExportFile) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    return "requested";
  }
  if (window.onGxExportResult) return "busy";
  const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
  try {
    return await new Promise<ExportStatus>((resolve) => {
      window.onGxExportResult = (requestId, status) => {
        if (requestId === id) resolve(status);
      };
      bridge.saveExportFile!(id, filename, content);
    });
  } finally {
    delete window.onGxExportResult;
  }
}

export interface Profile {
  id: string;
  name: string;
  group: string;
  host: string;
  port: number;
  username: string;
  authType: "password" | "privateKey" | "agent";
  proxyJumpId?: string;
  description?: string;
  tags?: string[];
  favorite: boolean;
  color?: string;
  hasPassword: boolean;
  hasPassphrase: boolean;
  hasPrivateKey: boolean;
  lastConnectedAt?: string;
}

export interface ProfilePayload {
  name: string;
  group: string;
  host: string;
  port: number;
  username: string;
  authType: "password" | "privateKey" | "agent";
  password?: string;
  privateKeyPassphrase?: string;
  privateKeyContent?: string;
  proxyJumpId?: string;
  description?: string;
  favorite: boolean;
  color?: string;
  clearPassword?: boolean;
  clearPassphrase?: boolean;
  clearPrivateKey?: boolean;
}

export interface QuickConnectPayload {
  name?: string;
  host: string;
  port: number;
  username: string;
  authType: "password" | "privateKey";
  password?: string;
  passphrase?: string;
  privateKeyContent?: string;
  cols?: number;
  rows?: number;
}

export interface CommandTemplate {
  id: string;
  name: string;
  command: string;
  category: string;
  description?: string;
}

export interface SessionInfo {
  id: string;
  profileId: string;
  generation?: number;
  name: string;
  state: string;
  error?: string;
  cols: number;
  rows: number;
  startedAt: string;
}

export interface ProcessInfo {
  user: string;
  pid: string;
  cpu: number;
  memory: number;
  command: string;
}

export interface Metrics {
  sessionId: string;
  online: boolean;
  host: string;
  os?: string;
  uptime: string;
  loadAverage: string;
  cpuCount?: number;
  cpuPercent: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  memoryPercent: number;
  diskUsed: string;
  diskTotal: string;
  diskPercent: number;
  networkRxPerSec: number;
  networkTxPerSec: number;
  latencyMs: number;
  topProcesses: ProcessInfo[];
  error?: string;
}

export interface ContainerInfo {
  id: string;
  names: string[];
  image: string;
  state: string;
  status: string;
  ports: string;
}

export interface ServiceInfo {
  name: string;
  description: string;
  loadState: string;
  activeState: string;
  subState: string;
  enabled: string;
  cpuPercent: number;
  memoryBytes: number;
  resourceStats: boolean;
}

export interface RemoteFile {
  name: string;
  path: string;
  size: number;
  isDir: boolean;
  isLink: boolean;
  linkTarget?: string;
  mode: string;
  modTime: string;
  permissions: string;
}

export interface KnownHostEntry {
  hosts: string;
  keyType: string;
  fingerprint: string;
}

export interface BackupPreview {
  token: string;
  createdAt: string;
  profiles: number;
  commands: number;
  skipped: number;
  privateKeys: number;
  knownHosts: number;
  warnings?: string[];
  changes?: { kind: string; name: string; action: string }[];
}

export interface BackupApplyResult {
  profilesAdded: number;
  commandsAdded: number;
  skipped: number;
  privateKeys: number;
  knownHosts: number;
  warnings?: string[];
}

export interface PendingPrompt {
  id: string;
  kind: "hostkey" | "hostkey_changed" | "keyboard_interactive";
  sessionId?: string;
  host?: string;
  fingerprint?: string;
  oldFingerprint?: string;
  name?: string;
  instruction?: string;
  questions?: string[];
  echos?: boolean[];
  createdAt: string;
}

export class MobileApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export function sessionKey(session: SessionInfo): string {
  return session.id + ":" + (session.generation ?? session.startedAt);
}

export function isContainerSession(session: SessionInfo): boolean {
  return session.id.startsWith("exec-");
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    throw new MobileApiError(res.status, data?.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  listProfiles: () => request<Profile[]>("/api/profiles"),
  createProfile: (payload: ProfilePayload) =>
    request<Profile>("/api/profiles", { method: "POST", body: JSON.stringify(payload) }),
  updateProfile: (id: string, payload: ProfilePayload) =>
    request<Profile>(`/api/profiles/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteProfile: (id: string) =>
    request<{ deleted: boolean }>(`/api/profiles/${encodeURIComponent(id)}`, { method: "DELETE" }),

  listCommands: () => request<CommandTemplate[]>("/api/commands"),
  saveCommand: (cmd: Partial<CommandTemplate>) =>
    request<CommandTemplate>("/api/commands", { method: "POST", body: JSON.stringify(cmd) }),
  deleteCommand: (id: string) =>
    request<{ deleted: boolean }>(`/api/commands/${encodeURIComponent(id)}`, { method: "DELETE" }),

  previewBackup: (file: File, passphrase: string, policy: "keep" | "copy") => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("passphrase", passphrase);
    fd.append("policy", policy);
    return request<BackupPreview>("/api/backup/preview", { method: "POST", body: fd });
  },
  applyBackup: (token: string) =>
    request<BackupApplyResult>("/api/backup/apply", { method: "POST", body: JSON.stringify({ token }) }),
  exportBackup: (passphrase: string, includeSecrets: boolean, includePrivateKeys: boolean) =>
    request<{ filename: string; data: string; warnings?: string[] }>("/api/backup/export", {
      method: "POST",
      body: JSON.stringify({ passphrase, includeSecrets, includePrivateKeys }),
    }),

  listKnownHosts: () => request<KnownHostEntry[]>("/api/known-hosts"),
  removeKnownHost: (hosts: string, fingerprint: string) =>
    request<{ deleted: boolean }>("/api/known-hosts", {
      method: "DELETE",
      body: JSON.stringify({ hosts, fingerprint }),
    }),

  listSessions: () => request<SessionInfo[]>("/api/sessions"),
  connect: (body: { profileId: string; password?: string; passphrase?: string; cols?: number; rows?: number }) =>
    request<SessionInfo>("/api/sessions/connect", { method: "POST", body: JSON.stringify(body) }),
  quickConnect: (body: QuickConnectPayload) =>
    request<SessionInfo>("/api/sessions/quick-connect", { method: "POST", body: JSON.stringify(body) }),
  disconnect: (id: string) =>
    request<{ disconnected: boolean }>(`/api/sessions/${encodeURIComponent(id)}/disconnect`, { method: "POST" }),
  writeSession: (id: string, data: string) =>
    request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/write`, {
      method: "POST",
      body: JSON.stringify({ data }),
    }),
  getMetrics: (id: string) => request<Metrics>(`/api/sessions/${encodeURIComponent(id)}/metrics`),

  sftpList: (id: string, path: string) =>
    request<{ path: string; files: RemoteFile[] }>(
      `/api/sessions/${encodeURIComponent(id)}/sftp/list?path=${encodeURIComponent(path)}`,
    ),
  sftpRead: (id: string, path: string) =>
    request<{ path: string; content: string; size: number; binary: boolean; version: string }>(
      `/api/sessions/${encodeURIComponent(id)}/sftp/read?path=${encodeURIComponent(path)}`,
    ),
  sftpWrite: (id: string, path: string, content: string, createBackup: boolean, expectedVersion: string) =>
    request<{ ok: boolean; backupPath?: string; version: string }>(
      `/api/sessions/${encodeURIComponent(id)}/sftp/write`,
      { method: "POST", body: JSON.stringify({ path, content, createBackup, expectedVersion }) },
    ),
  sftpMkdir: (id: string, path: string) =>
    request<{ ok: boolean }>(
      `/api/sessions/${encodeURIComponent(id)}/sftp/mkdir`,
      { method: "POST", body: JSON.stringify({ path }) },
    ),
  sftpDelete: (id: string, path: string) =>
    request<{ deleted: boolean }>(
      `/api/sessions/${encodeURIComponent(id)}/sftp?path=${encodeURIComponent(path)}`,
      { method: "DELETE" },
    ),

  listDocker: (id: string, all: boolean) =>
    request<ContainerInfo[]>(`/api/sessions/${encodeURIComponent(id)}/docker?all=${all ? "1" : "0"}`),
  dockerTerminal: (id: string, cid: string, name: string) =>
    request<SessionInfo>(`/api/sessions/${encodeURIComponent(id)}/docker/${encodeURIComponent(cid)}/exec?name=${encodeURIComponent(name)}`, { method: "POST" }),
  dockerAction: (id: string, cid: string, action: "start" | "stop" | "restart") =>
    request<{ ok: boolean }>(
      `/api/sessions/${encodeURIComponent(id)}/docker/${encodeURIComponent(cid)}/${action}`,
      { method: "POST" },
    ),
  dockerLogs: (id: string, cid: string, tail = 150) =>
    request<{ logs: string }>(
      `/api/sessions/${encodeURIComponent(id)}/docker/${encodeURIComponent(cid)}/logs?tail=${tail}`,
    ),

  listServices: (id: string) =>
    request<ServiceInfo[]>(`/api/sessions/${encodeURIComponent(id)}/services`),
  serviceAction: (id: string, unit: string, action: "start" | "stop" | "restart" | "reload", force = false) =>
    request<{ verified: boolean; activeState: string; verification?: string }>(
      `/api/sessions/${encodeURIComponent(id)}/services/${encodeURIComponent(unit)}/${action}${force ? "?force=1" : ""}`,
      { method: "POST" },
    ),
  serviceLogs: (id: string, unit: string, lines = 150) =>
    request<{ logs: string }>(
      `/api/sessions/${encodeURIComponent(id)}/services/${encodeURIComponent(unit)}/logs?lines=${lines}`,
    ),

  listPrompts: () => request<PendingPrompt[]>("/api/prompts"),
  resolvePrompt: (id: string, approved: boolean, answers?: string[]) =>
    request<{ ok: boolean }>(`/api/prompts/${encodeURIComponent(id)}`, {
      method: "POST",
      body: JSON.stringify({ approved, answers }),
    }),
};

type WSHandler = (type: string, data: any) => void;

export class MobileWSClient {
  private ws: WebSocket | null = null;
  private retryTimer: number | null = null;
  private handlers = new Set<WSHandler>();
  private subscribedSessions = new Set<string>();

  subscribe(handler: WSHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  connect(): void {
    if (this.ws) return;
    this.clearRetry();
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.emit("mobile:online");
      for (const sid of this.subscribedSessions) {
        ws.send(JSON.stringify({ type: "terminal:subscribe", sessionId: sid }));
      }
    };
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch { return; }
      if (message?.type) this.emit(message.type, message.data);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.emit("mobile:offline");
      this.retryTimer = window.setTimeout(() => this.connect(), 1500);
    };
  }

  private emit(type: string, data?: unknown) {
    for (const handler of this.handlers) handler(type, data);
  }

  private clearRetry() {
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  subscribeSession(sessionId: string): void {
    if (!sessionId || this.subscribedSessions.has(sessionId)) return;
    this.subscribedSessions.add(sessionId);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "terminal:subscribe", sessionId }));
    }
  }

  unsubscribeSession(sessionId: string): void {
    if (!sessionId) return;
    this.subscribedSessions.delete(sessionId);
  }

  sendInput(sessionId: string, data: string): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type: "terminal:input", sessionId, data }));
    return true;
  }

  sendResize(sessionId: string, cols: number, rows: number): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "terminal:resize", sessionId, cols, rows }));
    }
  }

  close(): void {
    this.clearRetry();
    const socket = this.ws;
    this.ws = null;
    socket?.close();
  }
}
