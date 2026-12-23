import { describe, expect, it } from "vitest";
import { computeSftpDiff } from "./sftpDiff";

describe("sftpDiff", () => {
  it("classifies only-local, only-remote, newer, older, diff, and same entries", () => {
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

    expect(res.local.get("same.txt")).toBe("same");
    expect(res.local.get("local-only.txt")).toBe("only");
    expect(res.remote.get("remote-only.txt")).toBe("only");
    expect(res.local.get("newer-local.txt")).toBe("newer");
    expect(res.remote.get("newer-local.txt")).toBe("older");
    expect(res.local.get("older-local.txt")).toBe("older");
    expect(res.remote.get("older-local.txt")).toBe("newer");
    expect(res.local.get("size-diff.txt")).toBe("diff");
    expect(res.summary).toEqual({ localOnly: 1, remoteOnly: 1, newerLocal: 1, newerRemote: 1, diff: 1 });
  });
});
