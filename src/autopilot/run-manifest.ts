/**
 * Overnight-run manifest — produces a human-reviewable summary of a
 * long-running autopilot session. Inspired by 1jehuang/jcode's
 * "morning report" pattern: when an agent runs unattended for hours,
 * the operator wakes up to a curated digest instead of trawling raw
 * logs.
 *
 * Pure derivation from a {@link Trajectory}: pass in the trajectory
 * captured by `TrajectoryRecorder`, get back a manifest object plus
 * renderers (markdown / JSON) the surface of your choice can persist.
 *
 *   const manifest = buildManifest(trajectory, { taskTitle, costUsd });
 *   const md       = renderManifestMarkdown(manifest);
 *   await fs.writeFile(`runs/${manifest.id}.md`, md);
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — operates on plain Trajectory frames.
 *   - QB#3 Honest stub — when frames are missing, sections render
 *     as "(none)" instead of inventing content.
 *   - QB#7 Per-call state — pure function of (trajectory, options).
 */

import type { Trajectory, TrajectoryFrame } from "./trajectory-recorder.js";

// ── Manifest types ─────────────────────────────────────────────

export interface FileChange {
  readonly tool: string;
  readonly path: string;
  readonly count: number;
  readonly firstSeq: number;
}

export interface BashEntry {
  readonly cmd: string;
  readonly seq: number;
  readonly success: boolean;
  readonly output: string | null;
}

export interface ErrorEntry {
  readonly seq: number;
  readonly content: string;
  readonly source: "trajectory" | "tool_result";
}

export interface ToolUsage {
  readonly tool: string;
  readonly count: number;
}

export interface RunManifest {
  readonly id: string;
  readonly taskTitle: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly durationMs: number;
  /** Total tracked LLM USD spend, when supplied via build options. */
  readonly costUsd: number | null;
  /** Total frame count by kind. */
  readonly frameCounts: Readonly<Record<string, number>>;
  /** Distinct files touched, with the tool that touched each + count. */
  readonly fileChanges: readonly FileChange[];
  /** Bash invocations in chronological order. */
  readonly bashCommands: readonly BashEntry[];
  /** Any frames flagged as `error` plus tool_result frames whose payload contains an error marker. */
  readonly errors: readonly ErrorEntry[];
  /** Tool-usage histogram. */
  readonly toolUsage: readonly ToolUsage[];
  /** First N user prompts. */
  readonly prompts: readonly string[];
  /** Final assistant response, when present. */
  readonly finalAnswer: string | null;
  /** Inferred status: "completed" if no errors in the last 5 frames, else "failed". */
  readonly status: "completed" | "failed" | "in-progress";
}

export interface BuildManifestOptions {
  readonly taskTitle?: string;
  readonly costUsd?: number;
  /** Cap how many user prompts to surface (default 5). */
  readonly promptCount?: number;
}

// ── Build ──────────────────────────────────────────────────────

const FILE_TOOLS = new Set([
  "Write",
  "Edit",
  "MultiEdit",
  "create_text_file",
  "edit_memory",
  "replace_content",
]);
const BASH_TOOLS = new Set(["Bash", "execute_shell_command", "shell"]);

/**
 * Build a manifest from a finished trajectory. Pure: never mutates
 * input. Frames without `endedAt` (still running) are summarised with
 * `status: "in-progress"`.
 */
