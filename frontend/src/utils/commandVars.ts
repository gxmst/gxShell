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

const COMBINED_RE = /\{\{([A-Za-z0-9_.-]+)(?::([^}]*))?\}\}|<([A-Za-z0-9_.-]+)>/g;

const VARS_STORAGE_KEY = "gx:cmdVars:v1";
const MAX_REMEMBERED_VARS = 64;

const CONTEXT_KEYS = new Set(["host", "user", "port", "name", "cwd"]);

export function contextValue(context: CommandContext | undefined, name: string): string | undefined {
  const key = name.toLowerCase();
  if (!CONTEXT_KEYS.has(key)) return;
  const value = context?.[key as keyof CommandContext];
  return value?.trim() ? value.replace(/[\r\n]+/g, " ") : undefined;
}

export function usesCommandDirectory(command: string): boolean {
  return extractPlaceholderSpecs(command, "context").some(spec => spec.name === "cwd");
}

// extractPlaceholderSpecs returns unique placeholder descriptors in order of
// first appearance, preserving the first non-empty default value if provided.
export function extractPlaceholderSpecs(command: string, scope: "all" | "context" | "shared" = "all", resolved?: CommandContext): CommandPlaceholder[] {
  const indexByName = new Map<string, number>();
  const specs: CommandPlaceholder[] = [];
  COMBINED_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = COMBINED_RE.exec(command)) !== null) {
    const rawName = m[1] || m[3];
    const name = scope === "context" ? rawName.toLowerCase() : rawName;
    const defaultValue = m[1] !== undefined ? m[2] : undefined;
    if (!name) continue;
    const contextual = !!m[1] && CONTEXT_KEYS.has(name.toLowerCase());
    if (contextual && contextValue(resolved, name) !== undefined) continue;
    if (scope !== "all" && (scope === "context") !== contextual) continue;
    const existingIdx = indexByName.get(name);
    if (existingIdx !== undefined) {
      if (scope === "context") {
        // A missing value needs an input if any occurrence has no fallback.
        if (!defaultValue) delete specs[existingIdx].defaultValue;
        continue;
      }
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
export function fillPlaceholders(command: string, values: Record<string, string>, context?: CommandContext, mode: "single" | "batch" = "single"): string {
  const sanitize = (raw: string) => raw.replace(/[\r\n]+/g, " ");
  // Resolve once so a directory or a user value that looks like another
  // placeholder is preserved literally. Legacy <name> is always user input.
  return command.replace(COMBINED_RE, (whole, builtin: string | undefined, defaultVal: string | undefined, legacy: string) => {
    const name = builtin || legacy;
    if (context && builtin && CONTEXT_KEYS.has(builtin.toLowerCase())) {
      const resolved = contextValue(context, builtin);
      if (resolved !== undefined) return resolved;
      // A batch has per-terminal overrides. A shared <host> must never
      // supply a missing {{host}} on some other terminal.
      if (mode === "batch") return defaultVal ? sanitize(defaultVal) : whole;
    }
    const provided = Object.hasOwn(values, name) && values[name];
    return provided ? sanitize(provided) : defaultVal ? sanitize(defaultVal) : whole;
  });
}

export function initialCommandValues(specs: CommandPlaceholder[]): Record<string, string> {
  const saved = loadRememberedVars();
  return Object.fromEntries(specs.map(({ name, defaultValue }) => [name, (Object.hasOwn(saved, name) && saved[name]) || defaultValue || ""]));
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
