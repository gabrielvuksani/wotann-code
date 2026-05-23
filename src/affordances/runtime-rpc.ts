import { KairosRPCHandler } from "../daemon/kairos-rpc.js";
import type { AffordanceEntry, AffordanceFilter } from "./registry.js";
import { listAffordances } from "./registry.js";

export function listKairosRpcMethods(): readonly string[] {
  const handler = new KairosRPCHandler();
  return handler.getMethods().slice().sort();
}

export function buildKairosRpcAffordances(
  methods: readonly string[] = listKairosRpcMethods(),
): readonly AffordanceEntry[] {
  return methods.map((method) => ({
    id: `daemon.rpc.${method.replaceAll(".", "-")}`,
    title: method,
    description: `KAIROS daemon JSON-RPC method: ${method}`,
    category: method.split(".")[0] ?? "rpc",
    routes: [{ surface: "daemon", kind: "rpc", command: method }],
  }));
}

export function listAffordancesWithRuntimeRpc(filter: AffordanceFilter = {}): readonly AffordanceEntry[] {
  const staticEntries = listAffordances(filter);
  const includeRpc =
    filter.kind === undefined || filter.kind === "rpc" || filter.surface === undefined || filter.surface === "daemon";
  if (!includeRpc) return staticEntries;

  const rpcEntries = buildKairosRpcAffordances().filter((entry) => {
    if (filter.surface !== undefined && !entry.routes.some((route) => route.surface === filter.surface)) {
      return false;
    }
    if (filter.kind !== undefined && !entry.routes.some((route) => route.kind === filter.kind)) {
      return false;
    }
    return true;
  });
  return [...staticEntries, ...rpcEntries];
}
