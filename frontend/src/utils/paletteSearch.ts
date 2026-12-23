export type PaletteMode = "all" | "commands" | "sessions" | "connections";

export type PaletteResultLike = {
  type: string;
  title: string;
  subtitle?: string;
  keywords?: string;
  /** Search structured metadata separately so fuzzy matches stay within one field. */
  searchFields?: readonly string[];
  category?: string;
  scope?: string;
  defaultShortcuts?: readonly string[];
  mode?: PaletteMode;
  mruKey?: string;
  action: () => void;
};

export type PaletteMatch = {
  result: PaletteResultLike;
  score: number;
  highlights: number[];
  mruRank: number;
  group: string;
};

export type ParsedPaletteQuery = {
  mode: PaletteMode;
  query: string;
};

const MRU_STORAGE_KEY = "gxshell.command-palette.mru.v1";
const MAX_MRU_ENTRIES = 32;

export type ParsedQuickConnectTarget = {
  username: string;
  host: string;
  port: number;
};

/**
 * Parses direct SSH shorthand typed into the Command Palette (`user@host` or
 * `user@host:port`, including bracketed IPv6 `user@[::1]:2222`).
 */
export function parseQuickConnectTarget(raw: string): ParsedQuickConnectTarget | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return null;
  const username = trimmed.slice(0, at);
  if (!/^[A-Za-z0-9._-]+$/.test(username)) return null;
  const rest = trimmed.slice(at + 1);
  let host = "";
  let port = 22;
  if (rest.startsWith("[")) {
    const end = rest.indexOf("]");
    if (end <= 1) return null;
    host = rest.slice(1, end);
    const tail = rest.slice(end + 1);
    if (tail.startsWith(":")) {
      const parsedPort = Number(tail.slice(1));
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return null;
      port = parsedPort;
    } else if (tail !== "") {
      return null;
    }
  } else {
    if (rest.indexOf(":") !== rest.lastIndexOf(":")) return null;
    const colon = rest.lastIndexOf(":");
    if (colon > 0) {
      const parsedPort = Number(rest.slice(colon + 1));
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return null;
      host = rest.slice(0, colon);
      port = parsedPort;
    } else {
      host = rest;
    }
  }
  if (!host || !/^[A-Za-z0-9._:-]+$/.test(host) || !/[A-Za-z0-9]/.test(host)) return null;
  return { username, host, port };
}

export function parsePaletteQuery(raw: string): ParsedPaletteQuery {
  const trimmed = raw.trimStart();
  const prefix = trimmed[0];
  if (prefix === ">") return { mode: "commands", query: trimmed.slice(1).trimStart() };
  if (prefix === "@") return { mode: "sessions", query: trimmed.slice(1).trimStart() };
  if (prefix === "#") return { mode: "connections", query: trimmed.slice(1).trimStart() };
  return { mode: "all", query: trimmed };
}

function modeForResult(result: PaletteResultLike): PaletteMode {
  if (result.mode) return result.mode;
  const type = result.type.toLowerCase();
  if (type === "command" || type === "cmd" || type === "action") return "commands";
  if (type === "terminal" || type === "session") return "sessions";
  if (type === "server" || type === "profile" || type === "connection") return "connections";
  return "all";
}

function groupForResult(result: PaletteResultLike): string {
  if (result.category?.trim()) return result.category.trim();
  const mode = modeForResult(result);
  if (mode === "commands") return "Commands";
  if (mode === "sessions") return "Sessions";
  if (mode === "connections") return "Connections";
  return result.type || "Other";
}

// Index UTF-16 strings once per palette, keeping code-point offsets for the
// renderer (e.g. a server name starting with an emoji).
function indexResult(result: PaletteResultLike, recent: readonly string[]) {
  const key = `${result.type}:${result.title}`;
  const metadata = result.searchFields ?? [result.subtitle, result.keywords];
  const fields = [result.title, ...metadata, result.category]
    .map(value => value?.toLocaleLowerCase() || "");
  return {
    result, fields, mode: modeForResult(result), group: groupForResult(result),
    mruRank: recent.indexOf(result.mruKey || key),
  };
}

type IndexedResult = ReturnType<typeof indexResult>;

