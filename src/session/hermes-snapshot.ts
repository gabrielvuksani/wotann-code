import { createHash } from "node:crypto";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  captureBootstrapSnapshot,
  type BootstrapSnapshot,
} from "../core/bootstrap-snapshot.js";
import { resolveWotannHome } from "../utils/wotann-home.js";

export interface HermesRuntimeSnapshot {
  readonly schemaVersion: 1;
  readonly capturedAt: string;
  readonly workspaceRoot: string;
  readonly node: {
    readonly version: string;
    readonly platform: NodeJS.Platform;
    readonly arch: string;
    readonly pid: number;
    readonly uptimeSeconds: number;
  };
  readonly bootstrap: BootstrapSnapshot;
  readonly digest: string;
}

export interface WriteHermesSnapshotOptions {
  readonly workspaceRoot: string;
  readonly outPath?: string;
  readonly wotannHome?: string;
  readonly now?: () => Date;
}

export interface WriteHermesSnapshotResult {
  readonly path: string;
  readonly snapshot: HermesRuntimeSnapshot;
}

export async function captureHermesSnapshot(options: {
  readonly workspaceRoot: string;
  readonly now?: () => Date;
}): Promise<HermesRuntimeSnapshot> {
  const capturedAt = (options.now ?? (() => new Date()))().toISOString();
  const bootstrap = await captureBootstrapSnapshot({ workspaceRoot: options.workspaceRoot });
  const unsigned = {
    schemaVersion: 1 as const,
    capturedAt,
    workspaceRoot: resolve(options.workspaceRoot),
    node: {
      version: process.version,
      platform: process.platform,
      arch: process.arch,
      pid: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
    },
    bootstrap,
  };
  const digest = createHash("sha256").update(JSON.stringify(unsigned)).digest("hex");
  return { ...unsigned, digest };
}

export async function writeHermesSnapshot(
  options: WriteHermesSnapshotOptions,
): Promise<WriteHermesSnapshotResult> {
  const snapshot = await captureHermesSnapshot({
    workspaceRoot: options.workspaceRoot,
    now: options.now,
  });
  const outPath =
    options.outPath ??
    join(
      options.wotannHome ?? resolveWotannHome(),
      "snapshots",
      `${snapshot.capturedAt.replace(/[:.]/g, "-")}-${snapshot.digest.slice(0, 12)}.json`,
    );
  await mkdir(resolve(outPath, ".."), { recursive: true, mode: 0o700 });
  const tmp = `${outPath}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(snapshot, null, 2), { encoding: "utf-8", mode: 0o600 });
  await rename(tmp, outPath);
  try {
    await chmod(outPath, 0o400);
  } catch {
    // Windows and some mounted filesystems ignore chmod; the digest still
    // gives callers tamper evidence without pretending chmod is universal.
  }
  return { path: outPath, snapshot };
}
