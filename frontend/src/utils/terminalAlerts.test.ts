import { describe, expect, it } from "vitest";
import { compileAlertPatterns, stripAnsi, TerminalAlertTracker } from "./terminalAlerts";

describe("terminalAlerts", () => {
  it("strips ANSI color codes before matching", () => {
    expect(stripAnsi("\x1b[31mERROR\x1b[0m: boom")).toBe("ERROR: boom");
  });

  it("compiles invalid regex safely as literal fallback", () => {
    const patterns = compileAlertPatterns("ERROR, [unclosed");
    expect(patterns).toHaveLength(2);
    expect(patterns[0].regex.test("fatal error")).toBe(true);
    expect(patterns[1].regex.test("found [unclosed token")).toBe(true);
  });

  it("respects keyword cooldown and detects long-command quiet completion", () => {
    const tracker = new TerminalAlertTracker({ keywordCooldownMs: 10_000, minActiveMs: 5_000, quietMs: 2_000 });
    const patterns = compileAlertPatterns("ERROR");

    const first = tracker.recordOutput("s1", "step 1\x1b[31m ERROR\x1b[0m failed", 1_000, patterns);
    expect(first?.keyword).toBe("ERROR");

    // Within cooldown: no duplicate alert.
    const dup = tracker.recordOutput("s1", "ERROR again", 4_000, patterns);
    expect(dup).toBeNull();

    // Sustained output for 6s.
    tracker.recordOutput("s1", "still building", 7_000, patterns);
    expect(tracker.collectQuietSessions(8_500)).toEqual([]);
    expect(tracker.collectQuietSessions(9_500)).toEqual(["s1"]);
    // Fires only once per burst.
    expect(tracker.collectQuietSessions(12_000)).toEqual([]);
  });
});
