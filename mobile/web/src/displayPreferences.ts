type DisplayKey = "theme" | "lang" | "fontSize";

// A new loopback port has a new localStorage. The native store survives
// service restarts, while the browser preview can still use its own origin.
export function readDisplayPreference(key: DisplayKey): string | null {
  try {
    const native = window.AndroidBridge?.getDisplayPreference?.(key);
    if (native != null) return native;
  } catch { /* Older WebView bridge. */ }
  try { return localStorage.getItem("gxshell:mobile:" + key); }
  catch { return null; }
}

export function saveDisplayPreference(key: DisplayKey, value: string) {
  try { window.AndroidBridge?.setDisplayPreference?.(key, value); }
  catch { /* Fall back to this origin. */ }
  try { localStorage.setItem("gxshell:mobile:" + key, value); }
  catch { /* Preferences still apply in memory. */ }
}

export function savedFontSize() {
  const size = Number(readDisplayPreference("fontSize"));
  return Number.isInteger(size) && size >= 10 && size <= 20 ? size : 13;
}
