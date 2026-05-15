/**
 * `wotann stuck` — diagnose a frozen WOTANN session.
 *
 * Round 9 — port of the claude-code-system-prompts /stuck pattern. When
 * the agent or daemon appears wedged ("3 minutes since the last token,
 * is it dead?"), this command surfaces actionable evidence:
 *
 *   1. Sibling WOTANN processes by CPU%, RSS, etime, state.
 *   2. Their child process trees (via pgrep -P) so we see the wedged
 *      child rather than just the supervisor.
 *   3. Daemon liveness via the IPC socket (cheap: connect-and-disconnect).
 *   4. Top heartbeat-log line so we know when the daemon last ticked.
 *
 * Distinct from `wotann doctor` (which checks fresh-install health).
 * Doctor answers "is your install correct?"; stuck answers "is your
 * already-running install responding?".
 *
 * **Why a separate command**: running `ps` + `pgrep` + reading the
 * IPC socket are all read-only operations safe to invoke from a
 * potentially flaky session — doctor performs writes (creates dirs,
 * writes a probe file) and shouldn't run when something is wedged.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readFileSync } from "node:fs";
import { resolveWotannHome } from "../../utils/wotann-home.js";
import { join } from "node:path";
import { resolveDaemonSocketPath, isNamedPipe } from "../../daemon/transport/socket-path.js";

const execFileAsync = promisify(execFile);

interface ProcessRecord {
  readonly pid: number;
  readonly ppid: number;
  readonly cpu: number;
  readonly rssMb: number;
  readonly etime: string;
  readonly state: string;
  readonly command: string;
}

/**
 * List WOTANN-related processes with key vitals. Uses ps's POSIX
 * format so output is identical on macOS / Linux. Empty result on
 * any error — diagnostic should never crash the user's terminal.
 */
async function listWotannProcesses(): Promise<readonly ProcessRecord[]> {
  try {
    const { stdout } = await execFileAsync("ps", ["-eo", "pid,ppid,pcpu,rss,etime,state,command"]);
    const lines = stdout.split("\n").slice(1); // drop header
    const records: ProcessRecord[] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      // Match wotann/kairos/node processes that look like our daemon.
      // Don't match the user's editor or unrelated node processes —
      // require a "wotann" or ".wotann" substring in the command.
      if (!/wotann/i.test(line)) continue;

      const parts = line.trim().split(/\s+/);
      if (parts.length < 7) continue;
      const [pidStr, ppidStr, cpuStr, rssStr, etime, state, ...cmdParts] = parts;
      const pid = Number(pidStr);
      const ppid = Number(ppidStr);
      const cpu = Number(cpuStr);
      const rssKb = Number(rssStr);
      if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
      records.push({
        pid,
        ppid,
        cpu: Number.isFinite(cpu) ? cpu : 0,
        rssMb: Number.isFinite(rssKb) ? Math.round(rssKb / 1024) : 0,
        etime: etime ?? "?",
        state: state ?? "?",
        command: cmdParts.join(" "),
      });
    }
    return records;
  } catch {
    return [];
  }
}

/**
 * List child PIDs of `parentPid`. Best-effort; returns empty on
 * platforms without pgrep.
 */
