import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createPermissionDslHook,
  evaluatePermissionDsl,
  loadPermissionDslConfig,
  parsePermissionDslConfig,
} from "../../src/security/permission-dsl.js";
import { HookEngine } from "../../src/hooks/engine.js";

describe("permission DSL", () => {
  let workspace: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), "wotann-permission-dsl-"));
  });

  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("evaluates OpenCode-style wildcard command rules by specificity", () => {
    const config = parsePermissionDslConfig({
      "git *": "allow",
      "git push --force*": "deny",
      "rm *": "deny",
      "npm test*": "allow",
    });

    expect(
      evaluatePermissionDsl(config, {
        toolName: "Bash",
        toolInput: { command: "git status --short" },
      }).effect,
    ).toBe("allow");
    expect(
      evaluatePermissionDsl(config, {
        toolName: "Bash",
        toolInput: { command: "git push --force origin main" },
      }).effect,
    ).toBe("deny");
  });

  it("loads .wotann/permissions.json and defers ask decisions to approval", async () => {
    mkdirSync(join(workspace, ".wotann"), { recursive: true });
    writeFileSync(
      join(workspace, ".wotann", "permissions.json"),
      JSON.stringify({ "gh pr create*": "ask", "rm *": "deny" }),
      "utf-8",
    );
    const config = loadPermissionDslConfig(workspace);
    expect(config?.rules).toHaveLength(2);

    const hook = createPermissionDslHook({ workspaceRoot: workspace });
    const ask = await hook.handler({
      event: "PreToolUse",
      toolName: "Bash",
      toolInput: { command: "gh pr create --fill" },
    });
    expect(ask.action).toBe("defer");
    expect(ask.resolver).toBe("approval");

    const deny = await hook.handler({
      event: "PreToolUse",
      toolName: "Bash",
      toolInput: { command: "rm -rf tmp" },
    });
    expect(deny.action).toBe("block");
  });

  it("enforces through HookEngine when registered", async () => {
    const engine = new HookEngine("standard");
    engine.setDeferResolver("approval", () => ({ action: "allow" }));
    engine.register(
      createPermissionDslHook({
        workspaceRoot: workspace,
        rulesProvider: () =>
          parsePermissionDslConfig({
            "git *": "allow",
            "deploy *": "ask",
          }),
      }),
    );

    expect(
      (
        await engine.fire({
          event: "PreToolUse",
          toolName: "Bash",
          toolInput: { command: "git status" },
        })
      ).action,
    ).toBe("allow");
    expect(
      (
        await engine.fire({
          event: "PreToolUse",
          toolName: "Bash",
          toolInput: { command: "deploy production" },
        })
      ).action,
    ).toBe("allow");
  });
});
