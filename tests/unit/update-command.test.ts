import { describe, expect, it, vi } from "vitest";

import { compareVersions, runUpdateCommand } from "../../src/cli/commands/update.js";

describe("update command", () => {
  it("compares numeric versions without a semver dependency", () => {
    expect(compareVersions("0.5.73", "0.5.74")).toBeLessThan(0);
    expect(compareVersions("v1.2.0", "1.2.0")).toBe(0);
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
  });

  it("reports up-to-date installs without running npm", async () => {
    const install = vi.fn(async () => ({ stdout: "", stderr: "" }));

    const result = await runUpdateCommand({
      currentVersion: "0.5.73",
      fetchLatest: async () => "0.5.73",
      install,
    });

    expect(result.installed).toBe(false);
    expect(install).not.toHaveBeenCalled();
    expect(result.lines.join("\n")).toContain("up to date");
  });

  it("prints the exact npm install command unless --yes is passed", async () => {
    const install = vi.fn(async () => ({ stdout: "", stderr: "" }));

    const result = await runUpdateCommand({
      currentVersion: "0.5.73",
      fetchLatest: async () => "0.5.74",
      install,
    });

    expect(result.installed).toBe(false);
    expect(install).not.toHaveBeenCalled();
    expect(result.lines).toContain("Exact command: npm install -g wotann@latest");
  });

  it("runs the injected installer only when --yes is passed", async () => {
    const install = vi.fn(async () => ({ stdout: "changed 1 package", stderr: "" }));

    const result = await runUpdateCommand({
      currentVersion: "0.5.73",
      yes: true,
      fetchLatest: async () => "0.5.74",
      install,
    });

    expect(result.installed).toBe(true);
    expect(install).toHaveBeenCalledWith("0.5.74");
    expect(result.lines.join("\n")).toContain("changed 1 package");
  });
});
