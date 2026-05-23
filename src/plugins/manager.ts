/**
 * npm-based plugin installer.
 * Installs plugin packages into .wotann/plugins for local discovery/loading.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { writeFileAtomic } from "../utils/atomic-io.js";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import type { HookHandler } from "../hooks/engine.js";
import { nodeToolBinary } from "../utils/platform.js";
import {
  parseServiceManifestV1,
  type ServiceManifestV1,
  type ServiceManifestParseResult,
} from "./service-manifest.js";

export interface InstalledPlugin {
  readonly name: string;
  readonly version: string;
  readonly path: string;
  readonly source: string;
}

export interface LoadedPluginModule extends InstalledPlugin {
  readonly hooks: readonly HookHandler[];
  readonly panels: readonly string[];
  readonly serviceManifest?: ServiceManifestV1;
}

interface PluginLockfile {
  readonly installed: readonly InstalledPlugin[];
}

interface PluginPackageJson {
  readonly main?: string;
  readonly wotann?: {
    readonly entry?: string;
    readonly panels?: readonly string[];
  };
}

const SERVICE_MANIFEST_FILENAMES = ["wotann.service.json", "service.wotann.json"] as const;

export class PluginManager {
  private readonly pluginsDir: string;
  private readonly lockfilePath: string;

  constructor(pluginsDir: string) {
    this.pluginsDir = pluginsDir;
    this.lockfilePath = join(pluginsDir, "registry.json");
  }

  install(spec: string): InstalledPlugin {
    mkdirSync(this.pluginsDir, { recursive: true });

    const installed =
      existsSync(spec) && spec.toLowerCase().endsWith(".zip")
        ? this.installFromZip(spec)
        : existsSync(spec)
          ? this.installFromPath(spec)
          : this.installFromNpm(spec);

    this.recordInstall(installed);
    return installed;
  }

  listInstalled(): readonly InstalledPlugin[] {
    if (!existsSync(this.lockfilePath)) return [];

    try {
      const lockfile = JSON.parse(readFileSync(this.lockfilePath, "utf-8")) as PluginLockfile;
      return lockfile.installed ?? [];
    } catch {
      return [];
    }
  }

  async loadInstalled(): Promise<readonly LoadedPluginModule[]> {
    const loaded: LoadedPluginModule[] = [];

    for (const plugin of this.listInstalled()) {
      const module = await loadPluginModule(plugin);
      if (module) {
        loaded.push(module);
      }
    }

    return loaded;
  }

  private installFromPath(source: string): InstalledPlugin {
    const resolved = resolve(source);
    const packageDir = resolved;
    const metadata = readPackageMetadata(packageDir);
    const destination = uniqueDestination(join(this.pluginsDir, sanitizeName(metadata.name)));

    cpSync(packageDir, destination, { recursive: true });
    return {
      name: metadata.name,
      version: metadata.version,
      path: destination,
      source: resolved,
    };
  }

  private installFromNpm(spec: string): InstalledPlugin {
    const tempDir = mkdtempSync(join(tmpdir(), "wotann-plugin-"));

    try {
      const tarball = execFileSync(nodeToolBinary("npm"), ["pack", spec], {
        cwd: tempDir,
        encoding: "utf-8",
      })
        .trim()
        .split("\n")
        .pop();

      if (!tarball) {
        throw new Error(`npm pack returned no tarball for ${spec}`);
      }

      execFileSync("tar", ["-xzf", tarball, "-C", tempDir], { cwd: tempDir, stdio: "ignore" });
      const packageDir = join(tempDir, "package");
      const metadata = readPackageMetadata(packageDir);
      const destination = uniqueDestination(join(this.pluginsDir, sanitizeName(metadata.name)));

      cpSync(packageDir, destination, { recursive: true });
      return {
        name: metadata.name,
        version: metadata.version,
        path: destination,
        source: spec,
      };
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  private installFromZip(source: string): InstalledPlugin {
    const resolved = resolve(source);
    const tempDir = mkdtempSync(join(tmpdir(), "wotann-plugin-zip-"));

    try {
      const entries = execFileSync("unzip", ["-Z", "-1", resolved], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      })
        .split("\n")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      const validation = validateZipEntries(entries);
      if (!validation.ok) {
        throw new Error(validation.error);
      }

      execFileSync("unzip", ["-q", resolved, "-d", tempDir], { stdio: "ignore" });
      const packageDir = findExtractedPackageRoot(tempDir);
      const metadata = readPackageMetadata(packageDir);
      const destination = uniqueDestination(join(this.pluginsDir, sanitizeName(metadata.name)));

      cpSync(packageDir, destination, { recursive: true });
      return {
        name: metadata.name,
        version: metadata.version,
        path: destination,
        source: resolved,
      };
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  private recordInstall(plugin: InstalledPlugin): void {
    const current = this.listInstalled().filter((entry) => entry.name !== plugin.name);
    const next: PluginLockfile = {
      installed: [...current, plugin],
    };
    // Wave 6.5-UU (H-22) — plugin lockfile is the source of truth for
    // installed plugins. Atomic write so a crash mid-save can't lose
    // the install record (forcing re-install).
    writeFileAtomic(this.lockfilePath, JSON.stringify(next, null, 2));
  }
}

export function validateZipEntries(
  entries: readonly string[],
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  if (entries.length === 0) return { ok: false, error: "zip plugin is empty" };
  if (entries.length > 5000) return { ok: false, error: "zip plugin has too many entries" };
  for (const entry of entries) {
    const normalized = normalize(entry).replace(/\\/g, "/");
    if (isAbsolute(entry) || entry.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(entry)) {
      return { ok: false, error: `zip entry uses an absolute path: ${entry}` };
    }
    if (normalized === ".." || normalized.startsWith("../") || normalized.includes("/../")) {
      return { ok: false, error: `zip entry escapes the plugin root: ${entry}` };
    }
    if (entry.includes("\0")) {
      return { ok: false, error: "zip entry contains a null byte" };
    }
  }
  return { ok: true };
}

function findExtractedPackageRoot(tempDir: string): string {
  const rootPackage = join(tempDir, "package.json");
  const rootServiceManifest = readServiceManifest(tempDir);
  if (
    existsSync(rootPackage) ||
    (rootServiceManifest.result.ok && rootServiceManifest.result.manifest)
  ) {
    return tempDir;
  }
  const manifestPaths = findManifestPaths(tempDir, 2);
  if (manifestPaths.length > 0 && manifestPaths[0]) return dirname(manifestPaths[0]);
  return tempDir;
}

function findManifestPaths(root: string, maxDepth: number): readonly string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      const stat = statSync(path);
      if (stat.isDirectory()) {
        visit(path, depth + 1);
      } else if (
        entry === "package.json" ||
        SERVICE_MANIFEST_FILENAMES.includes(entry as (typeof SERVICE_MANIFEST_FILENAMES)[number])
      ) {
        out.push(path);
      }
    }
  };
  visit(root, 0);
  return out;
}

function readPackageMetadata(packageDir: string): { name: string; version: string } {
  const manifest = readServiceManifest(packageDir);
  if (manifest.result.ok && manifest.result.manifest) {
    return {
      name: manifest.result.manifest.id,
      version: manifest.result.manifest.version,
    };
  }

  const packageJsonPath = join(packageDir, "package.json");
  if (!existsSync(packageJsonPath)) {
    return {
      name: basename(packageDir),
      version: "0.0.0",
    };
  }

  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
    name?: string;
    version?: string;
  };

  return {
    name: packageJson.name ?? basename(packageDir),
    version: packageJson.version ?? "0.0.0",
  };
}

function sanitizeName(name: string): string {
  return name.replace(/^@/, "").replace(/\//g, "-");
}

function uniqueDestination(baseDestination: string): string {
  if (!existsSync(baseDestination)) return baseDestination;

  let index = 2;
  let candidate = `${baseDestination}-${index}`;
  while (existsSync(candidate)) {
    index++;
    candidate = `${baseDestination}-${index}`;
  }

  return candidate;
}

async function loadPluginModule(plugin: InstalledPlugin): Promise<LoadedPluginModule | null> {
  const packageJsonPath = join(plugin.path, "package.json");
  const manifest = readServiceManifest(plugin.path);
  if (!manifest.result.ok && manifest.path) {
    process.stderr.write(
      `[plugin-manager] Ignoring invalid service manifest ${manifest.path}: ${manifest.result.error}\n`,
    );
  }

  if (!existsSync(packageJsonPath)) {
    if (manifest.result.ok && manifest.result.manifest) {
      return {
        ...plugin,
        hooks: [],
        panels: [],
        serviceManifest: manifest.result.manifest,
      };
    }
    return null;
  }

  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as PluginPackageJson;
  const entry = packageJson.wotann?.entry ?? packageJson.main ?? "dist/index.js";
  const entryPath = join(plugin.path, entry);
  if (!existsSync(entryPath)) {
    return {
      ...plugin,
      hooks: [],
      panels: packageJson.wotann?.panels ?? [],
      ...(manifest.result.ok && manifest.result.manifest
        ? { serviceManifest: manifest.result.manifest }
        : {}),
    };
  }

  try {
    const imported = (await import(pathToFileURL(entryPath).href)) as {
      wotannPlugin?: { hooks?: readonly HookHandler[]; panels?: readonly string[] };
      default?: { hooks?: readonly HookHandler[]; panels?: readonly string[] };
    };
    const runtime = imported.wotannPlugin ?? imported.default ?? {};

    return {
      ...plugin,
      hooks: runtime.hooks ?? [],
      panels: runtime.panels ?? packageJson.wotann?.panels ?? [],
      ...(manifest.result.ok && manifest.result.manifest
        ? { serviceManifest: manifest.result.manifest }
        : {}),
    };
  } catch {
    return null;
  }
}

function readServiceManifest(packageDir: string): {
  readonly path: string | null;
  readonly result: ServiceManifestParseResult;
} {
  for (const filename of SERVICE_MANIFEST_FILENAMES) {
    const manifestPath = join(packageDir, filename);
    if (!existsSync(manifestPath)) continue;
    try {
      const raw = JSON.parse(readFileSync(manifestPath, "utf-8"));
      return { path: manifestPath, result: parseServiceManifestV1(raw) };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { path: manifestPath, result: { ok: false, error: message } };
    }
  }
  return { path: null, result: { ok: false, error: "service manifest not found" } };
}
