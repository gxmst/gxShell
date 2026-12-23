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
});
