export type SftpComparableEntry = {
  name: string;
  size: number;
  isDir: boolean;
  modTime?: unknown;
};

export type SftpDiffStatus = "only" | "newer" | "older" | "diff" | "same";

export type SftpDiffResult = {
  local: Map<string, SftpDiffStatus>;
  remote: Map<string, SftpDiffStatus>;
  changedLocalNames: Set<string>;
  changedRemoteNames: Set<string>;
  summary: {
    localOnly: number;
    remoteOnly: number;
    newerLocal: number;
    newerRemote: number;
    diff: number;
  };
};

const MTIME_TOLERANCE_MS = 2000;

function parseTimeMs(value: unknown): number {
  if (!value) return 0;
  const ts = new Date(value as string | number | Date).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

export function computeSftpDiff(
  localEntries: SftpComparableEntry[],
  remoteEntries: SftpComparableEntry[],
): SftpDiffResult {
  const localByName = new Map(localEntries.map((entry) => [entry.name, entry]));
  const remoteByName = new Map(remoteEntries.map((entry) => [entry.name, entry]));
  const local = new Map<string, SftpDiffStatus>();
  const remote = new Map<string, SftpDiffStatus>();
  const changedLocalNames = new Set<string>();
  const changedRemoteNames = new Set<string>();
  const summary = { localOnly: 0, remoteOnly: 0, newerLocal: 0, newerRemote: 0, diff: 0 };

  for (const lEntry of localEntries) {
    const rEntry = remoteByName.get(lEntry.name);
    if (!rEntry) {
      local.set(lEntry.name, "only");
      changedLocalNames.add(lEntry.name);
      summary.localOnly++;
      continue;
    }
    if (lEntry.isDir !== rEntry.isDir) {
      local.set(lEntry.name, "diff");
      remote.set(rEntry.name, "diff");
      changedLocalNames.add(lEntry.name);
      changedRemoteNames.add(rEntry.name);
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
    if (lEntry.size === rEntry.size && (lTime === 0 || rTime === 0 || Math.abs(lTime - rTime) <= MTIME_TOLERANCE_MS)) {
      local.set(lEntry.name, "same");
      remote.set(rEntry.name, "same");
    } else if (lTime > 0 && rTime > 0 && lTime - rTime > MTIME_TOLERANCE_MS) {
      local.set(lEntry.name, "newer");
      remote.set(rEntry.name, "older");
      changedLocalNames.add(lEntry.name);
      changedRemoteNames.add(rEntry.name);
      summary.newerLocal++;
    } else if (lTime > 0 && rTime > 0 && rTime - lTime > MTIME_TOLERANCE_MS) {
      local.set(lEntry.name, "older");
      remote.set(rEntry.name, "newer");
      changedLocalNames.add(lEntry.name);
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
      changedRemoteNames.add(rEntry.name);
      summary.remoteOnly++;
    }
  }

  return { local, remote, changedLocalNames, changedRemoteNames, summary };
}
