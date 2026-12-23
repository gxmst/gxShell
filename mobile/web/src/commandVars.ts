export interface CommandVar {
  name: string;
  defaultValue: string;
}

const BUILTIN_VARS = new Set(["host", "user", "port", "name", "cwd"]);
type Context = { host?: string; user?: string; port?: number; name?: string; cwd?: string };

function contextValue(name: string, context: Context) {
  const key = name.toLowerCase();
  return BUILTIN_VARS.has(key) ? context[key as keyof Context] : undefined;
}

export function extractCommandVars(command: string, context?: Context): CommandVar[] {
  const seen = new Map<string, string>();
  const resolved = (name: string) => context ? !!contextValue(name, context) : BUILTIN_VARS.has(name.toLowerCase());
  const curly = /\{\{\s*([a-zA-Z0-9_.-]+)(?::([^}]*))?\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = curly.exec(command)) !== null) {
    const name = m[1];
    if (!resolved(name) && !seen.has(name)) {
      seen.set(name, m[2] ?? "");
    }
  }
  const angle = /<([a-zA-Z][a-zA-Z0-9_.-]{0,31})>/g;
  while ((m = angle.exec(command)) !== null) {
    const name = m[1];
    if (!resolved(name) && !seen.has(name)) {
      seen.set(name, "");
    }
  }
  return Array.from(seen.entries()).map(([name, defaultValue]) => ({ name, defaultValue }));
}

export function substituteCommandVars(
  command: string,
  values: Record<string, string>,
  context: Context = {},
): string {
  // Resolve in one pass. A value containing literal angle brackets is data.
  const token = /\{\{\s*([a-zA-Z0-9_.-]+)(?::([^}]*))?\s*\}\}|<([a-zA-Z][a-zA-Z0-9_.-]{0,31})>/g;
  return command.replace(token, (full, curly, fallback, angle) => {
    const name = curly || angle;
    const supplied = Object.prototype.hasOwnProperty.call(values, name) && values[name];
    const value = contextValue(name, context) || supplied || fallback || full;
    return String(value).replace(/[\r\n]+/g, " ");
  });
}

const DESTRUCTIVE_RE =
  /\b(rm\s+-[a-z]*r[a-z]*|rm\s+--recursive|mkfs|dd\s+if=|shutdown|reboot|poweroff|halt|init\s+0|iptables\s+-F|ufw\s+reset|systemctl\s+(stop|disable|mask)|docker\s+(rm|rmi|stop|kill|system\s+prune)|DROP\s+(DATABASE|TABLE)|TRUNCATE\s+TABLE|chmod\s+-R\s+777|killall|pkill\s+-9)\b/i;

export function isDestructiveCommand(command: string): boolean {
  return DESTRUCTIVE_RE.test(command);
}
