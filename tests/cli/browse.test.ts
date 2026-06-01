import { describe, expect, it } from "vitest";
import { runBrowseCommand } from "../../src/cli/commands/browse.js";

describe("runBrowseCommand", () => {
  it("runs the default synthetic driver honestly as a dry-run", async () => {
    const result = await runBrowseCommand({
      task: "visit https://example.com/",
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe("complete");
    expect(result.dryRun).toBe(true);
    expect(result.stepsExecuted).toBe(1);
  });

  it("fails closed when the unwired real-driver flag is requested", async () => {
    const result = await runBrowseCommand({
      task: "visit https://example.com/",
      enableDriver: true,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.dryRun).toBe(true);
    expect(result.stepsExecuted).toBe(0);
    expect(result.error).toMatch(/not wired/i);
  });
});