async function listChildPids(parentPid: number): Promise<readonly number[]> {
  try {
    const { stdout } = await execFileAsync("pgrep", ["-P", String(parentPid)]);
    return stdout
      .split("\n")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

/**
 * Probe the daemon's IPC socket for liveness. Connects then closes —
 * never sends a payload, never blocks. Times out after 1 second so
 * a wedged daemon doesn't wedge the diagnostic too.
 */
async function probeDaemonSocket(): Promise<{
  readonly reachable: boolean;
  readonly socketPath: string;
  readonly error?: string;
}> {
  const socketPath =
    process.platform === "win32"
      ? resolveDaemonSocketPath({ daemonId: "kairos" })
      : join(resolveWotannHome(), "kairos.sock");
  if (!isNamedPipe(socketPath) && !existsSync(socketPath)) {
    return {
      reachable: false,
      socketPath,
      error: "socket file does not exist (daemon not started?)",
    };
  }
  return new Promise((resolve) => {
    void import("node:net").then(({ createConnection }) => {
      const sock = createConnection(socketPath);
      const timer = setTimeout(() => {
        sock.destroy();
        resolve({
          reachable: false,
          socketPath,
          error: "connect timed out after 1s (daemon wedged on accept?)",
        });
      }, 1000);
      sock.once("connect", () => {
        clearTimeout(timer);
        sock.end();
        resolve({ reachable: true, socketPath });
      });
      sock.once("error", (err) => {
        clearTimeout(timer);
        sock.destroy();
        resolve({
          reachable: false,
          socketPath,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    });
  });
}

/**
 * Read the most recent heartbeat-log line so the user can see when
 * the daemon last ticked. The daily JSONL log lives at
 * `~/.wotann/logs/{YYYY-MM-DD}.jsonl`.
 */
function getLatestHeartbeat(): string | null {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const logPath = join(resolveWotannHome(), "logs", `${today}.jsonl`);
    if (!existsSync(logPath)) return null;
    const raw = readFileSync(logPath, "utf-8");
    const lines = raw.split("\n").filter((s) => s.includes('"heartbeat"') || s.includes('"tick"'));
    return lines[lines.length - 1] ?? null;
  } catch {
    return null;
  }
}

export interface StuckReport {
  readonly processes: readonly ProcessRecord[];
  readonly childMap: ReadonlyMap<number, readonly number[]>;
  readonly socketProbe: {
    readonly reachable: boolean;
    readonly socketPath: string;
    readonly error?: string;
  };
  readonly latestHeartbeat: string | null;
  readonly suggestions: readonly string[];
}

/**
 * Synthesize 1-3 actionable suggestions from the gathered evidence.
 * Pure; never includes destructive instructions (no auto-kill).
 */
function buildSuggestions(input: {
  processes: readonly ProcessRecord[];
  socketReachable: boolean;
  hasHeartbeat: boolean;
}): readonly string[] {
  const out: string[] = [];
  if (input.processes.length === 0) {
    out.push("No WOTANN processes detected. Run `wotann engine start` to launch the daemon.");
    return out;
  }
  const stuckStates = input.processes.filter(
    (p) => p.state.startsWith("D") || p.state.startsWith("T") || p.state.startsWith("Z"),
  );
  if (stuckStates.length > 0) {
    out.push(
      `Process(es) in stuck state: ${stuckStates.map((p) => `pid ${p.pid} (${p.state})`).join(", ")}. ` +
        `Inspect with: sample <pid> 5  (macOS) or strace -p <pid>  (Linux).`,
    );
  }
  const cpuHogs = input.processes.filter((p) => p.cpu > 90);
  if (cpuHogs.length > 0) {
    out.push(
      `High-CPU process(es): ${cpuHogs.map((p) => `pid ${p.pid} @ ${p.cpu}%`).join(", ")}. ` +
        `Possibly a runaway loop or busy-wait — sample stacks before deciding to terminate.`,
    );
  }
  if (!input.socketReachable && input.processes.length > 0) {
    out.push(
      "Daemon process is alive but the IPC socket is not accepting connections. " +
        "The accept loop may be wedged — restart with `wotann engine restart`.",
    );
  }
  if (!input.hasHeartbeat && input.socketReachable) {
    out.push(
      "Daemon socket is reachable but today's log has no recent heartbeat. " +
        "Check `~/.wotann/logs/` for the last tick — the daemon may have just started.",
    );
  }
  if (out.length === 0) {
    out.push("No obvious stuck conditions. The daemon appears healthy.");
  }
  return out;
}

export async function runStuck(): Promise<StuckReport> {
  const processes = await listWotannProcesses();
  const childMap = new Map<number, readonly number[]>();
  for (const proc of processes) {
    const children = await listChildPids(proc.pid);
    if (children.length > 0) childMap.set(proc.pid, children);
  }
  const socketProbe = await probeDaemonSocket();
  const latestHeartbeat = getLatestHeartbeat();
  const suggestions = buildSuggestions({
    processes,
    socketReachable: socketProbe.reachable,
    hasHeartbeat: latestHeartbeat !== null,
  });
  return {
    processes,
    childMap,
    socketProbe,
    latestHeartbeat,
    suggestions,
  };
}

/**
 * Format the report for human consumption. Pure renderer — separated
 * from the gather step so the daemon RPC variant (future) can return
 * raw StuckReport JSON to UI callers.
 */
export function formatStuckReport(report: StuckReport): string {
  const lines: string[] = [];
  lines.push("WOTANN /stuck diagnostic");
  lines.push("─".repeat(60));

  if (report.processes.length === 0) {
    lines.push("  No WOTANN processes detected.");
  } else {
    lines.push(`  Found ${report.processes.length} WOTANN process(es):`);
    for (const proc of report.processes) {
      const children = report.childMap.get(proc.pid) ?? [];
      const childStr = children.length > 0 ? `  children: ${children.join(", ")}` : "";
      lines.push(
        `    pid ${proc.pid}  ppid ${proc.ppid}  cpu ${proc.cpu.toFixed(1)}%  rss ${proc.rssMb}MB  etime ${proc.etime}  state ${proc.state}${childStr}`,
      );
      lines.push(`      ${proc.command}`);
    }
  }

  lines.push("");
  lines.push(`  IPC socket: ${report.socketProbe.socketPath}`);
  if (report.socketProbe.reachable) {
    lines.push("  Socket reachable: yes");
  } else {
    lines.push(`  Socket reachable: NO (${report.socketProbe.error ?? "unknown"})`);
  }

  lines.push("");
  if (report.latestHeartbeat) {
    lines.push(`  Latest heartbeat: ${report.latestHeartbeat.slice(0, 200)}`);
  } else {
    lines.push("  Latest heartbeat: none in today's log.");
  }

  lines.push("");
  lines.push("  Suggestions:");
  for (const s of report.suggestions) {
    lines.push(`    • ${s}`);
  }

  return lines.join("\n");
}
