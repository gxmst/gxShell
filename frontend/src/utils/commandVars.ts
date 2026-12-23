// Command templates may contain placeholders in either syntax:
//   - `<name>` (legacy syntax)
//   - `{{name}}` or `{{name:default}}` (parameterized syntax with optional default)
//
// Built-in context variables `{{host}}`, `{{user}}`, `{{port}}`, `{{name}}`,
// and `{{cwd}}` resolve automatically from the target session when available;
// any remaining placeholders prompt the user in CommandVarsDialog.
//
// Names match letters, digits, underscore, dash, or dot so shell redirection
// (`cmd < file`, `2>&1`) and heredocs (`<<EOF`) are never mistaken for tokens.

export type CommandPlaceholder = {
  name: string;
  defaultValue?: string;
};

export type CommandContext = {
  host?: string;
  user?: string;
  port?: string;
  name?: string;
  cwd?: string;
};

const MUSTACHE_RE = /\{\{([A-Za-z0-9_.-]+)(?::([^}]*))?\}\}/g;
const ANGLE_RE = /<([A-Za-z0-9_.-]+)>/g;
const COMBINED_RE = /\{\{([A-Za-z0-9_.-]+)(?::([^}]*))?\}\}|<([A-Za-z0-9_.-]+)>/g;

const VARS_STORAGE_KEY = "gx:cmdVars:v1";
const MAX_REMEMBERED_VARS = 64;

const CONTEXT_KEYS = new Set(["host", "user", "port", "name", "cwd"]);

// resolveCommandContext substitutes built-in {{host}} / {{user}} / {{port}} /
// {{name}} / {{cwd}} tokens when the target session supplies a non-empty value.
// Tokens with no context value remain intact so the user is prompted instead.
export function resolveCommandContext(command: string, context?: CommandContext): string {
  if (!context) return command;
  return command.replace(MUSTACHE_RE, (whole, rawName: string, defaultVal?: string) => {
    const key = rawName.toLowerCase();
    if (!CONTEXT_KEYS.has(key)) return whole;
    const value = context[key as keyof CommandContext];
    if (value !== undefined && String(value).trim() !== "") {
      return String(value).replace(/[\r\n]+/g, " ");
    }
    return defaultVal !== undefined ? whole : whole;
  });
}

// extractPlaceholderSpecs returns unique placeholder descriptors in order of
// first appearance, preserving the first non-empty default value if provided.
export function extractPlaceholderSpecs(command: string): CommandPlaceholder[] {
  const indexByName = new Map<string, number>();
  const specs: CommandPlaceholder[] = [];
  COMBINED_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = COMBINED_RE.exec(command)) !== null) {
    const name = m[1] || m[3];
    const defaultValue = m[1] !== undefined ? m[2] : undefined;
    if (!name) continue;
    const existingIdx = indexByName.get(name);
    if (existingIdx !== undefined) {
      if (specs[existingIdx].defaultValue === undefined && defaultValue !== undefined) {
        specs[existingIdx].defaultValue = defaultValue;
      }
      continue;
    }
    indexByName.set(name, specs.length);
    specs.push(defaultValue !== undefined ? { name, defaultValue } : { name });
  }
  return specs;
}

// extractPlaceholders returns the unique placeholder names in order of first
// appearance. Returns an empty array when the command has none.
export function extractPlaceholders(command: string): string[] {
  return extractPlaceholderSpecs(command).map((spec) => spec.name);
}

// fillPlaceholders substitutes every <name>, {{name}}, and {{name:default}}
// with values[name] (falling back to the inline default when values[name] is
// missing or blank). CR/LF characters are stripped so a pasted multi-line value
// cannot silently inject extra shell commands.
export function fillPlaceholders(command: string, values: Record<string, string>): string {
  const sanitize = (raw: string) => raw.replace(/[\r\n]+/g, " ");
  const withMustache = command.replace(MUSTACHE_RE, (whole, name: string, defaultVal?: string) => {
    const provided = values[name];
    if (provided !== undefined && provided !== "") return sanitize(provided);
    if (defaultVal !== undefined && defaultVal !== "") return sanitize(defaultVal);
    return whole;
  });
  return withMustache.replace(ANGLE_RE, (whole, name: string) => {
    const provided = values[name];
    if (provided === undefined || provided === "") return whole;
    return sanitize(provided);
  });
}

export function loadRememberedVars(): Record<string, string> {
  try {
    const raw = localStorage.getItem(VARS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveRememberedVars(values: Record<string, string>): void {
  try {
    const merged = { ...loadRememberedVars() };
    for (const [k, v] of Object.entries(values)) {
      if (typeof v === "string" && v.trim() !== "") {
        delete merged[k];
        merged[k] = v;
      }
    }
    const entries = Object.entries(merged);
    const trimmed = entries.length > MAX_REMEMBERED_VARS
      ? Object.fromEntries(entries.slice(entries.length - MAX_REMEMBERED_VARS))
      : merged;
    localStorage.setItem(VARS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    /* ignore storage failures */
  }
}
