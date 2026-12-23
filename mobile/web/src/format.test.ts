import { describe, expect, it } from "vitest";
import { formatBytes, formatSpeed, joinRemotePath, parentRemotePath, shellQuotePosix } from "./format";

describe("mobile format helpers", () => {
  it("formats bytes and speeds cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(512 * 1024 * 1024)).toBe("512 MB");
    expect(formatSpeed(2048)).toBe("2.0 KB/s");
  });

  it("joins and navigates remote POSIX paths", () => {
    expect(joinRemotePath("/", "etc")).toBe("/etc");
    expect(joinRemotePath("/etc/", "nginx")).toBe("/etc/nginx");
    expect(joinRemotePath(".", "app")).toBe("app");
    expect(parentRemotePath("/etc/nginx/conf.d")).toBe("/etc/nginx");
    expect(parentRemotePath("/etc")).toBe("/");
    expect(parentRemotePath("app")).toBe(".");
  });

  it("quotes POSIX paths safely", () => {
    expect(shellQuotePosix("/var/my dir's")).toBe("'/var/my dir'\\''s'");
  });
});
