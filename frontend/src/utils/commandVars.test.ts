import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  extractPlaceholders,
  extractPlaceholderSpecs,
  fillPlaceholders,
  loadRememberedVars,
  usesCommandDirectory,
  saveRememberedVars,
} from "./commandVars";

describe("commandVars", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => { store.clear(); },
    });
  });

  it("extracts legacy <name> and parameterized {{name:default}} specs in order", () => {
    const cmd = "journalctl -u {{service:nginx}} -n {{lines:100}} | grep <pattern> && echo {{service}}";
    expect(extractPlaceholderSpecs(cmd)).toEqual([
      { name: "service", defaultValue: "nginx" },
      { name: "lines", defaultValue: "100" },
      { name: "pattern" },
    ]);
    expect(extractPlaceholders(cmd)).toEqual(["service", "lines", "pattern"]);
  });

  it("ignores shell redirections and heredocs", () => {
    expect(extractPlaceholders("cat <<EOF > out.txt 2>&1 && cmd < file")).toEqual([]);
  });

  it("prompts only for unresolved variables and expands the original template once", () => {
    const cmd = "echo {{host}} {{user}} {{port}} {{cwd}} {{service:nginx}}";
    const context = { host: "10.0.0.1", user: "root", port: "22", cwd: "/var/{{host}}/<service>" };
    expect(extractPlaceholderSpecs(cmd, "all", context)).toEqual([{ name: "service", defaultValue: "nginx" }]);
    expect(fillPlaceholders(cmd, { service: "api" }, context)).toBe("echo 10.0.0.1 root 22 /var/{{host}}/<service> api");
    expect(fillPlaceholders("cd {{cwd}}", {}, {})).toBe("cd {{cwd}}");
    expect(fillPlaceholders("cd {{cwd}}", { cwd: "/var" }, {})).toBe("cd /var");
    expect(usesCommandDirectory("cd {{CWD:/tmp}}")).toBe(true);
    expect(usesCommandDirectory("cd <cwd>")).toBe(false);
    expect(fillPlaceholders("echo <cwd> {{cwd:/default}}", { cwd: "/shared" }, {}, "batch")).toBe("echo /shared /default");
  });

  it("fills placeholders using provided value, inline default, and strips newlines", () => {
    const cmd = "tail -n {{lines:50}} {{file}} && echo <tag>";
    expect(fillPlaceholders(cmd, { file: "/var/log/a\nb.log", tag: "ok" }))
      .toBe("tail -n 50 /var/log/a b.log && echo ok");
    expect(fillPlaceholders(cmd, { lines: "200", file: "/tmp/x" }))
      .toBe("tail -n 200 /tmp/x && echo <tag>");
  });

  it("remembers and trims variable values in localStorage", () => {
    saveRememberedVars({ service: "caddy", lines: "200" });
    expect(loadRememberedVars()).toEqual({ service: "caddy", lines: "200" });
  });
});
