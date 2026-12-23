export type DiffLineKind = "equal" | "add" | "remove";

export type DiffLine = {
  kind: DiffLineKind;
  oldLine?: number;
  newLine?: number;
  text: string;
};

export type DiffResult = {
  lines: DiffLine[];
  added: number;
  removed: number;
  truncated: boolean;
};

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r\n?/g, "\n").split("\n");
}

// computeLineDiff produces a deterministic line-level diff using a trimmed
// prefix/suffix LCS DP table. Inputs exceeding maxLines fall back to a safe
// prefix/suffix comparison with truncated=true so large files never freeze UI.
export function computeLineDiff(oldText: string, newText: string, maxCells = 400_000): DiffResult {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix
    && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const lines: DiffLine[] = [];

  for (let i = 0; i < prefix; i++) {
    lines.push({ kind: "equal", oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  let added = 0;
  let removed = 0;
  let truncated = false;

  if (midA.length === 0 && midB.length === 0) {
    // Identical files.
  } else if (midA.length * midB.length <= maxCells) {
    const m = midA.length;
    const n = midB.length;
    const dp = new Uint32Array((m + 1) * (n + 1));
    const width = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i * width + j] = dp[(i + 1) * width + j + 1] + 1;
        } else {
          const down = dp[(i + 1) * width + j];
          const right = dp[i * width + j + 1];
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        lines.push({ kind: "equal", oldLine: prefix + i + 1, newLine: prefix + j + 1, text: midA[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        lines.push({ kind: "remove", oldLine: prefix + i + 1, text: midA[i] });
        removed++;
        i++;
      } else {
        lines.push({ kind: "add", newLine: prefix + j + 1, text: midB[j] });
        added++;
        j++;
      }
    }
    while (i < m) {
      lines.push({ kind: "remove", oldLine: prefix + i + 1, text: midA[i] });
      removed++;
      i++;
    }
    while (j < n) {
      lines.push({ kind: "add", newLine: prefix + j + 1, text: midB[j] });
      added++;
      j++;
    }
  } else {
    truncated = true;
    const cap = 500;
    const limA = Math.min(midA.length, cap);
    const limB = Math.min(midB.length, cap);
    for (let i = 0; i < limA; i++) {
      lines.push({ kind: "remove", oldLine: prefix + i + 1, text: midA[i] });
    }
    for (let j = 0; j < limB; j++) {
      lines.push({ kind: "add", newLine: prefix + j + 1, text: midB[j] });
    }
    removed = midA.length;
    added = midB.length;
  }

  for (let s = 0; s < suffix; s++) {
    const oldIdx = a.length - suffix + s;
    const newIdx = b.length - suffix + s;
    lines.push({ kind: "equal", oldLine: oldIdx + 1, newLine: newIdx + 1, text: a[oldIdx] });
  }

  return { lines, added, removed, truncated };
}

export type DiffRenderItem =
  | { type: "line"; line: DiffLine }
  | { type: "gap"; count: number };

export function collapseDiffContext(lines: DiffLine[], context = 3): DiffRenderItem[] {
  const keep = new Uint8Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].kind !== "equal") {
      const start = Math.max(0, i - context);
      const end = Math.min(lines.length - 1, i + context);
      for (let j = start; j <= end; j++) keep[j] = 1;
    }
  }
  const items: DiffRenderItem[] = [];
  let hidden = 0;
  for (let i = 0; i < lines.length; i++) {
    if (keep[i]) {
      if (hidden > 0) {
        items.push({ type: "gap", count: hidden });
        hidden = 0;
      }
      items.push({ type: "line", line: lines[i] });
    } else {
      hidden++;
    }
  }
  if (hidden > 0) items.push({ type: "gap", count: hidden });
  return items;
}
