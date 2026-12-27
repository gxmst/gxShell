import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeShellCommands, revealShellOutput } from "./shellIntegration";

describe("xterm shell integration", () => {
  let term: Terminal;
  const update = vi.fn();
  const write = (data: string) => new Promise<void>(resolve => term.write(data, resolve));
  beforeEach(() => {
    update.mockClear();
    term = new Terminal({ allowProposedApi: true, rows: 4, scrollback: 100 });
    observeShellCommands(term, update);
  });
  afterEach(() => term.dispose());

  it.each([133, 633])("tracks OSC %i split across writes and scrolls to the original output", async protocol => {
    await write("prompt\r\n$ run\r\n\x1b]" + protocol + ";");
    await write("C\x1b");
    await write("\\output\r\n" + "more\r\n".repeat(20));
    const start = update.mock.calls[0][0];
    expect(start.markerId).toEqual(expect.any(Number));
    expect(start.finishedAt).toBeUndefined();
    await write("\x1b]" + protocol + ";D;17\x07");
    expect(update.mock.calls[1][0]).toMatchObject({ ...start, finishedAt: expect.any(Number), exitCode: 17 });
    expect(revealShellOutput(term, start.markerId)).toBe(true);
    expect(term.buffer.active.viewportY).toBe(1);
    await write("more\r\n".repeat(150));
    expect(revealShellOutput(term, start.markerId)).toBe(false);
  });

  it("ignores orphaned, mismatched and repeated ends, and never invents a zero exit code", async () => {
    await write("\x1b]133;D;0\x07\x1b]633;C\x07\x1b]133;D;0\x07");
    expect(update).toHaveBeenCalledTimes(1);
    await write("\x1b]633;A\x07\x1b]633;D;0\x07");
    expect(update).toHaveBeenLastCalledWith(null);
    for (const status of ["", ";", ";not-a-number", ";99999999999999999999"]) {
      await write("\x1b]133;C\x07\x1b]133;D" + status + "\x07\x1b]133;D;0\x07");
      expect(update.mock.calls.at(-1)![0]).toMatchObject({ finishedAt: expect.any(Number), exitCode: undefined });
    }
    expect(update).toHaveBeenCalledTimes(10);
  });

  it("bounds marker storage and avoids anchoring alternate-screen commands", async () => {
    await write("\x1b]133;C\x07\x1b]133;D;0\x07".repeat(40));
    expect(term.markers).toHaveLength(32);
    expect(revealShellOutput(term, update.mock.calls[0][0].markerId)).toBe(false);
    await write("\x1b[?1049h\x1b]133;C\x07");
    expect(update.mock.calls.at(-1)![0].markerId).toBeUndefined();
    expect(revealShellOutput(term, term.markers[0]?.id)).toBe(false);
  });
});
