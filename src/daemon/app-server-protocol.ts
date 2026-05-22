import { z } from "zod";

export type AppServerJsonRpcId = string | number | null;

export interface AppServerJsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: AppServerJsonRpcId;
  readonly method: string;
  readonly params?: unknown;
}

export interface AppServerJsonRpcNotification {
  readonly jsonrpc: "2.0";
  readonly method: string;
  readonly params?: unknown;
}

export interface AppServerJsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: AppServerJsonRpcId;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

export const APP_SERVER_JSONRPC_VERSION = "2.0" as const;

export const APP_SERVER_ERROR_CODES = {
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  ExperimentalApiDisabled: -32080,
} as const;

export type AppServerMethodName = `${string}/${string}`;

export interface AppServerDispatchContext {
  readonly clientId: string;
  readonly experimentalApi: boolean;
}

export interface AppServerMethod<TParams = unknown, TResult = unknown> {
  readonly method: AppServerMethodName;
  readonly paramsSchema: z.ZodType<TParams>;
  readonly experimental?: boolean;
  readonly handler: (params: TParams, context: AppServerDispatchContext) => Promise<TResult> | TResult;
}

export interface AppServerRegistry {
  readonly methods: ReadonlyMap<AppServerMethodName, AppServerMethod>;
}

export function defineAppServerMethod<TParams, TResult>(
  method: AppServerMethod<TParams, TResult>,
): AppServerMethod<TParams, TResult> {
  validateNamespacedMethod(method.method);
  return method;
}

export function createAppServerRegistry(
  methods: readonly AppServerMethod[],
): AppServerRegistry {
  const map = new Map<AppServerMethodName, AppServerMethod>();
  for (const method of methods) {
    validateNamespacedMethod(method.method);
    if (map.has(method.method)) {
      throw new Error(`Duplicate app-server method: ${method.method}`);
    }
    map.set(method.method, method);
  }
  return { methods: map };
}

export async function dispatchAppServerRequest(
  registry: AppServerRegistry,
  request: AppServerJsonRpcRequest,
  context: AppServerDispatchContext,
): Promise<AppServerJsonRpcResponse> {
  if (request.jsonrpc !== APP_SERVER_JSONRPC_VERSION || typeof request.method !== "string") {
    return errorResponse(request.id, APP_SERVER_ERROR_CODES.InvalidRequest, "Invalid JSON-RPC request");
  }
  if (!isNamespacedMethod(request.method)) {
    return errorResponse(
      request.id,
      APP_SERVER_ERROR_CODES.MethodNotFound,
      `Method must use <resource>/<method> namespace: ${request.method}`,
    );
  }
  const method = registry.methods.get(request.method);
  if (!method) {
    return errorResponse(
      request.id,
      APP_SERVER_ERROR_CODES.MethodNotFound,
      `Unknown app-server method: ${request.method}`,
    );
  }
  if (method.experimental && !context.experimentalApi) {
    return errorResponse(
      request.id,
      APP_SERVER_ERROR_CODES.ExperimentalApiDisabled,
      `Experimental API is disabled for method: ${request.method}`,
    );
  }
  const parsed = method.paramsSchema.safeParse(request.params ?? {});
  if (!parsed.success) {
    return errorResponse(request.id, APP_SERVER_ERROR_CODES.InvalidParams, "Invalid params", parsed.error.issues);
  }
  try {
    return { jsonrpc: "2.0", id: request.id, result: await method.handler(parsed.data, context) };
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error && typeof error.code === "number"
        ? error.code
        : APP_SERVER_ERROR_CODES.InternalError;
    const data = error && typeof error === "object" && "data" in error ? error.data : undefined;
    return errorResponse(
      request.id,
      code,
      error instanceof Error ? error.message : String(error),
      data,
    );
  }
}

export function makeAppServerNotification(
  method: AppServerMethodName,
  params?: unknown,
): AppServerJsonRpcNotification {
  validateNamespacedMethod(method);
  return params === undefined
    ? { jsonrpc: "2.0", method }
    : { jsonrpc: "2.0", method, params };
}

export function isNamespacedMethod(method: string): method is AppServerMethodName {
  const parts = method.split("/");
  return parts.length === 2 && parts.every((part) => /^[a-z][A-Za-z0-9_.-]*$/.test(part));
}

function validateNamespacedMethod(method: string): asserts method is AppServerMethodName {
  if (!isNamespacedMethod(method)) {
    throw new Error(`App-server method must be <resource>/<method>: ${method}`);
  }
}

function errorResponse(
  id: AppServerJsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): AppServerJsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}
