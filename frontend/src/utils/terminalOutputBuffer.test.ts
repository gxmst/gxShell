import { describe, expect, it } from "vitest";
import { TerminalOutputBuffer } from "./terminalOutputBuffer";

describe("unopened terminal output", () => {
  it("bounds a single oversized event and preserves Unicode boundaries", () => {
    const buffer = new TerminalOutputBuffer(5, 10);
    buffer.append("a", "old🙂tail");
    expect(buffer.size).toBeLessThanOrEqual(5);
    expect(buffer.take("a")).toEqual({ text: "tail", dropped: true });
    expect(buffer.size).toBe(0);
  });

  it("enforces the total budget across tabs and reports truncation on emptied tabs", () => {
    const buffer = new TerminalOutputBuffer(8, 10);
    buffer.append("a", "12345678");
    buffer.append("b", "abcdefgh");
    expect(buffer.size).toBeLessThanOrEqual(10);
    expect(buffer.take("a").dropped).toBe(true);
    expect(buffer.take("b")).toEqual({ text: "abcdefgh", dropped: false });
    expect(buffer.size).toBe(0);
  });

  it("keeps a bounded recent tail under sustained tiny events and releases closed tabs", () => {
    const buffer = new TerminalOutputBuffer(65536, 131072);
    for (let n = 0; n < 200000; n++) buffer.append("a", "x");
    buffer.append("a", "END");
    expect(buffer.size).toBeLessThanOrEqual(65536);
    const result = buffer.take("a");
    expect(result.text).toMatch(/END$/);
    expect(result.dropped).toBe(true);
    buffer.append("b", "test");
    buffer.clear("b");
    expect(buffer.size).toBe(0);
  });
});
