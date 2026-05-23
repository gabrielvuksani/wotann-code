import { afterEach, describe, expect, it } from "vitest";

import { KairosRPCHandler } from "../../src/daemon/kairos-rpc.js";

const handlers: KairosRPCHandler[] = [];

afterEach(() => {
  for (const handler of handlers.splice(0)) {
    handler.dispose();
  }
});

function createHandler(): KairosRPCHandler {
  const handler = new KairosRPCHandler();
  handlers.push(handler);
  return handler;
}

async function callRpc(handler: KairosRPCHandler, method: string, params: unknown) {
  return handler.handleMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
}

describe("KairosRPCHandler build annotations", () => {
  it("persists build.annotate records in daemon state", async () => {
    const handler = createHandler();

    const response = await callRpc(handler, "build.annotate", {
      id: "ann-1",
      tabId: "preview-1",
      target: { kind: "bbox", x: 1, y: 2, w: 3, h: 4 },
      instruction: "Make the button clearer",
      timestamp: 123,
    });

    expect(response).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        ok: true,
        persisted: true,
        count: 1,
        annotation: {
          id: "ann-1",
          tabId: "preview-1",
          instruction: "Make the button clearer",
          timestamp: 123,
        },
      },
    });
  });

  it("rejects malformed build.annotate payloads", async () => {
    const handler = createHandler();

    const response = await callRpc(handler, "build.annotate", {
      tabId: "preview-1",
      target: { kind: "bbox" },
      instruction: "",
    });

    expect(response).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: {
        code: -32602,
        message: "build.annotate: 'instruction' is required",
      },
    });
  });
});
