import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";

// On Windows, the `npx` binary is actually `npx.cmd`. execFileSync()
// resolves binaries via PATH but doesn't add .cmd/.bat. Use shell mode
// on Windows so the shell resolves the extension. (Tradeoff: shell mode
// is slower but the test runtime is dominated by tsx startup, not exec.)
const NPX = process.platform === "win32" ? "npx.cmd" : "npx";
// On Windows, execFileSync with .cmd files sometimes errors with EINVAL
// unless shell mode is enabled. Set the option globally for affordances
// command shell-outs.
const EXEC_OPTS_WIN = process.platform === "win32" ? { shell: true } : {};
// Hosted Windows runners can take more than 20s to cold-start npx + tsx
// during the curated parallel test job. Keep the tighter guard elsewhere.
const CLI_TIMEOUT_MS = process.platform === "win32" ? 60_000 : 20_000;

describe("wotann affordances list", () => {
  it("prints the registered CLI affordance table", () => {
    const output = execFileSync(NPX, ["tsx", "src/index.ts", "affordances", "list", "--surface", "cli"], {
      ...EXEC_OPTS_WIN,
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: CLI_TIMEOUT_MS,
      env: { ...process.env, WOTANN_NO_UPDATE_NOTIFIER: "1" },
    });

    expect(output).toContain("wotann affordances list");
    expect(output).toContain("wotann mcp serve");
  });

  it("prints JSON for TUI slash affordances", () => {
    const output = execFileSync(
      NPX,
      ["tsx", "src/index.ts", "affordances", "list", "--surface", "tui", "--kind", "slash", "--json"],
      {
        ...EXEC_OPTS_WIN,
      cwd: process.cwd(),
        encoding: "utf8",
        timeout: CLI_TIMEOUT_MS,
        env: { ...process.env, WOTANN_NO_UPDATE_NOTIFIER: "1" },
      },
    );
    const parsed = JSON.parse(output) as Array<{ id: string; routes: Array<{ command?: string }> }>;

    expect(parsed.some((entry) => entry.routes.some((route) => route.command === "/help"))).toBe(true);
    expect(parsed.some((entry) => entry.routes.some((route) => route.command === "/model-info"))).toBe(true);
  });

  it("prints registered agent tool affordances", () => {
    const output = execFileSync(NPX, ["tsx", "src/index.ts", "affordances", "list", "--kind", "tool", "--json"], {
      ...EXEC_OPTS_WIN,
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: CLI_TIMEOUT_MS,
      env: { ...process.env, WOTANN_NO_UPDATE_NOTIFIER: "1" },
    });
    const parsed = JSON.parse(output) as Array<{ routes: Array<{ command?: string }> }>;

    expect(parsed.some((entry) => entry.routes.some((route) => route.command === "Bash"))).toBe(true);
    expect(parsed.some((entry) => entry.routes.some((route) => route.command === "Task"))).toBe(true);
  });

  it("prints registered desktop palette affordances", () => {
    const output = execFileSync(
      NPX,
      ["tsx", "src/index.ts", "affordances", "list", "--surface", "desktop", "--kind", "palette", "--json"],
      {
        ...EXEC_OPTS_WIN,
      cwd: process.cwd(),
        encoding: "utf8",
        timeout: CLI_TIMEOUT_MS,
        env: { ...process.env, WOTANN_NO_UPDATE_NOTIFIER: "1" },
      },
    );
    const parsed = JSON.parse(output) as Array<{ routes: Array<{ command?: string }> }>;

    expect(parsed.some((entry) => entry.routes.some((route) => route.command === "prompt-enhance"))).toBe(true);
    expect(parsed.some((entry) => entry.routes.some((route) => route.command === "open-settings"))).toBe(true);
  });

  it("prints generated daemon RPC affordances", () => {
    const output = execFileSync(
      NPX,
      ["tsx", "src/index.ts", "affordances", "list", "--surface", "daemon", "--kind", "rpc", "--json"],
      {
        ...EXEC_OPTS_WIN,
      cwd: process.cwd(),
        encoding: "utf8",
        timeout: CLI_TIMEOUT_MS,
        env: { ...process.env, WOTANN_NO_UPDATE_NOTIFIER: "1" },
      },
    );
    const parsed = JSON.parse(output) as Array<{ routes: Array<{ command?: string }> }>;

    expect(parsed.some((entry) => entry.routes.some((route) => route.command === "status"))).toBe(true);
    expect(parsed.some((entry) => entry.routes.some((route) => route.command === "chat.send"))).toBe(true);
  });

  it("checks registered affordances for handler drift", () => {
    const output = execFileSync(NPX, ["tsx", "src/index.ts", "affordances", "check"], {
      ...EXEC_OPTS_WIN,
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: CLI_TIMEOUT_MS,
      env: { ...process.env, WOTANN_NO_UPDATE_NOTIFIER: "1" },
    });

    expect(output).toContain("PASS  tui.slash.router-coverage");
    expect(output).toContain("PASS  agent.tools.registry-coverage");
    expect(output).toContain("PASS  desktop.palette.registry-coverage");
    expect(output).toContain("PASS  desktop.shortcuts.registry-coverage");
    expect(output).toContain("PASS  desktop.tray.registry-coverage");
    expect(output).toContain("PASS  daemon.rpc.registry-coverage");
  });
});
