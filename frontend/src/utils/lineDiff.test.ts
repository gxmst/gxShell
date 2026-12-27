import { describe, expect, it } from "vitest";
import { collapseDiffContext, computeLineDiff } from "./lineDiff";

describe("lineDiff", () => {
  it("reports zero changes for identical text", () => {
    const res = computeLineDiff("a\nb\nc", "a\nb\nc");
    expect(res.added).toBe(0);
    expect(res.removed).toBe(0);
    expect(res.truncated).toBe(false);
    expect(res.lines).toHaveLength(3);
  });

  it("computes minimal add/remove hunks with line numbers", () => {
    const res = computeLineDiff("line1\nold\nline3\nline4", "line1\nnew\nadded\nline3\nline4");
    expect(res.removed).toBe(1);
    expect(res.added).toBe(2);
    expect(res.lines.filter((l) => l.kind === "remove").map((l) => l.text)).toEqual(["old"]);
    expect(res.lines.filter((l) => l.kind === "add").map((l) => l.text)).toEqual(["new", "added"]);
  });

  it("collapses unchanged context lines when requested", () => {
    const oldLines = Array.from({ length: 20 }, (_, i) => `row-${i + 1}`);
    const newLines = [...oldLines];
    newLines[10] = "row-11-modified";
    const diff = computeLineDiff(oldLines.join("\n"), newLines.join("\n"));
    const items = collapseDiffContext(diff.lines, 2);
    expect(items.some((item) => item.type === "gap")).toBe(true);
    expect(items.filter((item) => item.type === "line").length).toBeLessThan(diff.lines.length);
  });

  it("bounds rendered output for a very large one-sided change", () => {
    const changed = Array.from({ length: 12_000 }, (_, index) => `new-${index}`).join("\n");
    const res = computeLineDiff("", changed);
    expect(res.truncated).toBe(true);
    expect(res.added).toBe(12_000);
    expect(res.lines).toHaveLength(4_000);
    expect(res.lines.at(-1)?.text).toBe("new-11999");
  });

  it("only clips the bounded sample once its full capacity is exceeded", () => {
    const text = "row\n".repeat(3_999) + "tail";
    const res = computeLineDiff(text, "");
    expect(res.truncated).toBe(false);
    expect(res.lines).toHaveLength(4_000);
    expect(res.lines.at(-1)).toEqual({ kind: "remove", oldLine: 4_000, text: "tail" });
  });

  it("keeps the middle change and both edges of large unchanged regions addressable", () => {
    const prefix = "same\n".repeat(50_000);
    const suffix = "\nsame".repeat(50_000);
    const diff = computeLineDiff(prefix + "old" + suffix, prefix + "new" + suffix);
    expect(diff.rows().length).toBe(100_002);
    const rows = diff.rows(1);
    expect(rows.length).toBe(6);
    expect(rows.slice(0, 6)).toEqual([
      { type: "gap", count: 49_999 },
      { type: "line", line: { kind: "equal", oldLine: 50_000, newLine: 50_000, text: "same" } },
      { type: "line", line: { kind: "remove", oldLine: 50_001, text: "old" } },
      { type: "line", line: { kind: "add", newLine: 50_001, text: "new" } },
      { type: "line", line: { kind: "equal", oldLine: 50_002, newLine: 50_002, text: "same" } },
      { type: "gap", count: 49_999 },
    ]);
    expect(rows.slice(2, 4)).toEqual(diff.rows().slice(50_000, 50_002));
  });

  it("keeps all lines of both sides when a large replacement exceeds the LCS budget", () => {
    const diff = computeLineDiff("a\n".repeat(99_999) + "old-tail", "b\n".repeat(99_999) + "new-tail");
    expect(diff.simplified).toBe(true);
    expect(diff.added).toBe(100_000);
    expect(diff.removed).toBe(100_000);
    const rows = diff.rows(3);
    expect(rows.length).toBe(200_000);
    expect(rows.slice(99_999, 100_001)).toEqual([
      { type: "line", line: { kind: "remove", oldLine: 100_000, text: "old-tail" } },
      { type: "line", line: { kind: "add", newLine: 1, text: "b" } },
    ]);
    expect(rows.slice(199_999, 200_000)).toEqual([
      { type: "line", line: { kind: "add", newLine: 100_000, text: "new-tail" } },
    ]);
  });
});
