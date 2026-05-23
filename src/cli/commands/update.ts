/**
 * `wotann update` self-updater.
 *
 * Mirrors the Codex-style pattern: check npm for the latest published
 * version, report the exact install command, and only mutate the global
 * install when the user passes --yes.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const NPM_LATEST_URL = "https://registry.npmjs.org/wotann/latest";

export interface UpdateCommandOptions {
  readonly currentVersion: string;
  readonly yes?: boolean;
  readonly fetchLatest?: FetchLatestVersion;
  readonly install?: InstallLatest;
}

export interface UpdateCommandResult {
  readonly ok: boolean;
  readonly lines: readonly string[];
  readonly currentVersion: string;
  readonly latestVersion?: string;
  readonly installed: boolean;
}

export type FetchLatestVersion = () => Promise<string>;
export type InstallLatest = (version: string) => Promise<InstallResult>;

export interface InstallResult {
  readonly stdout: string;
  readonly stderr: string;
}

export async function runUpdateCommand(
  options: UpdateCommandOptions,
): Promise<UpdateCommandResult> {
  const fetchLatest = options.fetchLatest ?? fetchLatestFromNpm;
  const install = options.install ?? installWithNpm;
  const currentVersion = normaliseVersion(options.currentVersion);
  const latestVersion = normaliseVersion(await fetchLatest());
  const cmp = compareVersions(currentVersion, latestVersion);

  if (cmp >= 0) {
    return {
      ok: true,
      currentVersion,
      latestVersion,
      installed: false,
      lines: [`WOTANN is up to date (${currentVersion}).`],
    };
  }

  if (options.yes !== true) {
    return {
      ok: true,
      currentVersion,
      latestVersion,
      installed: false,
      lines: [
        `Update available: ${currentVersion} -> ${latestVersion}`,
        "Run `wotann update --yes` to install globally with npm.",
        "Exact command: npm install -g wotann@latest",
      ],
    };
  }

  const installResult = await install(latestVersion);
  const lines = [
    `Installed WOTANN ${latestVersion} globally via npm.`,
    "Command: npm install -g wotann@latest",
  ];
  const stdout = installResult.stdout.trim();
  const stderr = installResult.stderr.trim();
  if (stdout.length > 0) lines.push(`stdout:\n${stdout}`);
  if (stderr.length > 0) lines.push(`stderr:\n${stderr}`);
  return {
    ok: true,
    currentVersion,
    latestVersion,
    installed: true,
    lines,
  };
}

export async function fetchLatestFromNpm(): Promise<string> {
  const response = await fetch(NPM_LATEST_URL, {
    headers: {
      accept: "application/json",
      "user-agent": "wotann-self-update",
    },
  });
  if (!response.ok) {
    throw new Error(`npm registry returned HTTP ${response.status}`);
  }
  const body = (await response.json()) as unknown;
  if (typeof body !== "object" || body === null) {
    throw new Error("npm registry returned a non-object response");
  }
  const version = (body as Readonly<Record<string, unknown>>)["version"];
  if (typeof version !== "string" || version.length === 0) {
    throw new Error("npm registry response did not include a version string");
  }
  return version;
}

export async function installWithNpm(_version: string): Promise<InstallResult> {
  const { stdout, stderr } = await execFileAsync("npm", ["install", "-g", "wotann@latest"], {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { stdout, stderr };
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l > r) return 1;
    if (l < r) return -1;
  }
  return 0;
}

function normaliseVersion(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
}

function parseVersion(value: string): readonly number[] {
  return normaliseVersion(value)
    .split(/[.-]/)
    .map((part) => {
      const parsed = Number.parseInt(part, 10);
      return Number.isFinite(parsed) ? parsed : 0;
    });
}
