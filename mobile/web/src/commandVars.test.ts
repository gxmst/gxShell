import { describe, expect, it } from "vitest";
import { extractCommandVars, isDestructiveCommand, substituteCommandVars } from "./commandVars";

describe("mobile commandVars", () => {
  it("extracts curly and angle variables without builtins", () => {
    const vars = extractCommandVars("ssh {{user}}@{{host}} -p {{port:22}} && journalctl -u <service> -n {{lines:100}}");
    expect(vars).toEqual([
      { name: "lines", defaultValue: "100" },
      { name: "service", defaultValue: "" },
    ]);
  });

  it("substitutes variables and builtins", () => {
    const out = substituteCommandVars(
      "curl http://{{host}}:{{port:8080}}/{{path}}",
      { path: "health" },
      { host: "10.0.0.1" },
    );
    expect(out).toBe("curl http://10.0.0.1:8080/health");
  });

  it("flags destructive commands", () => {
    expect(isDestructiveCommand("rm -rf /var/log/app")).toBe(true);
    expect(isDestructiveCommand("systemctl stop sshd")).toBe(true);
    expect(isDestructiveCommand("docker system prune -f")).toBe(true);
    expect(isDestructiveCommand("df -h")).toBe(false);
  });

  it("asks for unavailable context and substitutes each token only once", () => {
    expect(extractCommandVars("{{user}} {{host}} {{cwd}}", { host: "demo" })).toEqual([
      { name: "user", defaultValue: "" }, { name: "cwd", defaultValue: "" },
    ]);
    expect(substituteCommandVars("{{arg}} <user> {{cwd}}", { arg: "<user>\ntext" }, { user: "ops" }))
      .toBe("<user> text ops {{cwd}}");
  });
});
