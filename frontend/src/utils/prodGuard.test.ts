import { describe, expect, it } from "vitest";
import { isDangerousProdCommand, isProdProfile } from "./prodGuard";

describe("prodGuard", () => {
  it("treats only red environment profiles as production", () => {
    expect(isProdProfile({ color: "red" })).toBe(true);
    expect(isProdProfile({ color: "RED" })).toBe(true);
    expect(isProdProfile({ color: "amber" })).toBe(false);
    expect(isProdProfile({})).toBe(false);
    expect(isProdProfile(null)).toBe(false);
  });

  it("flags destructive or service-impacting commands", () => {
    expect(isDangerousProdCommand("rm -rf /var/www/app")).toBe(true);
    expect(isDangerousProdCommand("sudo systemctl restart nginx")).toBe(true);
    expect(isDangerousProdCommand("docker system prune -f")).toBe(true);
    expect(isDangerousProdCommand("DROP TABLE users;")).toBe(true);
    expect(isDangerousProdCommand("reboot")).toBe(true);
  });

  it("allows safe read-only commands", () => {
    expect(isDangerousProdCommand("df -h")).toBe(false);
    expect(isDangerousProdCommand("systemctl status nginx")).toBe(false);
    expect(isDangerousProdCommand("tail -n 50 /var/log/syslog")).toBe(false);
    expect(isDangerousProdCommand("docker ps")).toBe(false);
  });
});
