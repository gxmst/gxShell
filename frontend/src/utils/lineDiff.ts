export type DiffLineKind = "equal" | "add" | "remove";

export type DiffLine = {
  kind: DiffLineKind;
  oldLine?: number;
  newLine?: number;
  text: string;
};

export type DiffRenderItem =
  | { type: "line"; line: DiffLine }
  | { type: "gap"; count: number };

// A run indexes its source text. A one-sided change needs one run regardless
// of its line count. Only the rows requested by the viewport become objects.
type Run = {
  kind: DiffLineKind;
  oldStart: number;
  newStart: number;
  count: number;
};
type RowRange = { run: Run; offset: number; count: number } | { hidden: number };

export type DiffRows = {
  length: number;
  slice: (start: number, end: number) => DiffRenderItem[];
};

export type DiffResult = {
  // Bounded head/tail sample for callers that need an array. The viewer reads
  // the full indexed diff via rows() so even a change in the middle survives.
  readonly lines: DiffLine[];
  added: number;
  removed: number;
  truncated: boolean;
  simplified: boolean;
  rows: (context?: number) => DiffRows;
};

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r\n?/g, "\n").split("\n");
}

function collapseRuns(runs: Run[], context?: number): RowRange[] {
  const ranges: RowRange[] = [];
  runs.forEach((run, index) => {
    const { count } = run;
    const head = index === 0 ? 0 : context ?? count;
    const tail = index === runs.length - 1 ? 0 : context ?? count;
    if (context === undefined || run.kind !== "equal" || count <= head + tail) {
      ranges.push({ run, offset: 0, count });
    } else {
      if (head) ranges.push({ run, offset: 0, count: head });
      ranges.push({ hidden: count - head - tail });
      if (tail) ranges.push({ run, offset: count - tail, count: tail });
    }
  });
  return ranges;
}

function indexRows(runs: Run[], read: (run: Run, offset: number) => DiffLine, context?: number): DiffRows {
  const ranges = collapseRuns(runs, context);
  const length = ranges.reduce((sum, range) => sum + ("hidden" in range ? 1 : range.count), 0);
  return {
    length,
    slice(start, end) {
      const items: DiffRenderItem[] = [];
      let first = 0;
      for (const range of ranges) {
        if (first >= end) break;
        if ("hidden" in range) {
          if (first >= start) items.push({ type: "gap", count: range.hidden });
          first++;
        } else {
          const stop = Math.min(range.count, end - first);
          for (let i = Math.max(0, start - first); i < stop; i++) {
            items.push({ type: "line", line: read(range.run, range.offset + i) });
          }
          first += range.count;
        }
      }
      return items;
    },
  };
}

export function computeLineDiff(oldText: string, newText: string, maxCells = 400_000): DiffResult {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix
    && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) suffix++;

  const runs: Run[] = [];
  let oldStart = 0;
  let newStart = 0;
  let added = 0;
  let removed = 0;
  const append = (kind: DiffLineKind, count: number) => {
    if (count === 0) return;
    const last = runs.at(-1);
    if (last?.kind === kind) last.count += count;
    else runs.push({ kind, oldStart, newStart, count });
    if (kind === "add") added += count;
    else oldStart += count;
    if (kind === "remove") removed += count;
    else newStart += count;
  };

  const m = a.length - prefix - suffix;
  const n = b.length - prefix - suffix;
  const simplified = m * n > maxCells;
  append("equal", prefix);
  if (!m || !n || simplified) {
    // One-sided changes have no LCS to compute, even with millions of rows.
    // A large two-sided change is shown as a whole-block replacement.
    append("remove", m);
    append("add", n);
  } else {
    const width = n + 1;
    const dp = new Uint32Array((m + 1) * width);
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * width + j] = a[prefix + i] === b[prefix + j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[prefix + i] === b[prefix + j]) {
        append("equal", 1);
        i++;
        j++;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        append("remove", 1);
        i++;
      } else {
        append("add", 1);
        j++;
      }
    }
    append("remove", m - i);
    append("add", n - j);
  }
  append("equal", suffix);

  const rows = (context?: number) => indexRows(runs, (run, offset) => {
    const old = run.oldStart + offset;
    const next = run.newStart + offset;
    if (run.kind === "add") return { kind: run.kind, newLine: next + 1, text: b[next] };
    if (run.kind === "remove") return { kind: run.kind, oldLine: old + 1, text: a[old] };
    return { kind: run.kind, oldLine: old + 1, newLine: next + 1, text: a[old] };
  }, context);
  const limit = 4_000;
  const length = a.length + added;
  return {
    added, removed, simplified, rows,
    truncated: simplified || length > limit,
    get lines() {
      const all = rows();
      const sample = length <= limit
        ? all.slice(0, length)
        : [...all.slice(0, limit / 2), ...all.slice(length - limit / 2, length)];
      return sample.flatMap(item => item.type === "line" ? [item.line] : []);
    },
  };
}

export function collapseDiffContext(lines: DiffLine[], context = 3): DiffRenderItem[] {
  const runs: Run[] = [];
  lines.forEach(({ kind }, index) => {
    const last = runs.at(-1);
    if (last?.kind === kind) last.count++;
    else runs.push({ kind, oldStart: index, newStart: index, count: 1 });
  });
  return indexRows(runs, (run, offset) => lines[run.oldStart + offset], context).slice(0, lines.length);
}
