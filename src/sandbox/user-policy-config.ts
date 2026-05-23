/**
 * User sandbox policy config.
 *
 * Stores small, cross-surface sandbox preferences under WOTANN_HOME so the
 * TUI, CLI, daemon, and native surfaces can share the same read allowlist.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

export interface UserSandboxPolicyConfig {
  readonly readDirs: readonly string[];
  readonly defaultBackendChain: readonly string[];
}

export interface LoadUserSandboxPolicyOptions {
  readonly configPath?: string;
}

export interface AddSandboxReadDirOptions extends LoadUserSandboxPolicyOptions {
  readonly cwd: string;
  readonly inputPath: string;
}

export interface SetupDefaultSandboxOptions extends LoadUserSandboxPolicyOptions {
  readonly workingDirectory: string;
}

export interface SandboxPolicyWriteResult {
  readonly configPath: string;
  readonly config: UserSandboxPolicyConfig;
}

export const DEFAULT_SANDBOX_BACKEND_CHAIN: readonly string[] = Object.freeze(["docker", "local"]);

export function userSandboxPolicyPath(): string {
  return resolveWotannHomeSubdir("sandbox-policy.json");
}

export function loadUserSandboxPolicy(
  options: LoadUserSandboxPolicyOptions = {},
): UserSandboxPolicyConfig {
  const path = options.configPath ?? userSandboxPolicyPath();
  if (!existsSync(path)) {
    return Object.freeze({
      readDirs: Object.freeze([]),
      defaultBackendChain: DEFAULT_SANDBOX_BACKEND_CHAIN,
    });
  }

  const raw = JSON.parse(readFileSync(path, "utf-8")) as unknown;
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`sandbox policy must be a JSON object: ${path}`);
  }
  const record = raw as Readonly<Record<string, unknown>>;
  const readDirs = Array.isArray(record["readDirs"])
    ? record["readDirs"].filter((v): v is string => typeof v === "string" && v.length > 0)
    : [];
  const defaultBackendChain = Array.isArray(record["defaultBackendChain"])
    ? record["defaultBackendChain"].filter(
        (v): v is string => typeof v === "string" && v.length > 0,
      )
    : DEFAULT_SANDBOX_BACKEND_CHAIN;

  return Object.freeze({
    readDirs: Object.freeze(uniqueStrings(readDirs)),
    defaultBackendChain: Object.freeze(
      defaultBackendChain.length > 0 ? uniqueStrings(defaultBackendChain) : DEFAULT_SANDBOX_BACKEND_CHAIN,
    ),
  });
}

export function saveUserSandboxPolicy(
  config: UserSandboxPolicyConfig,
  options: LoadUserSandboxPolicyOptions = {},
): SandboxPolicyWriteResult {
  const path = options.configPath ?? userSandboxPolicyPath();
  mkdirSync(dirname(path), { recursive: true });
  const normalized: UserSandboxPolicyConfig = Object.freeze({
    readDirs: Object.freeze(uniqueStrings(config.readDirs)),
    defaultBackendChain: Object.freeze(uniqueStrings(config.defaultBackendChain)),
  });
  writeFileSync(path, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
  return { configPath: path, config: normalized };
}

export function addSandboxReadDir(options: AddSandboxReadDirOptions): SandboxPolicyWriteResult {
  const resolved = resolveDirectory(options.cwd, options.inputPath);
  const current = loadUserSandboxPolicy({ configPath: options.configPath });
  return saveUserSandboxPolicy(
    {
      readDirs: [...current.readDirs, resolved],
      defaultBackendChain: current.defaultBackendChain,
    },
    { configPath: options.configPath },
  );
}

export function setupDefaultSandbox(
  options: SetupDefaultSandboxOptions,
): SandboxPolicyWriteResult {
  const workingDirectory = resolveDirectory(options.workingDirectory, ".");
  const current = loadUserSandboxPolicy({ configPath: options.configPath });
  return saveUserSandboxPolicy(
    {
      readDirs: [...current.readDirs, workingDirectory],
      defaultBackendChain: DEFAULT_SANDBOX_BACKEND_CHAIN,
    },
    { configPath: options.configPath },
  );
}

export function sandboxReadDirsForPolicy(): readonly string[] {
  return loadUserSandboxPolicy().readDirs;
}

function resolveDirectory(cwd: string, inputPath: string): string {
  const absolute = resolve(cwd, inputPath);
  const stat = statSync(absolute);
  if (!stat.isDirectory()) {
    throw new Error(`sandbox read path is not a directory: ${absolute}`);
  }
  return realpathSync(absolute);
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(values)]);
}
