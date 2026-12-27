export type SftpComparableEntry = {
  name: string;
  size: number;
  isDir: boolean;
  modTime?: unknown;
};

export type SftpDiffStatus = "only" | "newer" | "older" | "diff" | "same" | "metadataMatch" | "unknown";

export type SftpDiffResult = {
  local: Map<string, SftpDiffStatus>;
  remote: Map<string, SftpDiffStatus>;
  changedLocalNames: Set<string>;
  changedRemoteNames: Set<string>;
  hasSameSizeFiles: boolean;
  summary: {
    localOnly: number;
    remoteOnly: number;
    newerLocal: number;
    newerRemote: number;
    diff: number;
  };
};

const MTIME_TOLERANCE_MS = 2000;

function parseTimeMs(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) return null;
  const ts = new Date(value).getTime();
  // Missing SFTP timestamps can arrive as the Unix epoch, and empty Go
  // time.Time values serialize as the first instant of year one.
  return Number.isFinite(ts) && ts !== 0 && ts !== -62135596800000 ? ts : null;
}

export function computeSftpDiff(
  localEntries: SftpComparableEntry[],
  remoteEntries: SftpComparableEntry[],
  checkedContents?: ReadonlyMap<string, boolean>,
): SftpDiffResult {
  const localByName = new Map(localEntries.map((entry) => [entry.name, entry]));
  const remoteByName = new Map(remoteEntries.map((entry) => [entry.name, entry]));
  const local = new Map<string, SftpDiffStatus>();
  const remote = new Map<string, SftpDiffStatus>();
  const changedLocalNames = new Set<string>();
  const changedRemoteNames = new Set<string>();
  let hasSameSizeFiles = false;
  const summary = { localOnly: 0, remoteOnly: 0, newerLocal: 0, newerRemote: 0, diff: 0 };

  for (const lEntry of localEntries) {
    const rEntry = remoteByName.get(lEntry.name);
    if (!rEntry) {
      local.set(lEntry.name, "only");
      if (!lEntry.isDir) changedLocalNames.add(lEntry.name);
      summary.localOnly++;
      continue;
    }
    if (lEntry.isDir !== rEntry.isDir) {
      local.set(lEntry.name, "diff");
      remote.set(rEntry.name, "diff");
      // A file cannot replace a folder in either direction.
      summary.diff++;
      continue;
    }
    if (lEntry.isDir) {
      local.set(lEntry.name, "same");
      remote.set(rEntry.name, "same");
      continue;
    }
    const lTime = parseTimeMs(lEntry.modTime);
    const rTime = parseTimeMs(rEntry.modTime);
    const timeDifference = lTime !== null && rTime !== null ? lTime - rTime : 0;
    const contentsMatch = checkedContents?.get(lEntry.name);
    if (lEntry.size === rEntry.size) hasSameSizeFiles = true;
    if (lEntry.size === rEntry.size && contentsMatch !== false) {
      const status = contentsMatch === true ? "same"
        : lTime !== null && rTime !== null && Math.abs(timeDifference) <= MTIME_TOLERANCE_MS
          ? "metadataMatch" : "unknown";
      local.set(lEntry.name, status);
      remote.set(rEntry.name, status);
    } else if (timeDifference > MTIME_TOLERANCE_MS) {
      local.set(lEntry.name, "newer");
      remote.set(rEntry.name, "older");
      changedLocalNames.add(lEntry.name);
      summary.newerLocal++;
    } else if (timeDifference < -MTIME_TOLERANCE_MS) {
      local.set(lEntry.name, "older");
      remote.set(rEntry.name, "newer");
      changedRemoteNames.add(rEntry.name);
      summary.newerRemote++;
    } else {
      local.set(lEntry.name, "diff");
      remote.set(rEntry.name, "diff");
      changedLocalNames.add(lEntry.name);
      changedRemoteNames.add(rEntry.name);
      summary.diff++;
    }
  }

  for (const rEntry of remoteEntries) {
    if (!localByName.has(rEntry.name)) {
      remote.set(rEntry.name, "only");
      if (!rEntry.isDir) changedRemoteNames.add(rEntry.name);
      summary.remoteOnly++;
    }
  }

  return { local, remote, changedLocalNames, changedRemoteNames, hasSameSizeFiles, summary };
}