export function buildManifest(
  trajectory: Trajectory,
  opts: BuildManifestOptions = {},
): RunManifest {
  const startedAt = trajectory.startedAt;
  const endedAt = trajectory.endedAt ?? Date.now();
  const durationMs = Math.max(0, endedAt - startedAt);

  const frameCounts: Record<string, number> = {};
  const toolHits: Map<string, number> = new Map();
  const fileMap: Map<string, FileChange> = new Map();
  const bash: BashEntry[] = [];
  const errors: ErrorEntry[] = [];
  const prompts: string[] = [];
  let finalAnswer: string | null = null;

  for (const f of trajectory.frames) {
    frameCounts[f.kind] = (frameCounts[f.kind] ?? 0) + 1;

    if (f.kind === "prompt") {
      prompts.push(f.content);
    } else if (f.kind === "response") {
      finalAnswer = f.content;
    } else if (f.kind === "tool_call") {
      const tool = inferToolName(f);
      toolHits.set(tool, (toolHits.get(tool) ?? 0) + 1);
      if (FILE_TOOLS.has(tool)) {
        const path = inferFilePath(f);
        if (path) {
          const existing = fileMap.get(path);
          if (existing) {
            fileMap.set(path, { ...existing, count: existing.count + 1 });
          } else {
            fileMap.set(path, { tool, path, count: 1, firstSeq: f.seq });
          }
        }
      }
      if (BASH_TOOLS.has(tool)) {
        bash.push({
          cmd: inferBashCommand(f),
          seq: f.seq,
          success: true, // updated below if a matching tool_result indicates failure
          output: null,
        });
      }
    } else if (f.kind === "tool_result") {
      const lower = f.content.toLowerCase();
      if (lower.includes("error") || lower.includes("failed") || lower.includes("exit code")) {
        errors.push({ seq: f.seq, content: clip(f.content, 240), source: "tool_result" });
        // Attach failure to the most recent bash entry (best-effort heuristic).
        const last = bash[bash.length - 1];
        if (last && f.seq - last.seq <= 2) {
          bash[bash.length - 1] = { ...last, success: false, output: clip(f.content, 240) };
        }
      } else {
        const last = bash[bash.length - 1];
        if (last && f.seq - last.seq <= 2 && last.output === null) {
          bash[bash.length - 1] = { ...last, output: clip(f.content, 240) };
        }
      }
    } else if (f.kind === "error") {
      errors.push({ seq: f.seq, content: clip(f.content, 240), source: "trajectory" });
    }
  }

  const status = inferStatus(trajectory.frames, errors, trajectory.endedAt !== undefined);

  const promptLimit = typeof opts.promptCount === "number" ? opts.promptCount : 5;

  return {
    id: trajectory.id,
    taskTitle: opts.taskTitle ?? deriveTaskTitle(prompts) ?? "(untitled run)",
    startedAt,
    endedAt,
    durationMs,
    costUsd: typeof opts.costUsd === "number" ? opts.costUsd : null,
    frameCounts: Object.freeze({ ...frameCounts }),
    fileChanges: Object.freeze([...fileMap.values()].sort((a, b) => a.firstSeq - b.firstSeq)),
    bashCommands: Object.freeze(bash),
    errors: Object.freeze(errors),
    toolUsage: Object.freeze(
      [...toolHits.entries()]
        .map(([tool, count]) => ({ tool, count }))
        .sort((a, b) => b.count - a.count || a.tool.localeCompare(b.tool)),
    ),
    prompts: Object.freeze(prompts.slice(0, promptLimit)),
    finalAnswer,
    status,
  };
}

function inferStatus(
  frames: readonly TrajectoryFrame[],
  errors: readonly ErrorEntry[],
  ended: boolean,
): RunManifest["status"] {
  if (!ended) return "in-progress";
  if (frames.length === 0) return "in-progress";
  // Look only at the tail — earlier errors that were recovered from
  // shouldn't doom the whole run.
  const tail = frames.slice(-5);
  const tailHasError = tail.some(
    (f) => f.kind === "error" || (f.kind === "tool_result" && /error|fail/i.test(f.content)),
  );
  if (errors.length > 0 && tailHasError) return "failed";
  return "completed";
}

