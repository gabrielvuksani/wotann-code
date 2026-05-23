import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../../src/memory/store.js";
import {
  createMemoryStoreLike,
  readWorkspaceGitDelta,
  resolveMcpServeSkillRoots,
  resolveMcpServeWorkspaceDir,
} from "../../src/cli/mcp-serve.js";

const NODE = process.execPath;
const TSX_PATH = join(__dirname, "../../node_modules/tsx/dist/cli.mjs");
const SRC_CLI = join(__dirname, "../../src/index.ts");

describe("wotann mcp serve CLI wire", { timeout: 90_000 }, () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-mcp-serve-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("resolves workspace from option, WOTANN_PROJECT_DIR, host project env, then cwd", () => {
    const explicit = join(tmp, "explicit");
    const wotannProject = join(tmp, "wotann-project");
    const hostProject = join(tmp, "host-project");
    mkdirSync(explicit);
    mkdirSync(wotannProject);
    mkdirSync(hostProject);

    expect(
      resolveMcpServeWorkspaceDir({
        workspace: explicit,
        env: { WOTANN_PROJECT_DIR: wotannProject, CLAUDE_PROJECT_DIR: hostProject },
        cwd: tmp,
      }),
    ).toMatchObject({ ok: true, workspaceDir: explicit, source: "option" });

    expect(
      resolveMcpServeWorkspaceDir({
        env: { WOTANN_PROJECT_DIR: wotannProject, CLAUDE_PROJECT_DIR: hostProject },
        cwd: tmp,
      }),
    ).toMatchObject({ ok: true, workspaceDir: wotannProject, source: "WOTANN_PROJECT_DIR" });

    expect(
      resolveMcpServeWorkspaceDir({
        env: { CLAUDE_PROJECT_DIR: hostProject },
        cwd: tmp,
      }),
    ).toMatchObject({ ok: true, workspaceDir: hostProject, source: "CLAUDE_PROJECT_DIR" });

    expect(resolveMcpServeWorkspaceDir({ env: {}, cwd: tmp })).toMatchObject({
      ok: true,
      workspaceDir: tmp,
      source: "cwd",
    });

    expect(
      resolveMcpServeWorkspaceDir({ workspace: join(tmp, "missing"), env: {}, cwd: tmp }),
    ).toMatchObject({ ok: false });
  });

  it("passes plugin skill roots through from WOTANN and host env vars", () => {
    const wotannRoot = join(tmp, "wotann-plugins");
    const hostRoot = join(tmp, "host-plugins");
    mkdirSync(join(wotannRoot, "skills"), { recursive: true });
    mkdirSync(hostRoot);

    expect(
      resolveMcpServeSkillRoots({
        env: { WOTANN_PLUGIN_ROOT: wotannRoot, CLAUDE_PLUGIN_ROOT: hostRoot },
        cwd: tmp,
      }),
    ).toEqual([
      { path: wotannRoot, source: "WOTANN_PLUGIN_ROOT" },
      { path: join(wotannRoot, "skills"), source: "WOTANN_PLUGIN_ROOT" },
      { path: hostRoot, source: "CLAUDE_PLUGIN_ROOT" },
    ]);
  });

  it("adapts the real MemoryStore to the MCP memory tool shim surface", () => {
    const store = new MemoryStore(join(tmp, "memory.db"));
    try {
      const adapter = createMemoryStoreLike(store);
      const inserted = adapter.insert({
        key: "/memories/projects/wotann",
        value: "MCP serve is installable.",
        sessionId: "session-1",
      });

      expect(adapter.get(inserted.id)).toMatchObject({
        id: inserted.id,
        key: "/memories/projects/wotann",
        value: "MCP serve is installable.",
      });
      expect(adapter.list("/memories/projects")).toHaveLength(1);
      expect(adapter.updateValue(inserted.id, "MCP serve is wired.")).toBe(true);
      expect(adapter.get(inserted.id)?.value).toBe("MCP serve is wired.");
      expect(adapter.remove(inserted.id)).toBe(true);
      expect(adapter.get(inserted.id)).toBeNull();
    } finally {
      store.close();
    }
  });

  it("returns a real workspace delta for MCP shadow_git_status", async () => {
    execFileSync("git", ["init"], { cwd: tmp, stdio: "ignore" });
    writeFileSync(join(tmp, "new-file.txt"), "hello\n");

    const delta = await readWorkspaceGitDelta(tmp);
    expect(delta.added).toContain("new-file.txt");
    expect(delta.modified).toEqual([]);
    expect(delta.deleted).toEqual([]);
  });

  it("boots stdio MCP and responds to initialize + tools/list", () => {
    const input = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "shutdown", params: {} },
    ]
      .map((msg) => JSON.stringify(msg))
      .join("\n");

    const stdout = execFileSync(NODE, [TSX_PATH, SRC_CLI, "mcp", "serve", "--workspace", tmp], {
      cwd: tmp,
      input: `${input}\n`,
      encoding: "utf-8",
      timeout: 60_000,
      env: {
        ...process.env,
        WOTANN_SKIP_CLI_CHECK: "1",
        WOTANN_DISABLE_PUBLIC: "1",
        ANTHROPIC_API_KEY: "",
        OPENAI_API_KEY: "",
        GEMINI_API_KEY: "",
        OLLAMA_URL: "http://localhost:99999",
      },
    });

    const responses = stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { id: number; result?: Record<string, unknown> });
    const init = responses.find((response) => response.id === 1)?.result as {
      protocolVersion?: string;
      serverInfo?: { name?: string; version?: string };
      capabilities?: Record<string, unknown>;
    };
    const tools = responses.find((response) => response.id === 2)?.result as {
      tools?: Array<{ name: string }>;
    };

    expect(init.protocolVersion).toBe("2025-11-25");
    expect(init.serverInfo?.name).toBe("wotann");
    expect(init.serverInfo?.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(init.capabilities).toHaveProperty("tools");
    expect(init.capabilities).toHaveProperty("prompts");
    expect(tools.tools?.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "mcp__wotann__memory_search",
        "mcp__wotann__memory",
        "mcp__wotann__skill_load",
        "mcp__wotann__shadow_git_status",
      ]),
    );
  });
});
