import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WotannRuntime } from "../../src/core/runtime.js";
import { KairosRPCHandler } from "../../src/daemon/kairos-rpc.js";

describe("KairosRPCHandler taint approval broker lifecycle", () => {
  const dirs: string[] = [];
  const handlers: KairosRPCHandler[] = [];
  const runtimes: WotannRuntime[] = [];

  afterEach(() => {
    for (const handler of handlers.splice(0)) handler.dispose();
    for (const runtime of runtimes.splice(0)) runtime.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function buildRuntime(): WotannRuntime {
    const dir = mkdtempSync(join(tmpdir(), "wotann-daemon-taint-"));
    dirs.push(dir);
    const runtime = new WotannRuntime({ workingDir: dir });
    runtimes.push(runtime);
    return runtime;
  }

  function buildHandler(): KairosRPCHandler {
    const handler = new KairosRPCHandler();
    handlers.push(handler);
    return handler;
  }

  it("installs a queue-backed broker on the attached runtime", async () => {
    const runtime = buildRuntime();
    const handler = buildHandler();
    handler.setRuntime(runtime);
    runtime.registerInboundTaintSource("deploy-target-42");

    const pending = runtime.getTaintApprovalCoordinator().authorize({
      sessionId: runtime.getSession().id,
      action: {
        tool: "Bash",
        args: { command: "echo deploy-target-42" },
        cwd: runtime.getWorkingDir(),
      },
    });
    const record = handler.getApprovalQueue().pending()[0];
    expect(record?.payload.kind).toBe("taint-sink");
    handler.getApprovalQueue().decide({
      approvalId: record!.approvalId,
      decision: "allow",
      deciderDeviceId: "phone-1",
    });

    expect((await pending).authorized).toBe(true);
  });

  it("closes the runtime-owned snippet store handle on shutdown", () => {
    const runtime = buildRuntime();
    const snippetStore = runtime.getSnippetStore();
    expect(snippetStore?.healthCheck()).toBe(true);

    runtime.close();

    expect(snippetStore?.healthCheck()).toBe(false);
  });

  it("denies unresolved approvals when the handler is disposed", async () => {
    const runtime = buildRuntime();
    const handler = buildHandler();
    handler.setRuntime(runtime);
    runtime.registerInboundTaintSource("deploy-target-42");

    const pending = runtime.getTaintApprovalCoordinator().authorize({
      sessionId: runtime.getSession().id,
      action: {
        tool: "Bash",
        args: { command: "echo deploy-target-42" },
        cwd: runtime.getWorkingDir(),
      },
    });
    expect(handler.getApprovalQueue().pending()).toHaveLength(1);

    handler.dispose();

    expect((await pending).authorized).toBe(false);
  });

  it("denies unresolved approvals when the attached runtime is replaced", async () => {
    const first = buildRuntime();
    const second = buildRuntime();
    const handler = buildHandler();
    handler.setRuntime(first);
    first.registerInboundTaintSource("deploy-target-42");

    const pending = first.getTaintApprovalCoordinator().authorize({
      sessionId: first.getSession().id,
      action: {
        tool: "Bash",
        args: { command: "echo deploy-target-42" },
        cwd: first.getWorkingDir(),
      },
    });
    expect(handler.getApprovalQueue().pending()).toHaveLength(1);

    handler.setRuntime(second);

    expect((await pending).authorized).toBe(false);
  });
});
