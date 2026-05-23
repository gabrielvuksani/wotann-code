import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAgentTool } from "../../src/tools/agent-tools.js";
import { SandboxSessionLifecycle } from "../../src/sandbox/session-lifecycle.js";
import type {
  ContainerInfo,
  ExecutionResult,
  SandboxConfig,
  SandboxProvider,
} from "../../src/sandbox/docker-backend.js";

class FakeSandboxProvider implements SandboxProvider {
  readonly tier = "docker" as const;
  created: SandboxConfig[] = [];
  executed: Array<{ containerId: string; command: string; workdir?: string }> = [];
  destroyed: string[] = [];

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async createContainer(config: SandboxConfig): Promise<string> {
    this.created.push(config);
    return `container-${this.created.length}`;
  }

  async executeInContainer(
    containerId: string,
    command: string,
    workdir?: string,
  ): Promise<ExecutionResult> {
    this.executed.push({ containerId, command, workdir });
    return {
      exitCode: command.includes("fail") ? 2 : 0,
      stdout: `docker:${command}`,
      stderr: command.includes("fail") ? "boom" : "",
      durationMs: 7,
      oomKilled: false,
    };
  }

  async destroyContainer(containerId: string): Promise<void> {
    this.destroyed.push(containerId);
  }

  listContainers(): readonly ContainerInfo[] {
    return [];
  }
}

