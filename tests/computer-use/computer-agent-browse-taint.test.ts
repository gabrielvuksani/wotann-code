import { describe, expect, it, vi } from "vitest";
import { ComputerUseAgent } from "../../src/computer-use/computer-agent.js";

describe("ComputerUseAgent.browseUrl taint boundary", () => {
  it("fails closed before browser launch when no taint authorizer is wired", async () => {
    const agent = new ComputerUseAgent();

    const result = await agent.browseUrl("https://example.com/");

    expect(result.page.success).toBe(false);
    expect(result.page.error).toMatch(/taint substrate is unavailable/i);
  });

  it("binds direct browser navigation to the exact URL before launch", async () => {
    const authorizeTaintAction = vi.fn(async () => ({
      ok: false as const,
      reason: "blocked-test",
    }));
    const agent = new ComputerUseAgent({
      authorizeTaintAction,
      taintCwd: "/work",
    });

    const result = await agent.browseUrl("https://example.com/");

    expect(result.page.success).toBe(false);
    expect(result.page.error).toMatch(/blocked-test/i);
    expect(authorizeTaintAction).toHaveBeenCalledWith({
      tool: "browser.navigate",
      args: { url: "https://example.com/" },
      cwd: "/work",
    });
  });
});
