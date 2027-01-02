import { Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { AutomationBands, newCommandToken } from "./automationBands";
import { formatAutomationTerminalEvent } from "./automation";

describe("automation command backgrounds", () => {
  it("recolors only the failed activity, including wrapped rows, and excludes output", async () => {
    const term = new Terminal({ allowProposedApi: true, cols: 28, rows: 20, theme: { background: "#ffffff" } });
    const paint = vi.spyOn(term, "registerDecoration");
    const token = newCommandToken();
    const bands = new AutomationBands(term, () => {}, token);
    const write = (text: string) => new Promise<void>(resolve => term.write(text, resolve));
    const event = { sessionId: "terminal", activityId: "cli-1", source: "cli", tool: "execute_command" } as const;
    const first = formatAutomationTerminalEvent({ ...event, phase: "started", riskTier: "T0", command: "date\n" + "x".repeat(53) }, token);
    const next = formatAutomationTerminalEvent({ ...event, activityId: "cli-2", phase: "started", riskTier: "T2", command: "build" }, token);
    await write(first + next);
    bands.paint();
    const [a, b] = bands.snapshot();
    expect(a).toMatchObject({ tone: "observe", start: 1, end: 5 });
    expect(b).toMatchObject({ tone: "change", start: 6, end: 8 });
    expect(paint.mock.calls[0][0].backgroundColor).toBe("#c4efda");
    expect(paint.mock.calls[4][0].backgroundColor).toBe("#ffe6a3");
    const change = paint.mock.calls[4][0].marker;
    paint.mockClear();
    await write(formatAutomationTerminalEvent({ ...event, phase: "failed", exitCode: 2, output: "remote output" }, token));
    bands.paint();
    expect(paint.mock.calls.map(([d]) => [d.marker.line, d.backgroundColor])).toEqual([
      [1, "#ffcaca"], [2, "#ffcaca"], [3, "#ffcaca"], [4, "#ffcaca"],
    ]);
    expect(change.isDisposed).toBe(false);
    const detached = new Terminal({ allowProposedApi: true, cols: 28, rows: 20, theme: { background: "#101010" } });
    const mirror = new AutomationBands(detached, () => {}, token);
    const copied = vi.spyOn(detached, "registerDecoration");
    mirror.restore(bands.snapshot());
    expect(mirror.snapshot()).toEqual(bands.snapshot());
    expect(copied.mock.calls[0][0].backgroundColor).toBe("#652f39");
    await write(formatAutomationTerminalEvent({ ...event, phase: "failed", activityId: "cli-2" }, newCommandToken()));
    expect(bands.snapshot()[1].tone).toBe("change");
    detached.dispose();
    expect(term.buffer.active.getLine(8)?.translateToString(true)).toBe("remote output");
    term.dispose();
  });
});
