type BufferedOutput = { chunks: string[]; size: number; dropped: boolean };

// These limits count UTF-16 code units, bounding unopened tabs to 8 MiB each
// and 32 MiB in total, plus a bounded number of chunk references.
const PER_TERMINAL_LIMIT = 4 * 1024 * 1024;
const TOTAL_LIMIT = 16 * 1024 * 1024;
const CHUNK_LIMIT = 512;

export class TerminalOutputBuffer {
  private readonly entries = new Map<string, BufferedOutput>();
  private total = 0;

  constructor(private readonly perTerminal = PER_TERMINAL_LIMIT, private readonly maxTotal = TOTAL_LIMIT) {}

  append(id: string, data: string) {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { chunks: [], size: 0, dropped: false };
      this.entries.set(id, entry);
    }
    const limit = Math.min(this.perTerminal, this.maxTotal);
    if (data.length > limit) {
      let start = data.length - limit;
      const code = data.charCodeAt(start);
      if (code >= 0xdc00 && code <= 0xdfff) start++;
      data = data.slice(start);
      entry.dropped = true;
    }
    // Coalesce small events so an idle tab cannot retain millions of tiny
    // strings and array slots despite staying within the character limit.
    const last = entry.chunks.length - 1;
    if (last >= 0 && entry.chunks[last].length + data.length <= 32768) entry.chunks[last] += data;
    else entry.chunks.push(data);
    entry.size += data.length;
    this.total += data.length;
    while (entry.size > limit || entry.chunks.length > CHUNK_LIMIT) this.dropFirst(entry);
    while (this.total > this.maxTotal) {
      let removed = false;
      for (const buffered of this.entries.values()) {
        if (buffered.size) { this.dropFirst(buffered); removed = true; break; }
      }
      if (!removed) break;
    }
  }

  private dropFirst(entry: BufferedOutput) {
    const chunk = entry.chunks.shift();
    if (chunk === undefined) return;
    entry.size -= chunk.length;
    this.total -= chunk.length;
    entry.dropped = true;
  }

  take(id: string): { text: string; dropped: boolean } {
    const entry = this.entries.get(id);
    this.clear(id);
    return { text: entry?.chunks.join("") || "", dropped: entry?.dropped || false };
  }

  clear(id: string) {
    const entry = this.entries.get(id);
    this.total -= entry?.size || 0;
    this.entries.delete(id);
  }

  get size() { return this.total; }
}