function subsequenceScore(label: string, queryChars: string[], highlights?: number[]): number {
  if (label.length < queryChars.length) return 0;
  let cursor = 0;
  let boundaryBonus = 0;
  for (const queryChar of queryChars) {
    const index = label.indexOf(queryChar, cursor);
    if (index === -1) return 0;
    if (!cursor || " -_/".includes(label[index - 1])) boundaryBonus += 0.05;
    highlights?.push(index);
    cursor = index + queryChar.length;
  }
  return 0.35 + (queryChars.length / label.length) * 0.35 + boundaryBonus;
}

function scoreResult(entry: IndexedResult, query: string, chars: string[]): PaletteMatch | null {
  const { result, fields, group, mruRank } = entry;
  const highlights: number[] = [];
  if (!query) return { result, group, mruRank, score: 0, highlights };
  const title = fields[0];
  const start = title.indexOf(query);
  let substring = start >= 0;
  const titleFuzzy = subsequenceScore(title, chars, highlights);
  let best = titleFuzzy;
  for (let i = 1; i < fields.length; i++) {
    const field = fields[i];
    if (!field) continue;
    if (!substring && field.includes(query)) substring = true;
    best = Math.max(best, subsequenceScore(field, chars));
  }
  if (!best) return null;
  if (!titleFuzzy || start >= 0) highlights.length = 0;
  if (start >= 0) {
    let offset = start;
    for (const char of chars) {
      highlights.push(offset);
      offset += char.length;
    }
  }
  if (highlights.length && /[\uD800-\uDBFF]/.test(title)) {
    for (let i = 0; i < highlights.length; i++) {
      highlights[i] = Array.from(title.slice(0, highlights[i])).length;
    }
  }
  const titleScore = start >= 0 ? 1.2 + query.length / title.length : titleFuzzy;
  return { result, group, mruRank, highlights, score: titleScore + (substring ? 0.25 : 0) + best * 0.15 };
}

export function matchPaletteResult(
  result: PaletteResultLike,
  rawQuery: string,
  mru: readonly string[] = readPaletteMru(),
): PaletteMatch | null {
  const [match] = createPaletteIndex([result], mru)(rawQuery);
  return match ?? null;
}

export function createPaletteIndex(results: readonly PaletteResultLike[], recent: readonly string[] = readPaletteMru()) {
  const entries = results.map(result => indexResult(result, recent));
  return (rawQuery: string): PaletteMatch[] => {
    const parsed = parsePaletteQuery(rawQuery);
    const query = parsed.query.trim().toLocaleLowerCase();
    const chars = Array.from(query);
    const matches: PaletteMatch[] = [];
    for (const entry of entries) {
      if (parsed.mode !== "all" && entry.mode !== parsed.mode) continue;
      const match = scoreResult(entry, query, chars);
      if (match) matches.push(match);
    }
    // Stable sort preserves favourites and curated actions after recent items.
    return matches.sort(query
      ? (a, b) => b.score - a.score || a.result.title.localeCompare(b.result.title)
      : (a, b) => (a.mruRank < 0 ? recent.length : a.mruRank) - (b.mruRank < 0 ? recent.length : b.mruRank));
  };
}

export function searchPaletteResults(results: readonly PaletteResultLike[], rawQuery: string): PaletteMatch[] {
  return createPaletteIndex(results)(rawQuery);
}

export function readPaletteMru(storage: Storage | undefined = typeof window === "undefined" ? undefined : window.localStorage): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(MRU_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, MAX_MRU_ENTRIES) : [];
  } catch {
    return [];
  }
}

export function rememberPaletteResult(result: PaletteResultLike, storage: Storage | undefined = typeof window === "undefined" ? undefined : window.localStorage): void {
  if (!storage) return;
  const key = result.mruKey || `${result.type}:${result.title}`;
  const next = [key, ...readPaletteMru(storage).filter((item) => item !== key)].slice(0, MAX_MRU_ENTRIES);
  try {
    storage.setItem(MRU_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage can be disabled in hardened WebViews; MRU is an enhancement.
  }
}

export function clearPaletteMru(storage: Storage | undefined = typeof window === "undefined" ? undefined : window.localStorage): void {
  try { storage?.removeItem(MRU_STORAGE_KEY); } catch { /* optional persistence */ }
}
