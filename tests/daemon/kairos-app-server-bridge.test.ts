import { describe, expect, it } from "vitest";
import {
  APP_SERVER_ERROR_CODES,
  dispatchAppServerRequest,
} from "../../src/daemon/app-server-protocol.js";
import {
  appServerMethodToKairosRpcMethod,
  createKairosAppServerRegistry,
  dispatchKairosAppServerRequest,
  kairosRpcMethodToAppServerMethod,
} from "../../src/daemon/kairos-app-server-bridge.js";
import { KairosRPCHandler } from "../../src/daemon/kairos-rpc.js";

describe("KAIROS app-server bridge", () => {
  it("maps every live daemon RPC handler into the app-server namespace", () => {
    const kairos = new KairosRPCHandler();
    const registry = createKairosAppServerRegistry(kairos);

    expect(registry.methods.size).toBe(kairos.getMethods().length);
    expect(registry.methods.has("kairos/status")).toBe(true);
    expect(registry.methods.has("kairos/sandbox.session.exec")).toBe(true);
    expect(appServerMethodToKairosRpcMethod("kairos/sandbox.session.exec")).toBe("sandbox.session.exec");
    expect(kairosRpcMethodToAppServerMethod("status")).toBe("kairos/status");
  });

  it("dispatches a namespaced app-server request through the KAIROS JSON-RPC handler", async () => {
    const response = await dispatchKairosAppServerRequest(
      new KairosRPCHandler(),
      { jsonrpc: "2.0", id: "app-1", method: "kairos/status", params: {} },
      { clientId: "desktop", experimentalApi: false },
    );

    expect(response.jsonrpc).toBe("2.0");
    expect(response.id).toBe("app-1");
    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({ status: "stopped" });
  });

  it("preserves dispatch-boundary invalid params as app-server JSON-RPC errors", async () => {
    const response = await dispatchKairosAppServerRequest(
      new KairosRPCHandler(),
      { jsonrpc: "2.0", id: 1, method: "kairos/status", params: ["bad"] },
      { clientId: "ios", experimentalApi: false },
    );

    expect(response.error?.code).toBe(APP_SERVER_ERROR_CODES.InvalidParams);
    expect(response.error?.message).toContain("Invalid params");
  });

  it("preserves KAIROS handler errors through the app-server envelope", async () => {
    const registry = createKairosAppServerRegistry(new KairosRPCHandler());
    const response = await dispatchAppServerRequest(
      registry,
      { jsonrpc: "2.0", id: 2, method: "kairos/sandbox.session.exec", params: {} },
      { clientId: "desktop", experimentalApi: false },
    );

    expect(response.error?.code).toBe(APP_SERVER_ERROR_CODES.InvalidParams);
    expect(response.error?.message).toContain("sessionId");
  });
});