describe("TUI agent tools", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "wotann-agent-tools-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "app.ts"), "const needle = true;\n");
    writeFileSync(join(root, "README.md"), "needle in docs\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("Grep falls back to the Node walker when ripgrep is unavailable", async () => {
    vi.stubEnv("PATH", "");

    const result = await executeAgentTool(
      "Grep",
      { pattern: "needle", path: root, glob: "*.ts" },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).toContain("src/app.ts:1:const needle = true;");
    expect(result).toContain("node-fallback");
    expect(result).not.toContain("README.md");
  });

  it("Bash routes through the sandbox executor by default", async () => {
    const result = await executeAgentTool(
      "Bash",
      { command: "printf sandbox-ok" },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).toContain("sandbox-ok");
    expect(result).toContain("[sandbox:");
  });

  it("Bash can run inside an injected long-lived Docker sandbox session", async () => {
    const provider = new FakeSandboxProvider();
    const lifecycle = new SandboxSessionLifecycle({ provider });

    const first = await executeAgentTool(
      "Bash",
      { command: "npm test", sandbox_mode: "docker-session", allow_network: true },
      {
        workingDir: root,
        permissionMode: "auto-approve",
        dockerSandboxSession: { lifecycle, sessionId: "agent-session-1" },
      },
    );
    const second = await executeAgentTool(
      "Bash",
      { command: "node -v", sandbox_mode: "docker-session", allow_network: true },
      {
        workingDir: root,
        permissionMode: "auto-approve",
        dockerSandboxSession: { lifecycle, sessionId: "agent-session-1" },
      },
    );
    const changed = await executeAgentTool(
      "Bash",
      { command: "printf offline", sandbox_mode: "docker-session" },
      {
        workingDir: root,
        permissionMode: "auto-approve",
        dockerSandboxSession: { lifecycle, sessionId: "agent-session-1" },
      },
    );

    expect(first).toContain("docker:npm test");
    expect(first).toContain("[sandbox: docker-session; session=agent-session-1; container=container-1");
    expect(first).toContain("recreated=no");
    expect(second).toContain("container=container-1");
    expect(second).toContain("recreated=no");
    expect(changed).toContain("container=container-2");
    expect(changed).toContain("recreated=yes");
    expect(provider.created).toHaveLength(2);
    expect(provider.created[0]?.networkPolicy).toBe("restricted");
    expect(provider.created[0]?.volumes).toEqual([
      { hostPath: root, containerPath: "/workspace", readOnly: false },
    ]);
    expect(provider.destroyed).toEqual(["container-1"]);
    expect(provider.executed).toEqual([
      { containerId: "container-1", command: "npm test", workdir: "/workspace" },
      { containerId: "container-1", command: "node -v", workdir: "/workspace" },
      { containerId: "container-2", command: "printf offline", workdir: "/workspace" },
    ]);
  });

  it("Glob falls back to the Node walker when ripgrep is unavailable", async () => {
    vi.stubEnv("PATH", "");

    const result = await executeAgentTool(
      "Glob",
      { pattern: "src/**/*.ts", path: root },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).toContain("src/app.ts");
    expect(result).toContain("node-fallback");
    expect(result).not.toContain("README.md");
  });

  it("ExitPlanMode acknowledges the plan (control tool, never [Error])", async () => {
    const result = await executeAgentTool(
      "ExitPlanMode",
      { plan: "1. read the file\n2. edit it" },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).not.toMatch(/^\[Error\]/);
    expect(result).toContain("read the file");
  });

  it("ExitPlanMode includes semantic allowed prompts", async () => {
    const result = await executeAgentTool(
      "ExitPlanMode",
      {
        plan: "1. implement\n2. verify",
        allowedPrompts: [{ tool: "Bash", prompt: "run npm test" }],
      },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).not.toMatch(/^\[Error\]/);
    expect(result).toContain("Allowed prompts");
    expect(result).toContain("Bash: run npm test");
  });

  it("AskUserQuestion validates shape and calls the injected adapter", async () => {
    let received: unknown = null;
    const result = await executeAgentTool(
      "AskUserQuestion",
      {
        questions: [
          {
            id: "q1",
            question: "Pick a database",
            annotation: "Needed before migrations",
            options: [
              { id: "pg", label: "PostgreSQL", preview: "CREATE TABLE users (...)" },
              { id: "sqlite", label: "SQLite" },
            ],
          },
        ],
      },
      {
        workingDir: root,
        permissionMode: "auto-approve",
        askUserQuestion: async (request) => {
          received = request;
          return {
            answers: [{ questionId: "q1", optionIds: ["pg"], annotation: "Use managed Postgres" }],
          };
        },
      },
    );

    expect(result).not.toMatch(/^\[Error\]/);
    expect(result).toContain("Pick a database");
    expect(result).toContain("PostgreSQL (pg)");
    expect(result).toContain("Use managed Postgres");
    expect(received).toEqual({
      questions: [
        {
          id: "q1",
          question: "Pick a database",
          annotation: "Needed before migrations",
          options: [
            { id: "pg", label: "PostgreSQL", preview: "CREATE TABLE users (...)" },
            { id: "sqlite", label: "SQLite" },
          ],
        },
      ],
    });
  });

  it("AskUserQuestion fails closed when no adapter is wired", async () => {
    const result = await executeAgentTool(
      "AskUserQuestion",
      {
        questions: [
          {
            id: "q1",
            question: "Continue?",
            options: [
              { id: "yes", label: "Yes" },
              { id: "no", label: "No" },
            ],
          },
        ],
      },
      { workingDir: root, permissionMode: "auto-approve" },
    );
    expect(result).toMatch(/^\[Error\] AskUserQuestion/);
  });

  it("NotebookRead extracts cell sources from a .ipynb", async () => {
    const nb = {
      cells: [
        { cell_type: "markdown", source: ["# Title\n"] },
        { cell_type: "code", source: ["print('hi')\n", "x = 1"] },
      ],
    };
    writeFileSync(join(root, "n.ipynb"), JSON.stringify(nb));

    const result = await executeAgentTool(
      "NotebookRead",
      { file_path: join(root, "n.ipynb") },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).not.toMatch(/^\[Error\]/);
    expect(result).toContain("# Title");
    expect(result).toContain("print('hi')");
    expect(result).toContain("x = 1");
  });

  it("NotebookRead fails closed (string, not throw) on a non-notebook file", async () => {
    writeFileSync(join(root, "bad.ipynb"), "not json at all");
    const result = await executeAgentTool(
      "NotebookRead",
      { file_path: join(root, "bad.ipynb") },
      { workingDir: root, permissionMode: "auto-approve" },
    );
    expect(result).toMatch(/^\[Error\] NotebookRead/);
  });

  it("NotebookEdit replaces a cell's source and persists valid .ipynb", async () => {
    const nb = {
      nbformat: 4,
      nbformat_minor: 5,
      cells: [
        { cell_type: "code", source: ["print('old')"] },
        { cell_type: "markdown", source: ["# keep me\n"] },
      ],
    };
    const p = join(root, "edit.ipynb");
    writeFileSync(p, JSON.stringify(nb));

    const result = await executeAgentTool(
      "NotebookEdit",
      { file_path: p, cell_index: 0, new_source: "print('new')" },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).not.toMatch(/^\[Error\]/);
    // Round-trips as valid JSON with the edit applied + other cell intact.
    const after = JSON.parse(readFileSync(p, "utf-8"));
    expect(after.cells[0].source).toBe("print('new')");
    expect(after.cells[1].cell_type).toBe("markdown");
    expect(after.nbformat).toBe(4);
  });

  it("NotebookEdit fails closed on an out-of-range cell index", async () => {
    const p = join(root, "oor.ipynb");
    writeFileSync(p, JSON.stringify({ cells: [{ cell_type: "code", source: [""] }] }));
    const result = await executeAgentTool(
      "NotebookEdit",
      { file_path: p, cell_index: 9, new_source: "x" },
      { workingDir: root, permissionMode: "auto-approve" },
    );
    expect(result).toMatch(/^\[Error\] NotebookEdit/);
  });

  it("WebSearch returns results when a search backend is injected", async () => {
    const result = await executeAgentTool(
      "WebSearch",
      { query: "wotann agent harness" },
      {
        workingDir: root,
        permissionMode: "auto-approve",
        webSearch: async (q: string) => `hit-for:${q}`,
      },
    );
    expect(result).not.toMatch(/^\[Error\]/);
    expect(result).toContain("hit-for:wotann agent harness");
  });

  it("WebSearch fails closed (honest) when no backend is wired", async () => {
    const result = await executeAgentTool(
      "WebSearch",
      { query: "x" },
      { workingDir: root, permissionMode: "auto-approve" },
    );
    expect(result).toMatch(/^\[Error\] WebSearch/);
  });

  it("Task delegates to the injected sub-agent runner", async () => {
    let received: unknown = null;
    const result = await executeAgentTool(
      "Task",
      {
        prompt: "summarize foo",
        subagent_type: "reviewer",
        provider: "openai",
        model: "gpt-test",
        isolation: "none",
        max_iterations: 3,
      },
      {
        workingDir: root,
        permissionMode: "auto-approve",
        spawnTask: async (request) => {
          received = request;
          return `subagent-did:${request.prompt}`;
        },
      },
    );
    expect(result).not.toMatch(/^\[Error\]/);
    expect(result).toContain("subagent-did:summarize foo");
    expect(received).toEqual({
      prompt: "summarize foo",
      subagentType: "reviewer",
      provider: "openai",
      model: "gpt-test",
      isolation: "none",
      maxIterations: 3,
    });
  });

  it("Task fails closed (honest) when no sub-agent runner is wired", async () => {
    const result = await executeAgentTool(
      "Task",
      { prompt: "x" },
      { workingDir: root, permissionMode: "auto-approve" },
    );
    expect(result).toMatch(/^\[Error\] Task/);
  });

  it("Message sends through the injected outbound adapter", async () => {
    let received: unknown = null;
    const result = await executeAgentTool(
      "Message",
      {
        content: "Build complete",
        channel_type: "slack",
        channel_id: "C123",
        recipient_id: "U123",
        reply_to: "m1",
      },
      {
        workingDir: root,
        permissionMode: "auto-approve",
        sendMessage: async (request) => {
          received = request;
          return { ok: true, channelType: "slack", channelId: "C123", messageId: "out-1" };
        },
      },
    );

    expect(result).toContain("Message sent to slack/C123 (out-1)");
    expect(received).toEqual({
      content: "Build complete",
      channelType: "slack",
      channelId: "C123",
      recipientId: "U123",
      replyTo: "m1",
    });
  });

  it("Message fails closed when no outbound adapter is wired", async () => {
    const result = await executeAgentTool(
      "Message",
      { content: "hello" },
      { workingDir: root, permissionMode: "auto-approve" },
    );
    expect(result).toMatch(/^\[Error\] Message/);
  });
});
