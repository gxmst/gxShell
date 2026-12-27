import { Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { onTerminalInput, terminalCompatibilityKey } from "./terminalInput";

describe("physical terminal keys", () => {
  it("leaves composition, modifiers and non-keyboard input alone", () => {
    for (const init of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }]) {
      for (const key of ["Backspace", "Delete"]) expect(terminalCompatibilityKey(new KeyboardEvent("keydown", { key, ...init }))).toBeNull();
    }
    expect(terminalCompatibilityKey(new KeyboardEvent("keyup", { key: "Backspace" }))).toBeNull();
    expect(terminalCompatibilityKey(new KeyboardEvent("keydown", { key: "c" }))).toBeNull();
  });
});

describe("terminal input source", () => {
  it("distinguishes user input from xterm's own cursor report even when the bytes match", async () => {
    const term = new Terminal();
    const handle = vi.fn();
    try {
      onTerminalInput(term, handle);
      term.input("\x1b[1;1R");
      await new Promise<void>(resolve => term.write("\x1b[6n", resolve));
      term.input("\x7f", true);
      expect(handle.mock.calls).toEqual([["\x1b[1;1R", true], ["\x1b[1;1R", false], ["\x7f", true]]);
    } finally {
      term.dispose();
    }
  });
});
