// Lightweight terminal output watcher for background long-command completion
// alerts and keyword/regex error detection.

// Strip common ANSI CSI/OSC escape sequences so regex checks match visible text.
const ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

export function stripAnsi(text: string): string {
  if (!text || !text.includes("\x1b")) return text;
  return text.replace(ANSI_RE, "");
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
      compiled.push({ label: part, regex: new RegExp(part, "i") });
    } catch {
      compiled.push({ label: part, regex: new RegExp(escapeRegex(part), "i") });
    }
  }
  return compiled;
}

type SessionTrackState = {
  firstActiveAt: number;
  lastOutputAt: number;
  lastKeywordAt: number;
  notifiedQuiet: boolean;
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
    this.minActiveMs = options?.minActiveMs ?? 8_000;
    this.quietMs = options?.quietMs ?? 3_000;
  }

  hasPending(): boolean {
    for (const state of this.states.values()) {
      if (!state.notifiedQuiet && state.firstActiveAt > 0) return true;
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
      state = { firstActiveAt: now, lastOutputAt: now, lastKeywordAt: 0, notifiedQuiet: false };
      this.states.set(sessionId, state);
    } else {
      if (state.notifiedQuiet || now - state.lastOutputAt > this.quietMs * 2) {
        state.firstActiveAt = now;
        state.notifiedQuiet = false;
      }
      state.lastOutputAt = now;
    }

    if (patterns.length === 0) return null;
    if (state.lastKeywordAt > 0 && now - state.lastKeywordAt < this.keywordCooldownMs) {
      return null;
    }

    const clean = stripAnsi(rawChunk);
    for (const { label, regex } of patterns) {
      const match = regex.exec(clean);
      if (!match) continue;
      state.lastKeywordAt = now;
      const idx = match.index;
      const start = Math.max(0, idx - 32);
      const end = Math.min(clean.length, idx + match[0].length + 64);
      const excerpt = clean.slice(start, end).replace(/[\r\n]+/g, " ").trim();
      return { sessionId, keyword: label, excerpt };
    }
    return null;
  }

  collectQuietSessions(now: number): string[] {
    const done: string[] = [];
    for (const [sessionId, state] of this.states.entries()) {
      if (state.notifiedQuiet) continue;
      const activeDuration = state.lastOutputAt - state.firstActiveAt;
      const quietDuration = now - state.lastOutputAt;
      if (activeDuration >= this.minActiveMs && quietDuration >= this.quietMs) {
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
