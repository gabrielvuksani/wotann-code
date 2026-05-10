import { describe, expect, it } from "vitest";
import {
  introspect,
  renderSummaryMarkdown,
  renderSummaryText,
  type IntrospectFs,
} from "../../src/intelligence/harness-introspect.js";

function makeFs(files: Readonly<Record<string, string>>): IntrospectFs {
  return {
    async readFile(path) {
      const v = files[path];
      if (v === undefined) throw new Error(`ENOENT: ${path}`);
      return v;
    },
    async readdir(path) {
      const prefix = path.endsWith("/") ? path : `${path}/`;
      const out = new Set<string>();
      for (const k of Object.keys(files)) {
        if (k.startsWith(prefix)) {
          const tail = k.slice(prefix.length);
          const segment = tail.split("/")[0];
          if (segment) out.add(segment);
        }
      }
      return [...out];
    },
    async stat(path) {
      if (path in files) {
        return { isFile: () => true, isDirectory: () => false };
      }
      const prefix = path.endsWith("/") ? path : `${path}/`;
      for (const k of Object.keys(files)) {
        if (k.startsWith(prefix)) return { isFile: () => false, isDirectory: () => true };
      }
      throw new Error(`ENOENT: ${path}`);
    },
  };
}

const ROOT = "/work";

describe("introspect — basic shape", () => {
  it("returns a structured summary even on empty workspace", async () => {
    const fs = makeFs({});
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.workspaceRoot).toBe(ROOT);
    expect(r.providers.totalProviders).toBeGreaterThan(0);
    expect(r.freeTier.zeroConfigReady).toHaveLength(0);
    expect(r.capabilities.hasComputerUse).toBe(false);
  });

  it("reads version from package.json", async () => {
    const fs = makeFs({
      [`${ROOT}/package.json`]: JSON.stringify({ version: "1.2.3" }),
    });
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.version).toBe("1.2.3");
  });

  it("falls back to 0.0.0 on missing package.json", async () => {
    const fs = makeFs({});
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.version).toBe("0.0.0");
  });
});

describe("introspect — providers", () => {
  it("flags provider as configured when env key present", async () => {
    const fs = makeFs({});
    const r = await introspect({
      workspaceRoot: ROOT,
      fs,
      env: { ANTHROPIC_API_KEY: "sk-test", OPENAI_API_KEY: "sk-test" },
    });
    expect(r.providers.configured).toContain("anthropic");
    expect(r.providers.configured).toContain("openai");
  });

  it("ignores empty env value", async () => {
    const fs = makeFs({});
    const r = await introspect({
      workspaceRoot: ROOT,
      fs,
      env: { ANTHROPIC_API_KEY: "" },
    });
    expect(r.providers.configured).not.toContain("anthropic");
  });

  it("detects public-tier providers from filesystem", async () => {
    const fs = makeFs({
      [`${ROOT}/src/providers/public-tier/pollinations.ts`]: "x",
      [`${ROOT}/src/providers/public-tier/llm7.ts`]: "x",
      [`${ROOT}/src/providers/public-tier/horde.ts`]: "x",
    });
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.providers.publicTier).toContain("pollinations");
    expect(r.providers.publicTier).toContain("llm7");
    expect(r.providers.publicTier).toContain("horde");
  });
});

describe("introspect — freeTier", () => {
  it("reports zero-config when public-tier providers exist", async () => {
    const fs = makeFs({
      [`${ROOT}/src/providers/public-tier/pollinations.ts`]: "x",
      [`${ROOT}/src/providers/public-tier/llm7.ts`]: "x",
    });
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.freeTier.zeroConfigReady).toContain("pollinations");
    expect(r.freeTier.zeroConfigReady).toContain("llm7");
    expect(r.freeTier.estimatedFreeReqPerMonth).toBeGreaterThan(0);
  });

  it("reports single-key-ready providers", async () => {
    const fs = makeFs({});
    const r = await introspect({
      workspaceRoot: ROOT,
      fs,
      env: { ANTHROPIC_API_KEY: "sk-test" },
    });
    const ant = r.freeTier.singleKeyReady.find((s) => s.id === "anthropic");
    expect(ant).toBeDefined();
    expect(ant?.envVar).toBe("ANTHROPIC_API_KEY");
  });
});

