import type { IMarker, Terminal } from "@xterm/xterm";
import { parseRgbColor } from "./format";

type Tone = "observe" | "change" | "failed";
export type CommandBand = { id: string; tone: Tone; start: number; end: number };
type Anchors = { start: IMarker; end?: IMarker; tone: Tone };

const light = { observe: "#c4efda", change: "#ffe6a3", failed: "#ffcaca" };
const dark = { observe: "#164638", change: "#52411c", failed: "#652f39" };

// These private OSC hints are consumed only by the local display parser. They
// travel with the echo through buffering, line wrapping and detached windows.
const protocol = 6973;
export function newCommandToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function commandBoundary(token: string, id: string, kind: Tone | "end") {
  if (!token || !/^[\w.-]{1,100}$/.test(id)) return "";
  return `\x1b]${protocol};gx;${token};${kind};${id}\x07`;
}

export class AutomationBands {
  private readonly blocks = new Map<string, Anchors>();
  private painted: { marker: IMarker; width: number; backgroundColor: string }[] = [];

  constructor(private term: Terminal, refresh: () => void, public token: string) {
    term.parser.registerOscHandler(protocol, data => {
      const match = /^gx;([a-f0-9]{32});(observe|change|end|failed);([\w.-]{1,100})$/.exec(data);
      if (!match || match[1] !== this.token || term.buffer.active.type !== "normal") return true;
      const [, , kind, id] = match;
      const block = this.blocks.get(id);
      if (kind === "observe" || kind === "change") {
        this.add(id, { start: term.registerMarker(), tone: kind });
      } else if (block) {
        if (kind === "end" && !block.end) block.end = term.registerMarker();
        if (kind === "failed") block.tone = "failed";
        refresh();
      }
      return true;
    });
  }

  private add(id: string, block: Anchors) {
    this.blocks.get(id)?.start.dispose();
    if (this.blocks.size >= 512) this.blocks.values().next().value?.start.dispose();
    this.blocks.set(id, block);
    block.start.onDispose(() => {
      this.blocks.delete(id);
      block.end?.dispose();
    });
  }

  // xterm's serializer includes the screen cells but omits decorations.
  snapshot(): CommandBand[] {
    const result: CommandBand[] = [];
    for (const [id, { start, end, tone }] of this.blocks) {
      if (end && end.line > start.line) result.push({ id, tone, start: start.line, end: end.line });
    }
    return result;
  }

  restore(rows: CommandBand[]) {
    const buffer = this.term.buffer.active;
    if (buffer.type !== "normal") return;
    const cursor = buffer.baseY + buffer.cursorY;
    for (const { id, tone, start, end } of rows) {
      if (start < 0 || end <= start || end >= buffer.length) continue;
      this.add(id, { tone, start: this.term.registerMarker(start - cursor), end: this.term.registerMarker(end - cursor) });
    }
    this.paint();
  }

  // Keep per-row decorations bounded by the viewport even for long scripts.
  paint() {
    const { term } = this;
    const buffer = term.buffer.active;
    if (!this.blocks.size && !this.painted.length) return;
    const rows = new Map<number, string>();
    const bg = parseRgbColor(term.options.theme?.background || "");
    const palette = bg && bg.r * 0.3 + bg.g * 0.6 + bg.b * 0.1 < 140 ? dark : light;
    for (const { start, end, tone } of this.blocks.values()) {
      if (buffer.type !== "normal") break;
      if (!end || end.line <= buffer.viewportY) continue;
      const bottom = Math.min(end.line, buffer.viewportY + term.rows);
      for (let row = Math.max(start.line, buffer.viewportY); row < bottom; row++) {
        rows.set(row, palette[tone]);
      }
    }
    // Markers move with scrollback. Reuse unchanged rows when output arrives.
    this.painted = this.painted.filter(({ marker, width, backgroundColor }) => {
      if (width === term.cols && rows.get(marker.line) === backgroundColor) {
        rows.delete(marker.line);
        return true;
      }
      marker.dispose();
      return false;
    });
    const cursor = buffer.baseY + buffer.cursorY;
    for (const [row, backgroundColor] of rows) {
      const marker = term.registerMarker(row - cursor);
      const options = { marker, width: term.cols, backgroundColor };
      if (term.registerDecoration(options)) this.painted.push(options);
      else marker.dispose();
    }
  }
}
