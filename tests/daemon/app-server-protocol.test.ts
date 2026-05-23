import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  APP_SERVER_ERROR_CODES,
  createAppServerRegistry,
  defineAppServerMethod,
  dispatchAppServerRequest,
  isNamespacedMethod,
  makeAppServerNotification,
} from "../../src/daemon/app-server-protocol.js";

describe("app-server JSON-RPC protocol", () => {
  it("requires <resource>/<method> namespacing", () => {
    expect(isNamespacedMethod("session/start")).toBe(true);
    expect(isNamespacedMethod("session.start")).toBe(false);
    expect(() => makeAppServerNotification("bad" as "bad/method")).toThrow(/resource/);
  });

  it("dispatches registered JSON-RPC v2 methods with zod params", async () => {
    const registry = createAppServerRegistry([
      defineAppServerMethod({
        method: "session/start",
        paramsSchema: z.object({ cwd: z.string() }),
        handler: (params, ctx) => ({ sessionId: `${ctx.clientId}:${params.cwd}` }),
      }),
    ]);

    const response = await dispatchAppServerRequest(
      registry,
      { jsonrpc: "2.0", id: 1, method: "session/start", params: { cwd: "/repo" } },
      { clientId: "desktop", experimentalApi: false },
    );

    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { sessionId: "desktop:/repo" },
    });
  });

  it("fails closed for invalid params and unknown methods", async () => {
    const registry = createAppServerRegistry([
      defineAppServerMethod({
        method: "session/start",
        paramsSchema: z.object({ cwd: z.string() }),
        handler: () => ({ ok: true }),
      }),
    ]);

    const invalid = await dispatchAppServerRequest(
      registry,
      { jsonrpc: "2.0", id: 1, method: "session/start", params: { cwd: 123 } },
      { clientId: "ios", experimentalApi: false },
    );
    const unknown = await dispatchAppServerRequest(
      registry,
      { jsonrpc: "2.0", id: 2, method: "missing/run", params: {} },
      { clientId: "ios", experimentalApi: false },
    );

    expect(invalid.error?.code).toBe(APP_SERVER_ERROR_CODES.InvalidParams);
    expect(unknown.error?.code).toBe(APP_SERVER_ERROR_CODES.MethodNotFound);
  });

  it("gates experimental_api methods per client", async () => {
    const registry = createAppServerRegistry([
      defineAppServerMethod({
        method: "sandbox/manifest",
        experimental: true,
        paramsSchema: z.object({}),
        handler: () => ({ ok: true }),
      }),
    ]);

    const blocked = await dispatchAppServerRequest(
      registry,
      { jsonrpc: "2.0", id: "a", method: "sandbox/manifest", params: {} },
      { clientId: "client-a", experimentalApi: false },
    );
    const allowed = await dispatchAppServerRequest(
      registry,
      { jsonrpc: "2.0", id: "b", method: "sandbox/manifest", params: {} },
      { clientId: "client-b", experimentalApi: true },
    );

    expect(blocked.error?.code).toBe(APP_SERVER_ERROR_CODES.ExperimentalApiDisabled);
    expect(allowed.result).toEqual({ ok: true });
  });

  it("rejects duplicate method registration", () => {
    const method = defineAppServerMethod({
      method: "session/start",
      paramsSchema: z.object({}),
      handler: () => ({}),
    });

    expect(() => createAppServerRegistry([method, method])).toThrow(/Duplicate/);
  });
});
