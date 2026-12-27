import type { Terminal } from "@xterm/xterm";
import type { types } from "../../wailsjs/go/models";
import { isImeComposing } from "./ime";

export type TerminalCompatibilityKey = "Backspace" | "Delete";

// The terminal's own textarea must still receive terminal shortcuts and focus.
export function isNonTerminalEditor(target: Element | null): boolean {
  return !!target?.closest("input, textarea, select, [contenteditable='true'], [contenteditable='plaintext-only']")
    && !target.closest(".xterm");
}

export function terminalCompatibilityKey(event: KeyboardEvent): TerminalCompatibilityKey | null {
  if (event.type !== "keydown" || isImeComposing(event)
    || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return null;
  return event.key === "Backspace" || event.key === "Delete" ? event.key : null;
}

export function terminalKeyData(key: TerminalCompatibilityKey, settings?: types.TerminalSettings): string {
  if (key === "Backspace") return settings?.backspaceKey === "ctrl-h" ? "\x08" : "\x7f";
  if (settings?.deleteKey === "ctrl-h") return "\x08";
  return settings?.deleteKey === "del" ? "\x7f" : "\x1b[3~";
}

// xterm 6 fires its internal onUserInput synchronously before onData for
// keyboard, IME and paste. The public onData also includes terminal replies.
// Without a source signal, keep the bytes on their own PTY. Both subscriptions
// live until term.dispose().
export function onTerminalInput(term: Terminal, handle: (data: string, userInput: boolean) => void) {
  const { _core } = term as Terminal & {
    _core?: { coreService?: { onUserInput?: (listener: () => void) => void } };
  };
  let fromUser = false;
  _core?.coreService?.onUserInput?.(() => { fromUser = true; });
  term.onData(data => {
    const userInput = fromUser;
    fromUser = false;
    handle(data, userInput);
  });
}
