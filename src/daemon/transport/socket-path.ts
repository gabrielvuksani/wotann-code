/**
 * Daemon transport — IPC endpoint path resolution.
 *
 * Single source of truth for resolving the path the daemon listens on
 * and that CLI clients connect to. Cross-platform: returns a Windows
 * named-pipe path on win32 and a Unix domain socket path on POSIX.
 *
 * The actual server/client wiring still uses node:net's `createServer`
 * and `createConnection`, both of which accept the named-pipe path
 * natively on Windows. This module only resolves the path string —
 * connection logic lives elsewhere.
 */

import * as os from "node:os";
import * as path from "node:path";

export interface SocketPathOptions {
  readonly platform?: NodeJS.Platform;
  readonly daemonId?: string;
  readonly runtimeDir?: string;
}

/**
 * Resolve the IPC endpoint path for the daemon transport.
 * On Windows: returns a named pipe path \\\\.\\pipe\\wotann-<id>
 * On POSIX:   returns a unix domain socket path in the user's runtime dir
 */
export function resolveDaemonSocketPath(opts?: SocketPathOptions): string {
  const platform = opts?.platform ?? process.platform;
  const id = opts?.daemonId ?? "default";
  if (platform === "win32") {
    return `\\\\.\\pipe\\wotann-${id}`;
  }
  // POSIX: prefer XDG_RUNTIME_DIR if available, else os.tmpdir()
  const runtime = opts?.runtimeDir ?? process.env["XDG_RUNTIME_DIR"] ?? os.tmpdir();
  return path.join(runtime, `wotann-${id}.sock`);
}

/**
 * Is the given path a named pipe (Windows) rather than a Unix socket?
 */
export function isNamedPipe(p: string): boolean {
  return p.startsWith("\\\\.\\pipe\\") || p.startsWith("//./pipe/");
}
