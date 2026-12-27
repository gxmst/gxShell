// Quiet output is only an observation. Shell completion is handled by xterm's
// OSC parser, which can also attach a scrollback marker to the exact line.
export const LONG_COMMAND_MS = 8_000;
const TAIL_LIMIT = 512;

// Keep the parsing state, never the payload of an unfinished control string.
// Chunk boundaries can occur anywhere, including between ESC and backslash.
class VisibleText {
  private mode: "text" | "escape" | "csi" | "string" | "end" = "text";

  read(text: string) {
    if (this.mode === "text" && !/[\x1b\x90-\x9f]/.test(text)) return text;
    let start = 0;
    let visible = "";
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (this.mode === "text") {
        if (c !== "\x1b" && !(c >= "\x90" && c <= "\x9f")) continue;
        visible += text.slice(start, i);
        if (c === "\x1b") this.mode = "escape";
        else if (c === "\x9b") this.mode = "csi";
        else if ("\x90\x98\x9d\x9e\x9f".includes(c)) this.mode = "string";
      } else if (c === "\x18" || c === "\x1a" || c === "\x9c") {
        this.mode = "text";
      } else if (this.mode === "string" || this.mode === "end") {
        if (c === "\x07" || (this.mode === "end" && c === "\\")) this.mode = "text";
        else this.mode = c === "\x1b" ? "end" : "string";
      } else if (c === "\x1b") {
        this.mode = "escape";
      } else if (this.mode === "escape") {
        if (c === "[") this.mode = "csi";
        else if ("]PX^_".includes(c)) this.mode = "string";
        else if (c >= "0" && c <= "~") this.mode = "text";
      } else if (c >= "@" && c <= "~") this.mode = "text";
      start = i + 1;
    }
    return visible + text.slice(start);
  }
}

export function stripAnsi(text: string): string {
  return new VisibleText().read(text);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function compileAlertPatterns(raw?: string): Array<{ label: string; regex: RegExp }> {
  if (!raw || !raw.trim()) return [];
  const parts = raw
    .split(/[,\r\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const compiled: Array<{ label: string; regex: RegExp }> = [];
  for (const part of parts) {
    try {
      compiled.push({ label: part, regex: new RegExp(part, "gi") });
    } catch {
      compiled.push({ label: part, regex: new RegExp(escapeRegex(part), "gi") });
    }
  }
  return compiled;
}

type SessionTrackState = {
  firstActiveAt: number;
  lastOutputAt: number;
  lastKeywordAt?: number;
  notifiedQuiet: boolean;
  visible: VisibleText;
  tail: string;
};

export type KeywordAlertMatch = {
  sessionId: string;
  keyword: string;
  excerpt: string;
};

export class TerminalAlertTracker {
  private states = new Map<string, SessionTrackState>();
  private readonly keywordCooldownMs: number;
  private readonly minActiveMs: number;
  private readonly quietMs: number;

  constructor(options?: { keywordCooldownMs?: number; minActiveMs?: number; quietMs?: number }) {
    this.keywordCooldownMs = options?.keywordCooldownMs ?? 15_000;
    this.minActiveMs = options?.minActiveMs ?? LONG_COMMAND_MS;
    this.quietMs = options?.quietMs ?? 3_000;
  }

  hasPending(): boolean {
    for (const state of this.states.values()) {
      if (!state.notifiedQuiet) return true;
    }
    return false;
  }

  recordOutput(
    sessionId: string,
    rawChunk: string,
    now: number,
    patterns: Array<{ label: string; regex: RegExp }>,
  ): KeywordAlertMatch | null {
    if (!sessionId || !rawChunk) return null;
    let state = this.states.get(sessionId);
    if (!state) {
      state = { firstActiveAt: now, lastOutputAt: now, notifiedQuiet: false, visible: new VisibleText(), tail: "" };
      this.states.set(sessionId, state);
    } else {
      if (state.notifiedQuiet || now - state.lastOutputAt > this.quietMs * 2) {
        state.firstActiveAt = now;
        state.notifiedQuiet = false;
      }
      state.lastOutputAt = now;
    }

    if (patterns.length === 0) {
      state.tail = "";
      return null;
    }
    const fresh = state.visible.read(rawChunk);
    if (!fresh) return null;
    const boundary = state.tail.length;
    const clean = state.tail + fresh;
    const tailStart = Math.max(clean.lastIndexOf("\r") + 1, clean.lastIndexOf("\n") + 1, clean.length - TAIL_LIMIT);
    state.tail = clean.slice(tailStart);
    if (state.lastKeywordAt !== undefined && now - state.lastKeywordAt < this.keywordCooldownMs) return null;
    for (const { label, regex: pattern } of patterns) {
      const regex = pattern.global ? pattern : new RegExp(pattern.source, pattern.flags + "g");
      regex.lastIndex = 0;
      let match = regex.exec(clean);
      while (match && (!match[0] || match.index + match[0].length <= boundary)) {
        regex.lastIndex = match.index + 1;
        match = regex.exec(clean);
      }
      regex.lastIndex = 0;
      if (!match) continue;
      state.lastKeywordAt = now;
      const idx = match.index;
      state.tail = clean.slice(Math.max(tailStart, idx + match[0].length));
      const start = Math.max(0, idx - 32);
      const end = Math.min(clean.length, idx + match[0].length + 64);
      const excerpt = clean.slice(start, end).replace(/[\r\n]+/g, " ").trim();
      return { sessionId, keyword: label, excerpt };
    }
    return null;
  }

  collectQuietSessions(now: number, watched: readonly string[] = []): string[] {
    const done: string[] = [];
    for (const [sessionId, state] of this.states.entries()) {
      if (state.notifiedQuiet) continue;
      const activeDuration = state.lastOutputAt - state.firstActiveAt;
      const quietDuration = now - state.lastOutputAt;
      if ((activeDuration >= this.minActiveMs || watched.includes(sessionId)) && quietDuration >= this.quietMs) {
        state.notifiedQuiet = true;
        done.push(sessionId);
      }
    }
    return done;
  }

  clear(sessionId: string): void {
    this.states.delete(sessionId);
  }

  prune(connectedSessionIds: Set<string>): void {
    for (const id of this.states.keys()) {
      if (!connectedSessionIds.has(id)) {
        this.states.delete(id);
      }
    }
  }
}
