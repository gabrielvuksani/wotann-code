/**
 * Memory-Shepherd baseline reset.
 *
 * MEMORY.md is split into a stable baseline above `---` and scratch notes
 * below it. The shepherd archives scratch on an interval, then resets the
 * file to baseline + separator so long-running sessions do not accumulate
 * stale transient context.
 */

import { promises as fs } from "node:fs";
import { basename, dirname, join } from "node:path";

export const MEMORY_SHEPHERD_SEPARATOR = "---";
export const MEMORY_SHEPHERD_DEFAULT_INTERVAL_MS = 3 * 60 * 60 * 1000;

export interface MemoryShepherdSnapshot {
  readonly baseline: string;
  readonly scratch: string;
  readonly hadSeparator: boolean;
}

export interface MemoryShepherdResult {
  readonly archived: boolean;
  readonly archivePath?: string;
  readonly scratchBytes: number;
  readonly baselineBytes: number;
}

export interface MemoryShepherdOptions {
  readonly archiveDir?: string;
  readonly now?: () => Date;
}

export function splitMemoryDocument(text: string): MemoryShepherdSnapshot {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => line.trim() === MEMORY_SHEPHERD_SEPARATOR);
  if (index === -1) {
    return {
      baseline: text.trimEnd(),
      scratch: "",
      hadSeparator: false,
    };
  }
  return {
    baseline: lines.slice(0, index).join("\n").trimEnd(),
    scratch: lines.slice(index + 1).join("\n").trim(),
    hadSeparator: true,
  };
}

export function formatMemoryDocument(baseline: string): string {
  const clean = baseline.trimEnd();
  return clean ? `${clean}\n${MEMORY_SHEPHERD_SEPARATOR}\n` : `${MEMORY_SHEPHERD_SEPARATOR}\n`;
}

export async function shepherdMemoryFile(
  memoryPath: string,
  options: MemoryShepherdOptions = {},
): Promise<MemoryShepherdResult> {
  const raw = await fs.readFile(memoryPath, "utf-8");
  const snapshot = splitMemoryDocument(raw);
  const baselineBytes = Buffer.byteLength(snapshot.baseline, "utf-8");
  const scratchBytes = Buffer.byteLength(snapshot.scratch, "utf-8");

  if (!snapshot.hadSeparator) {
    await fs.writeFile(memoryPath, formatMemoryDocument(snapshot.baseline), "utf-8");
    return { archived: false, scratchBytes, baselineBytes };
  }

  if (snapshot.scratch.length === 0) {
    await fs.writeFile(memoryPath, formatMemoryDocument(snapshot.baseline), "utf-8");
    return { archived: false, scratchBytes, baselineBytes };
  }

  const archiveDir = options.archiveDir ?? join(dirname(memoryPath), ".wotann", "memory-archive");
  await fs.mkdir(archiveDir, { recursive: true });
  const archivePath = join(
    archiveDir,
    `${basename(memoryPath)}.${timestamp(options.now?.() ?? new Date())}.md`,
  );
  await fs.writeFile(archivePath, snapshot.scratch.endsWith("\n") ? snapshot.scratch : `${snapshot.scratch}\n`, "utf-8");
  await fs.writeFile(memoryPath, formatMemoryDocument(snapshot.baseline), "utf-8");
  return { archived: true, archivePath, scratchBytes, baselineBytes };
}

export function shouldRunMemoryShepherd(
  lastRunMs: number | null,
  nowMs: number,
  intervalMs = MEMORY_SHEPHERD_DEFAULT_INTERVAL_MS,
): boolean {
  return lastRunMs === null || nowMs - lastRunMs >= intervalMs;
}

function timestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}