function inferToolName(frame: TrajectoryFrame): string {
  if (frame.metadata && typeof frame.metadata["tool"] === "string") {
    return frame.metadata["tool"] as string;
  }
  // Fall back to the first word of the content (e.g. "Write /tmp/x.txt …")
  const head = frame.content.split(/\s|[(]/, 1)[0] ?? frame.content;
  return head || "unknown";
}

function inferFilePath(frame: TrajectoryFrame): string | null {
  if (frame.metadata && typeof frame.metadata["path"] === "string") {
    return frame.metadata["path"] as string;
  }
  if (frame.metadata && typeof frame.metadata["filePath"] === "string") {
    return frame.metadata["filePath"] as string;
  }
  // Try to pull a path from the content.
  const m = frame.content.match(/(?:^|\s)(\/[^\s]+|\.[\\/][^\s]+|[^\s]+\.[a-zA-Z0-9]+)/);
  return m && m[1] ? m[1] : null;
}

function inferBashCommand(frame: TrajectoryFrame): string {
  if (frame.metadata && typeof frame.metadata["cmd"] === "string") {
    return frame.metadata["cmd"] as string;
  }
  if (frame.metadata && typeof frame.metadata["command"] === "string") {
    return frame.metadata["command"] as string;
  }
  return clip(frame.content, 200);
}

function deriveTaskTitle(prompts: readonly string[]): string | null {
  if (prompts.length === 0) return null;
  const first = (prompts[0] ?? "").trim();
  if (first.length === 0) return null;
  return first.slice(0, 80);
}

function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + "…";
}

// ── Renderers ──────────────────────────────────────────────────

/**
 * Render the manifest as Markdown suitable for a morning email or
 * checked-in run-log.md.
 */
export function renderManifestMarkdown(manifest: RunManifest): string {
  const lines: string[] = [];
  const startISO = new Date(manifest.startedAt).toISOString();
  const endISO = new Date(manifest.endedAt).toISOString();
  const durMin = Math.round(manifest.durationMs / 60_000);

  lines.push(`# Run ${manifest.id} — ${statusBadge(manifest.status)}`);
  lines.push("");
  lines.push(`**Task:** ${manifest.taskTitle}`);
  lines.push(`**Started:** ${startISO}`);
  lines.push(`**Ended:** ${endISO}`);
  lines.push(`**Duration:** ${durMin} min`);
  if (manifest.costUsd !== null) {
    lines.push(`**Cost:** $${manifest.costUsd.toFixed(4)}`);
  }
  lines.push("");

  if (manifest.prompts.length > 0) {
    lines.push("## Prompts");
    for (const p of manifest.prompts) lines.push(`- ${clip(p.replace(/\n/g, " "), 200)}`);
    lines.push("");
  }

  lines.push("## Tool usage");
  if (manifest.toolUsage.length === 0) {
    lines.push("(none)");
  } else {
    for (const t of manifest.toolUsage) lines.push(`- \`${t.tool}\` × ${t.count}`);
  }
  lines.push("");

  lines.push("## File changes");
  if (manifest.fileChanges.length === 0) {
    lines.push("(none)");
  } else {
    for (const fc of manifest.fileChanges) {
      lines.push(`- \`${fc.path}\` (${fc.tool}, ${fc.count} edit${fc.count === 1 ? "" : "s"})`);
    }
  }
  lines.push("");

  lines.push("## Bash commands");
  if (manifest.bashCommands.length === 0) {
    lines.push("(none)");
  } else {
    for (const b of manifest.bashCommands) {
      const tag = b.success ? "✓" : "✗";
      lines.push(`- ${tag} \`${clip(b.cmd, 120)}\``);
    }
  }
  lines.push("");

  if (manifest.errors.length > 0) {
    lines.push("## Errors");
    for (const e of manifest.errors) {
      lines.push(`- (#${e.seq}, ${e.source}) ${clip(e.content, 200)}`);
    }
    lines.push("");
  }

  if (manifest.finalAnswer) {
    lines.push("## Final answer");
    lines.push("```");
    lines.push(clip(manifest.finalAnswer, 4000));
    lines.push("```");
    lines.push("");
  }

  return lines.join("\n");
}

function statusBadge(status: RunManifest["status"]): string {
  if (status === "completed") return "✓ completed";
  if (status === "failed") return "✗ failed";
  return "… in-progress";
}

/**
 * Render a JSON form of the manifest (compact representation).
 */
export function renderManifestJson(manifest: RunManifest): string {
  return JSON.stringify(manifest, null, 2);
}
