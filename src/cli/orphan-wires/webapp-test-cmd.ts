/**
 * `wotann ow webapp-test <verb>` — webapp testing lifecycle helper CLI.
 *
 * Wires src/testing/webapp-server-lifecycle.ts to a discoverable user
 * surface — closes the partial-museum gap flagged by the deep audit.
 *
 * Verbs:
 *   wotann ow webapp-test serve --command <cmd> [--args <a,b,c>]
 *                                [--port <n>] [--url <u>]
 *                                [--ready-timeout-ms <n>] [--cwd <dir>]
 *     Spawns the dev server, waits for it to become reachable, then
 *     prints the handle info as JSON and waits for SIGTERM.
 *
 *   wotann ow webapp-test smoke --command <cmd> [opts]
 *     One-shot: starts the server, waits for ready, prints "OK", then
 *     stops cleanly. Exit 0 if server became ready, 1 otherwise.
 */

import type { Command } from "commander";
import {
  startServer,
  withServer,
  type ServerLifecycleConfig,
} from "../../testing/webapp-server-lifecycle.js";

interface ServeOpts {
  readonly command?: string;
  readonly args?: string;
  readonly port?: string;
  readonly url?: string;
  readonly readyTimeoutMs?: string;
  readonly cwd?: string;
}

function parseConfig(opts: ServeOpts): ServerLifecycleConfig {
  if (!opts.command) {
    process.stderr.write("--command <cmd> is required\n");
    process.exit(2);
  }
  const args = opts.args
    ? opts.args
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [];
  const config: ServerLifecycleConfig = {
    command: opts.command,
    args,
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.port ? { waitForPort: Number.parseInt(opts.port, 10) } : {}),
    ...(opts.url ? { waitForUrl: opts.url } : {}),
    ...(opts.readyTimeoutMs ? { readyTimeoutMs: Number.parseInt(opts.readyTimeoutMs, 10) } : {}),
  };
  return config;
}

async function runServe(opts: ServeOpts): Promise<void> {
  const config = parseConfig(opts);
  const result = await startServer(config);
  if (!result.ok) {
    process.stderr.write(`startServer failed: ${result.error}\n`);
    process.exit(1);
  }
  const { handle } = result;
  process.stdout.write(`${JSON.stringify({ pid: handle.pid, port: handle.port }, null, 2)}\n`);
  // Forward SIGINT/SIGTERM to graceful stop.
  const stop = async (): Promise<never> => {
    await handle.stop();
    const exit = await handle.waitExit();
    process.exit(exit.exitCode ?? 0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // Block forever — server runs until SIGTERM.
  await new Promise<void>(() => {});
}

async function runSmoke(opts: ServeOpts): Promise<void> {
  const config = parseConfig(opts);
  const r = await withServer(config, async () => "ok");
  if (!r.ok) {
    process.stderr.write(`smoke failed: ${r.error}\n`);
    if (r.stdout) process.stderr.write(`STDOUT:\n${r.stdout}\n`);
    if (r.stderr) process.stderr.write(`STDERR:\n${r.stderr}\n`);
    process.exit(1);
  }
  process.stdout.write("OK\n");
  process.exit(0);
}

export function registerWebappTestWire(parent: Command): void {
  const cmd = parent
    .command("webapp-test")
    .description("Spawn dev server + wait-for-ready helpers (Anthropic webapp-testing port)");

  cmd
    .command("serve")
    .description("Spawn server, wait for ready, run until SIGTERM")
    .requiredOption("--command <cmd>", "Server command (e.g. npm)")
    .option("--args <list>", "Comma-separated args (e.g. run,dev)")
    .option("--port <n>", "Wait for TCP port to become reachable")
    .option("--url <u>", "Wait for URL to return HTTP 200")
    .option("--ready-timeout-ms <n>", "Ready timeout (default 30000)")
    .option("--cwd <dir>", "Working directory")
    .action(async (opts: ServeOpts) => {
      try {
        await runServe(opts);
      } catch (err) {
        process.stderr.write(`serve failed: ${(err as Error).message}\n`);
        process.exit(1);
      }
    });

  cmd
    .command("smoke")
    .description("Start server, wait for ready, print OK, stop cleanly")
    .requiredOption("--command <cmd>", "Server command")
    .option("--args <list>", "Comma-separated args")
    .option("--port <n>", "Wait for TCP port")
    .option("--url <u>", "Wait for URL")
    .option("--ready-timeout-ms <n>", "Ready timeout")
    .option("--cwd <dir>", "Working directory")
    .action(async (opts: ServeOpts) => {
      try {
        await runSmoke(opts);
      } catch (err) {
        process.stderr.write(`smoke failed: ${(err as Error).message}\n`);
        process.exit(1);
      }
    });
}