describe("introspect — capabilities", () => {
  it("flags capabilities present on disk", async () => {
    const fs = makeFs({
      [`${ROOT}/src/computer-use/computer-agent.ts`]: "function recoverWithZoom() {}",
      [`${ROOT}/src/computer-use/virtual-cursor-pool.ts`]: "x",
      [`${ROOT}/src/orchestration/multi-model-arena.ts`]: "x",
      [`${ROOT}/src/security/credential-broker.ts`]: "x",
    });
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.capabilities.hasComputerUse).toBe(true);
    expect(r.capabilities.hasVirtualCursor).toBe(true);
    expect(r.capabilities.hasMultiModelArena).toBe(true);
    expect(r.capabilities.hasCredentialBroker).toBe(true);
    expect(r.capabilities.hasZoomRecovery).toBe(true);
  });

  it("flags hasZoomRecovery=false when computer-agent missing the helper", async () => {
    const fs = makeFs({
      [`${ROOT}/src/computer-use/computer-agent.ts`]: "function unrelated() {}",
    });
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.capabilities.hasZoomRecovery).toBe(false);
  });

  it("absent files map to false", async () => {
    const fs = makeFs({});
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.capabilities.hasMemoryMcp).toBe(false);
    expect(r.capabilities.hasMacosSeatbelt).toBe(false);
  });
});

describe("introspect — CLI + MCP + skills", () => {
  it("counts orphan-wire commands by file pattern", async () => {
    const fs = makeFs({
      [`${ROOT}/src/cli/orphan-wires/index.ts`]: "x",
      [`${ROOT}/src/cli/orphan-wires/arena-cmd.ts`]: "x",
      [`${ROOT}/src/cli/orphan-wires/patch-cmd.ts`]: "x",
      [`${ROOT}/src/cli/orphan-wires/integrations-cmd.ts`]: "x",
    });
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.cliSurface.orphanWireCount).toBe(3);
  });

  it("counts MCP protocol handlers via case statements + tool entries", async () => {
    const fs = makeFs({
      [`${ROOT}/src/mcp/mcp-server.ts`]:
        'case "initialize": case "tools/list": case "tools/call":',
      [`${ROOT}/src/mcp/tool-loader.ts`]:
        '{ name: "memory_search", description: "x" }, { name: "find_symbol", description: "y" }',
    });
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    // 3 protocol cases + 2 tool-loader entries
    expect(r.mcpTools.registeredHandlerCount).toBe(5);
  });

  it("counts markdown skills across discovered dirs", async () => {
    const fs = makeFs({
      [`${ROOT}/skills/foo.md`]: "x",
      [`${ROOT}/skills/bar.md`]: "x",
      [`${ROOT}/skills/notamd.txt`]: "x",
      [`${ROOT}/.wotann/skills/baz.md`]: "x",
    });
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    expect(r.skills.totalMarkdownSkills).toBe(3);
    expect(r.skills.skillDirs).toEqual(["skills", ".wotann/skills"]);
  });
});

describe("introspect — feature flags", () => {
  it("reads env-flag toggles", async () => {
    const fs = makeFs({});
    const r = await introspect({
      workspaceRoot: ROOT,
      fs,
      env: { WOTANN_VERIFIER: "1", WOTANN_GUARDIAN: "1" },
    });
    expect(r.featureFlags.verifierAutoOn).toBe(true);
    expect(r.featureFlags.guardianEnabled).toBe(true);
    expect(r.featureFlags.skillTelemetryOff).toBe(false);
  });
});

describe("renderers", () => {
  it("renderSummaryText produces a non-empty plain-text report", async () => {
    const fs = makeFs({});
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    const text = renderSummaryText(r);
    expect(text).toContain("WOTANN");
    expect(text).toContain("PROVIDERS");
    expect(text).toContain("CAPABILITIES");
  });

  it("renderSummaryMarkdown produces a Markdown report", async () => {
    const fs = makeFs({});
    const r = await introspect({ workspaceRoot: ROOT, fs, env: {} });
    const md = renderSummaryMarkdown(r);
    expect(md).toContain("# WOTANN Self-Introspect");
    expect(md).toContain("## Capabilities");
    expect(md).toContain("- [");
  });
});
