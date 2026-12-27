import { describe, expect, it } from "vitest";
import { computeSftpDiff } from "./sftpDiff";

describe("sftpDiff", () => {
  it("classifies one-sided entries, different sizes, and matching metadata", () => {
    const t0 = "2026-12-19T10:00:00Z";
    const t1 = "2026-12-19T10:05:00Z";
    const res = computeSftpDiff(
      [
        { name: "same.txt", size: 10, isDir: false, modTime: t0 },
        { name: "local-only.txt", size: 5, isDir: false, modTime: t0 },
        { name: "newer-local.txt", size: 12, isDir: false, modTime: t1 },
        { name: "older-local.txt", size: 10, isDir: false, modTime: t0 },
        { name: "size-diff.txt", size: 100, isDir: false, modTime: t0 },
      ],
      [
        { name: "same.txt", size: 10, isDir: false, modTime: "2026-12-19T10:00:01Z" },
        { name: "remote-only.txt", size: 8, isDir: false, modTime: t0 },
        { name: "newer-local.txt", size: 10, isDir: false, modTime: t0 },
        { name: "older-local.txt", size: 12, isDir: false, modTime: t1 },
        { name: "size-diff.txt", size: 200, isDir: false, modTime: t0 },
      ],
    );

    expect(res.local.get("same.txt")).toBe("metadataMatch");
    expect(res.local.get("local-only.txt")).toBe("only");
    expect(res.remote.get("remote-only.txt")).toBe("only");
    expect(res.local.get("newer-local.txt")).toBe("newer");
    expect(res.remote.get("newer-local.txt")).toBe("older");
    expect(res.local.get("older-local.txt")).toBe("older");
    expect(res.remote.get("older-local.txt")).toBe("newer");
    expect(res.local.get("size-diff.txt")).toBe("diff");
    expect([...res.changedLocalNames]).toEqual(["local-only.txt", "newer-local.txt", "size-diff.txt"]);
    expect([...res.changedRemoteNames]).toEqual(["older-local.txt", "size-diff.txt", "remote-only.txt"]);
    expect(res.summary).toEqual({ localOnly: 1, remoteOnly: 1, newerLocal: 1, newerRemote: 1, diff: 1 });
  });

  it("excludes folders, type conflicts and older verified copies from one-click transfers", () => {
    const file = { name: "notes.txt", size: 4, isDir: false, modTime: "2026-12-20T10:00:00Z" };
    const folder = { name: "data", size: 0, isDir: true };
    const result = computeSftpDiff(
      [file, folder, { ...folder, name: "empty" }],
      [{ ...file, modTime: "2026-12-19T10:00:00Z" }, { ...file, name: "data" }],
      new Map([[file.name, false]]),
    );
    expect(result.local.get("data")).toBe("diff");
    expect(result.remote.get(file.name)).toBe("older");
    expect([...result.changedLocalNames]).toEqual([file.name]);
    expect(result.changedRemoteNames.size).toBe(0);
  });

  it("leaves equal sizes with missing or distant timestamps out of Select differences", () => {
    const file = { name: "config.ini", size: 15, isDir: false, modTime: "2026-12-19T10:00:00Z" };
    for (const modTime of [undefined, "invalid", "0001-01-01T00:00:00Z", "1970-01-01T00:00:00Z", "2026-12-20T10:00:00Z"]) {
      const result = computeSftpDiff([file], [{ ...file, modTime }]);
      expect(result.local.get(file.name)).toBe("unknown");
      expect(result.remote.get(file.name)).toBe("unknown");
      expect(result.changedLocalNames.size).toBe(0);
      expect(result.changedRemoteNames.size).toBe(0);
    }
  });

  it("uses checked content for equal sizes even if timestamps agree or clocks differ", () => {
    const file = { name: "config.ini", size: 15, isDir: false, modTime: "2026-12-19T10:00:00Z" };
    const different = computeSftpDiff([file], [file], new Map([[file.name, false]]));
    expect(different.local.get(file.name)).toBe("diff");
    expect(different.changedRemoteNames.has(file.name)).toBe(true);

    const same = computeSftpDiff([file], [{ ...file, modTime: "2026-12-20T10:00:00Z" }], new Map([[file.name, true]]));
    expect(same.remote.get(file.name)).toBe("same");
    expect(same.changedRemoteNames.size).toBe(0);
  });
});
