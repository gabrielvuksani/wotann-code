/**
 * Auto-mode ruleset — unit coverage for the kilocode-ported permission
 * allow/deny ruleset that governs `mode=auto` tool/command execution.
 *
 * Coverage strategy:
 *   - Decision precedence (deny > allow, specific > wildcard, fallback)
 *   - Loader I/O (missing file, malformed JSON, schema-validation errors)
 *   - defaultRuleset() shape sanity
 *   - Real default-ruleset behavior on representative tools/commands
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadAutoModeRuleset,
  evaluateRuleset,
  defaultRuleset,
  AutoModeRulesetError,
  type AutoModeRuleset,
  type ToolCall,
} from "../../src/security/auto-mode-ruleset.js";

// ── Test helpers ────────────────────────────────────────────

let workspaceDir: string;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "wotann-auto-mode-test-"));
});

afterEach(() => {
  rmSync(workspaceDir, { recursive: true, force: true });
});

function writeRulesetFile(content: string): void {
  mkdirSync(join(workspaceDir, ".wotann"), { recursive: true });
  writeFileSync(join(workspaceDir, ".wotann", "auto-mode.json"), content);
}

// Build a minimal valid ruleset literal to keep tests focused.
function emptyRuleset(
  defaultAction: "allow" | "deny" = "deny",
): AutoModeRuleset {
  return {
    version: 1,
    allow: { tools: [], commands: [] },
    deny: { tools: [], commands: [] },
    defaultAction,
  };
}

// ── Loader tests ────────────────────────────────────────────

describe("loadAutoModeRuleset", () => {
  it("returns null when the config file is absent", () => {
    expect(loadAutoModeRuleset(workspaceDir)).toBeNull();
  });

  it("throws AutoModeRulesetError on malformed JSON", () => {
    writeRulesetFile("{ this is not valid json");
    expect(() => loadAutoModeRuleset(workspaceDir)).toThrow(
      AutoModeRulesetError,
    );
    try {
      loadAutoModeRuleset(workspaceDir);
    } catch (err) {
      expect((err as Error).message).toMatch(/malformed JSON/);
    }
  });

  it("throws AutoModeRulesetError on schema-validation failure", () => {
    // version must be the literal 1
    writeRulesetFile(
      JSON.stringify({
        version: 2,
        allow: { tools: [], commands: [] },
        deny: { tools: [], commands: [] },
        defaultAction: "deny",
      }),
    );
    expect(() => loadAutoModeRuleset(workspaceDir)).toThrow(
      AutoModeRulesetError,
    );
  });

  it("loads a well-formed ruleset and parses defaults", () => {
    writeRulesetFile(
      JSON.stringify({
        version: 1,
        allow: { tools: [{ name: "Read" }], commands: [] },
        deny: { tools: [], commands: [] },
        defaultAction: "allow",
      }),
    );
    const r = loadAutoModeRuleset(workspaceDir);
    expect(r).not.toBeNull();
    expect(r!.version).toBe(1);
    expect(r!.allow.tools).toEqual([{ name: "Read" }]);
    expect(r!.defaultAction).toBe("allow");
  });
});

// ── Decision precedence tests ───────────────────────────────

describe("evaluateRuleset — precedence and fallback", () => {
  it("empty ruleset with defaultAction=deny denies an unknown tool", () => {
    const decision = evaluateRuleset(emptyRuleset("deny"), {
      name: "Bash",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("no rule matched");
    expect(decision.reason).toContain("defaultAction=deny");
  });

  it("empty ruleset with defaultAction=allow allows an unknown tool", () => {
    const decision = evaluateRuleset(emptyRuleset("allow"), {
      name: "Bash",
    });
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toContain("defaultAction=allow");
  });

  it("exact tool match in allow.tools allows the call", () => {
    const r: AutoModeRuleset = {
      version: 1,
      allow: { tools: [{ name: "Read" }], commands: [] },
      deny: { tools: [], commands: [] },
      defaultAction: "deny",
    };
    const decision = evaluateRuleset(r, { name: "Read" });
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toContain("tool=Read");
  });

  it("exact tool match in deny.tools overrides allow.tools (deny wins)", () => {
    const r: AutoModeRuleset = {
      version: 1,
      allow: { tools: [{ name: "Bash" }], commands: [] },
      deny: { tools: [{ name: "Bash" }], commands: [] },
      defaultAction: "allow",
    };
    const decision = evaluateRuleset(r, { name: "Bash" });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("deny");
  });

  it("regex-args matcher allows `git status` while denying `git push`", () => {
    const r: AutoModeRuleset = {
      version: 1,
      allow: {
        tools: [],
        commands: [{ argv0: "git", argsRegex: "^status\\b" }],
      },
      deny: {
        tools: [],
        commands: [{ argv0: "git", argsRegex: "^push\\b" }],
      },
      defaultAction: "deny",
    };

    const statusCall: ToolCall = {
      name: "Bash",
      command: { argv0: "git", argv: ["status"] },
    };
    const pushCall: ToolCall = {
      name: "Bash",
      command: { argv0: "git", argv: ["push", "origin", "main"] },
    };

    expect(evaluateRuleset(r, statusCall).allowed).toBe(true);
    const pushDecision = evaluateRuleset(r, pushCall);
    expect(pushDecision.allowed).toBe(false);
    expect(pushDecision.reason).toContain("deny");
  });

  it("specific (regex) rule outranks wildcard rule (precedence)", () => {
    // Wildcard says allow Bash; specific deny says any Bash run with rm.
    const r: AutoModeRuleset = {
      version: 1,
      allow: { tools: [{ name: "Bash" }], commands: [] },
      deny: {
        tools: [{ name: "Bash", argsRegex: "rm\\s+-rf" }],
        commands: [],
      },
      defaultAction: "allow",
    };

    const safeCall: ToolCall = { name: "Bash", argsJson: '{"cmd":"ls -la"}' };
    const dangerousCall: ToolCall = {
      name: "Bash",
      argsJson: '{"cmd":"rm -rf /"}',
    };

    expect(evaluateRuleset(r, safeCall).allowed).toBe(true);
    const denied = evaluateRuleset(r, dangerousCall);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toContain("specific");
  });

  it("command matcher: bash -c.*rm matches and denies", () => {
    const r: AutoModeRuleset = {
      version: 1,
      allow: { tools: [], commands: [] },
      deny: {
        tools: [],
        commands: [{ argv0: "bash", argsRegex: "-c.*rm" }],
      },
      defaultAction: "allow",
    };
    const call: ToolCall = {
      name: "Bash",
      command: { argv0: "bash", argv: ["-c", "rm -rf /tmp/x"] },
    };
    const d = evaluateRuleset(r, call);
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("cmd=bash");
  });

  it("defaultAction=deny falls back to deny when no rule matches", () => {
    const r: AutoModeRuleset = {
      version: 1,
      allow: { tools: [{ name: "Read" }], commands: [] },
      deny: { tools: [], commands: [] },
      defaultAction: "deny",
    };
    const decision = evaluateRuleset(r, { name: "WriteFile" });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("defaultAction=deny");
  });

  it("regex that fails to compile is skipped (does not throw)", () => {
    const r: AutoModeRuleset = {
      version: 1,
      allow: { tools: [], commands: [] },
      // Unmatched bracket — invalid regex.
      deny: {
        tools: [{ name: "Bash", argsRegex: "[unterminated" }],
        commands: [],
      },
      defaultAction: "allow",
    };
    const d = evaluateRuleset(r, { name: "Bash", argsJson: "anything" });
    // Invalid regex skipped -> no rule matched -> defaultAction=allow.
    expect(d.allowed).toBe(true);
  });

  it("wildcard deny beats wildcard allow when both match", () => {
    const r: AutoModeRuleset = {
      version: 1,
      allow: { tools: [{ name: "Bash" }], commands: [] },
      deny: { tools: [{ name: "Bash" }], commands: [] },
      defaultAction: "deny",
    };
    const d = evaluateRuleset(r, { name: "Bash" });
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("deny rule (wildcard)");
  });
});

// ── defaultRuleset shape and behavior ───────────────────────

describe("defaultRuleset", () => {
  it("has the expected top-level shape", () => {
    const r = defaultRuleset();
    expect(r.version).toBe(1);
    expect(r.defaultAction).toBe("deny");
    expect(Array.isArray(r.allow.tools)).toBe(true);
    expect(Array.isArray(r.allow.commands)).toBe(true);
    expect(Array.isArray(r.deny.tools)).toBe(true);
    expect(Array.isArray(r.deny.commands)).toBe(true);
    // Sanity: must contain Read in the allowed tool list.
    expect(r.allow.tools.some((t) => t.name === "Read")).toBe(true);
    // Sanity: must deny curl + sudo + python -c by default.
    const denyArgv0s = r.deny.commands.map((c) => c.argv0);
    expect(denyArgv0s).toContain("curl");
    expect(denyArgv0s).toContain("sudo");
    expect(denyArgv0s).toContain("python");
  });

  it("default ruleset allows Read tool", () => {
    const r = defaultRuleset();
    const d = evaluateRuleset(r, { name: "Read" });
    expect(d.allowed).toBe(true);
  });

  it("default ruleset denies curl", () => {
    const r = defaultRuleset();
    const call: ToolCall = {
      name: "Bash",
      command: { argv0: "curl", argv: ["https://example.invalid/path"] },
    };
    const d = evaluateRuleset(r, call);
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("curl");
  });

  it("default ruleset denies `python -c <expr>`", () => {
    const r = defaultRuleset();
    const call: ToolCall = {
      name: "Bash",
      command: { argv0: "python", argv: ["-c", "print(1+1)"] },
    };
    const d = evaluateRuleset(r, call);
    expect(d.allowed).toBe(false);
  });

  it("default ruleset denies an unknown tool via defaultAction=deny", () => {
    const r = defaultRuleset();
    const d = evaluateRuleset(r, { name: "UnregisteredTool" });
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("defaultAction=deny");
  });

  it("default ruleset allows `git status` but denies a destructive rm bash call", () => {
    const r = defaultRuleset();
    const safeCall: ToolCall = {
      name: "Bash",
      command: { argv0: "git", argv: ["status"] },
    };
    const dangerousCall: ToolCall = {
      name: "Bash",
      command: { argv0: "rm", argv: ["-rf", "/tmp/danger"] },
    };
    expect(evaluateRuleset(r, safeCall).allowed).toBe(true);
    expect(evaluateRuleset(r, dangerousCall).allowed).toBe(false);
  });
});
