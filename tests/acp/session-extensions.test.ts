import { describe, expect, it } from "vitest";
import { AcpServer, createRecordingBus } from "../../src/acp/server.js";
import { createRuntimeAcpHandlers } from "../../src/acp/runtime-handlers.js";
import type { RuntimeDep } from "../../src/acp/runtime-handlers.js";
import type { StreamChunk } from "../../src/providers/types.js";

const runtime: RuntimeDep = {
  async *query(): AsyncGenerator<StreamChunk> {
    yield { type: "text", content: "hello from child" };
    yield { type: "done", usage: { inputTokens: 1, outputTokens: 3, totalTokens: 4 } };
  },
};

function makeServer(): AcpServer {
  const bus = createRecordingBus();
  return new AcpServer({
    handlers: createRuntimeAcpHandlers({ runtime }),
    serverInfo: { name: "wotann-test", version: "0.0.0" },
    emit: bus.send,
  });
}

async function request(server: AcpServer, id: number, method: string, params: unknown = {}) {
  return server.handleFrame(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
}

describe("ACP WOTANN session extensions", () => {
  it("lists, inspects, loads, and closes stable in-process sessions", async () => {
    const server = makeServer();
    await request(server, 1, "initialize", { protocolVersion: 1 });

    const parent = await request(server, 2, "session/new", { cwd: "/workspace" });
    const parentId = (parent?.result as { sessionId: string }).sessionId;
    const child = await request(server, 3, "session/new", {
      cwd: "/workspace/child",
      _meta: { "wotann/parentSessionId": parentId },
    });
    const childId = (child?.result as { sessionId: string }).sessionId;

    const list = await request(server, 4, "wotann/session.list");
    expect((list?.result as { sessions: Array<{ sessionId: string }> }).sessions.map((s) => s.sessionId))
      .toEqual([parentId, childId]);

    const inspect = await request(server, 5, "wotann/session.inspect", { sessionId: parentId });
    expect(inspect?.result).toMatchObject({
      session: {
        sessionId: parentId,
        cwd: "/workspace",
        closed: false,
        childSessionIds: [childId],
      },
    });

    const load = await request(server, 6, "session/load", { sessionId: childId });
    expect(load?.result).toEqual({ sessionId: childId, loaded: true });

    const prompt = await request(server, 7, "session/prompt", {
      sessionId: childId,
      prompt: [{ type: "text", text: "say hello" }],
    });
    expect(prompt?.result).toEqual({ stopReason: "end_turn" });

    const close = await request(server, 8, "wotann/session.close", { sessionId: childId });
    expect(close?.result).toEqual({ sessionId: childId, closed: true });

    const visible = await request(server, 9, "wotann/session.list");
    expect((visible?.result as { sessions: Array<{ sessionId: string }> }).sessions.map((s) => s.sessionId))
      .toEqual([parentId]);

    const includeClosed = await request(server, 10, "wotann/session.list", { includeClosed: true });
    expect(
      (includeClosed?.result as { sessions: Array<{ sessionId: string; closed: boolean }> }).sessions,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId: childId, closed: true, messageCount: 1 }),
      ]),
    );
  });

  it("allows parent sessions to message child sessions and rejects child-to-parent messaging", async () => {
    const server = makeServer();
    await request(server, 1, "initialize", { protocolVersion: 1 });

    const parent = await request(server, 2, "session/new", { cwd: "/workspace" });
    const parentId = (parent?.result as { sessionId: string }).sessionId;
    const child = await request(server, 3, "session/new", {
      cwd: "/workspace/child",
      _meta: { "wotann/parentSessionId": parentId },
    });
    const childId = (child?.result as { sessionId: string }).sessionId;

    const accepted = await request(server, 4, "wotann/session.message", {
      fromSessionId: parentId,
      targetSessionId: childId,
      prompt: [{ type: "text", text: "summarize" }],
    });
    expect(accepted?.result).toMatchObject({
      targetSessionId: childId,
      stopReason: "end_turn",
      content: "hello from child",
    });

    const refused = await request(server, 5, "wotann/session.message", {
      fromSessionId: childId,
      targetSessionId: parentId,
      prompt: [{ type: "text", text: "read parent" }],
    });
    expect(refused?.result).toMatchObject({
      targetSessionId: parentId,
      stopReason: "error",
      refused: "only ancestor sessions can message descendant sessions",
    });
  });

  it("rejects malformed WOTANN session extension params", async () => {
    const server = makeServer();
    await request(server, 1, "initialize", { protocolVersion: 1 });

    const response = await request(server, 2, "wotann/session.close", {});
    expect(response?.error?.code).toBe(-32602);
    expect(response?.error?.message).toContain("missing sessionId");
  });
});
