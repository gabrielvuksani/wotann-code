import {
  RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS,
  isRpcCompanionBootstrapExemptMethod,
} from "./rpc-protocol.js";

export const AUTH_EXEMPT_METHODS: ReadonlySet<string> = new Set(
  RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS,
);

export function isAuthExemptMethod(method: string): boolean {
  return isRpcCompanionBootstrapExemptMethod(method);
}
