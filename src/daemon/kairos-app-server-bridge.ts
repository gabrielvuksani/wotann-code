import { z } from "zod";
import {
  APP_SERVER_ERROR_CODES,
  createAppServerRegistry,
  defineAppServerMethod,
  dispatchAppServerRequest,
  type AppServerDispatchContext,
  type AppServerJsonRpcRequest,
  type AppServerJsonRpcResponse,
  type AppServerMethod,
  type AppServerMethodName,
  type AppServerRegistry,
} from "./app-server-protocol.js";
import type { RPCResponse, RPCStreamEvent } from "./kairos-rpc.js";
import { KairosRPCHandler } from "./kairos-rpc.js";

export const KAIROS_APP_SERVER_RESOURCE = "kairos" as const;

const ParamsSchema: z.ZodType<Readonly<Record<string, unknown>>> = z.record(
  z.string(),
  z.unknown(),
);

export interface KairosAppServerBridgeOptions {
  readonly resource?: string;
}

export function kairosRpcMethodToAppServerMethod(
  method: string,
  resource: string = KAIROS_APP_SERVER_RESOURCE,
): AppServerMethodName {
  return `${resource}/${method}` as AppServerMethodName;
}

export function appServerMethodToKairosRpcMethod(
  method: AppServerMethodName,
): string {
  return method.split("/")[1] ?? "";
}

export function createKairosAppServerRegistry(
  kairos: KairosRPCHandler,
  options: KairosAppServerBridgeOptions = {},
): AppServerRegistry {
  const resource = options.resource ?? KAIROS_APP_SERVER_RESOURCE;
  const methods: AppServerMethod[] = kairos.getMethods().map((method): AppServerMethod => {
    const appMethod = kairosRpcMethodToAppServerMethod(method, resource);
    return defineAppServerMethod<Readonly<Record<string, unknown>>, unknown>({
      method: appMethod,
      paramsSchema: ParamsSchema,
      handler: async (params, context) =>
        dispatchKairosViaAppServer(kairos, method, params, context),
    }) as unknown as AppServerMethod;
  });
  return createAppServerRegistry(methods);
}

export async function dispatchKairosAppServerRequest(
  kairos: KairosRPCHandler,
  request: AppServerJsonRpcRequest,
  context: AppServerDispatchContext,
  options: KairosAppServerBridgeOptions = {},
): Promise<AppServerJsonRpcResponse> {
  return dispatchAppServerRequest(createKairosAppServerRegistry(kairos, options), request, context);
}

async function dispatchKairosViaAppServer(
  kairos: KairosRPCHandler,
  method: string,
  params: Readonly<Record<string, unknown>>,
  context: AppServerDispatchContext,
): Promise<unknown> {
  const response = await kairos.handleMessage(
    JSON.stringify({
      jsonrpc: "2.0",
      id: `${context.clientId}:${method}`,
      method,
      params,
    }),
  );

  if (isAsyncIterable<RPCStreamEvent>(response)) {
    const events: RPCStreamEvent[] = [];
    for await (const event of response) events.push(event);
    return { stream: events };
  }

  if (response.error) {
    throw Object.assign(new Error(response.error.message), {
      code: response.error.code ?? APP_SERVER_ERROR_CODES.InternalError,
      data: response.error.data,
    });
  }
  return response.result;
}

function isAsyncIterable<T>(value: unknown): value is AsyncIterable<T> {
  return Boolean(value && typeof value === "object" && Symbol.asyncIterator in value);
}
