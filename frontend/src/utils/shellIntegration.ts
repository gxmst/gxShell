import type { IMarker, Terminal } from "@xterm/xterm";

export type ShellCommand = {
  startedAt: number;
  finishedAt?: number;
  exitCode?: number;
  markerId?: number;
};

// Observe existing FinalTerm / VS Code markers. The PTY may contain arbitrary
// program output, so these are display hints only, never receipts for a queued
// send. In particular we don't capture command text or run shell setup scripts.
export function observeShellCommands(term: Terminal, update: (command: ShellCommand | null) => void) {
  const anchors: IMarker[] = [];
  let running: { protocol: number; command: ShellCommand } | undefined;
  for (const protocol of [133, 633]) {
    term.parser.registerOscHandler(protocol, payload => {
      const [kind, status] = payload.split(";", 2);
      if (kind === "C") {
        const marker = term.buffer.active.type === "normal" ? term.registerMarker() : undefined;
        if (marker) {
          anchors.push(marker);
          if (anchors.length > 32) anchors.shift()?.dispose();
        }
        const command = { startedAt: Date.now(), markerId: marker?.id };
        running = { protocol, command };
        update(command);
        return true;
      }
      if (running?.protocol !== protocol) return false;
      if (kind === "A") {
        // A new prompt without a matching end abandons the previous start.
        running = undefined;
        update(null);
        return true;
      }
      if (kind !== "D") return false;
      const code = /^-?\d+$/.test(status || "") ? Number(status) : NaN;
      const result = {
        ...running.command,
        finishedAt: Date.now(),
        exitCode: Number.isSafeInteger(code) ? code : undefined,
      };
      running = undefined;
      update(result);
      return true;
    });
  }
}

export function revealShellOutput(term: Terminal | undefined, markerId: number): boolean {
  if (!term || term.buffer.active.type !== "normal") return false;
  const marker = term.markers.find(item => item.id === markerId);
  if (!marker || marker.isDisposed || marker.line < 0) return false;
  term.scrollToLine(Math.max(0, marker.line - 1));
  return true;
}
