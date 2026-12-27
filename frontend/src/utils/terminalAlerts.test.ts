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

  it("respects keyword cooldown and reports each sustained burst going quiet once", () => {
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

  it("joins visible text through split CSI and OSC sequences without matching their payload", () => {
    const tracker = new TerminalAlertTracker({ keywordCooldownMs: 0 });
    const patterns = compileAlertPatterns("ERROR");
    const feed = (text: string, id = "a") => tracker.recordOutput(id, text, 0, patterns);
    for (const chunk of ["E", "\x1b", "[31", "mR", "\x1b]0;ERROR", "\x1b", "\\R", "\x1b[0m"]) {
      expect(feed(chunk)).toBeNull();
    }
    expect(feed("OR", "b")).toBeNull();
    expect(feed("OR: failed")).toEqual({ sessionId: "a", keyword: "ERROR", excerpt: "ERROR: failed" });
    expect(feed("more")).toBeNull();
    expect(feed("err")).toBeNull();
    expect(feed("or")).toMatchObject({ keyword: "ERROR" });
    expect(feed("ERR\r\n")).toBeNull();
    expect(feed("OR")).toBeNull();
  });

  it("bounds unfinished lines and drops partial matches on disconnect", () => {
    const tracker = new TerminalAlertTracker();
    const patterns = compileAlertPatterns("start.*end,ERROR");
    tracker.recordOutput("a", "start" + "x".repeat(50_000), 0, patterns);
    expect(tracker.recordOutput("a", "end ERR", 1, patterns)).toBeNull();
    tracker.prune(new Set());
    expect(tracker.recordOutput("a", "OR", 2, patterns)).toBeNull();
  });
});
