/**
 * Single-binary packaging helpers — port of pi-mono
 * (https://github.com/badlogic/pi-mono) SEA-style packaging utilities.
 *
 * WHAT
 *   Pure functions that help a single-binary build (Node SEA, Bun, Deno
 *   compile) probe its runtime environment and resolve embedded resource
 *   paths without touching the filesystem at module-load time.
 *
 * WHY
 *   Living "is this binary or source?" branches in random files leads to
 *   subtle bugs. Centralize the probes here.
 *
 * QUALITY BARS
 *   QB #7  no module-level state — every function is pure.
 *   QB #13 no env reads at module load; reads happen per-call so tests
 *          can inject `env`.
 */

/** Discriminated runtime tag returned by `probeRuntime`. */
export type RuntimeKind = "node-sea" | "node-source" | "bun-binary" | "deno-binary" | "unknown";

export interface RuntimeProbe {
  readonly kind: RuntimeKind;
  /** True iff the runtime can reasonably extract embedded assets. */
  readonly canExtractAssets: boolean;
}

/** Inputs the probe reads — injectable for tests. */
export interface RuntimeProbeInputs {
  /** `process.versions` shape — partial because tests may mock it. */
  readonly versions?: Readonly<Record<string, string | undefined>>;
  /** `process.execArgv` — Node SEA sets a known marker here. */
  readonly execArgv?: readonly string[];
  /** `process.env` — caller-injected for purity. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Probe the current runtime kind. Pure on its inputs; if no inputs are
 * supplied, returns `unknown` (does NOT fall back to `process.*`).
 */
export function probeRuntime(inputs: RuntimeProbeInputs = {}): RuntimeProbe {
  const versions = inputs.versions ?? {};
  const env = inputs.env ?? {};

  if (typeof versions["bun"] === "string") {
    // Bun's compile-mode sets BUN_BINARY_BUNDLE.
    const bundled = env["BUN_BINARY_BUNDLE"] === "1";
    return { kind: bundled ? "bun-binary" : "unknown", canExtractAssets: bundled };
  }

  if (typeof versions["deno"] === "string") {
    // Deno compile mode reports `--allow-all` only on compiled binary
    // is unreliable; users opt-in via DENO_BINARY=1.
    const bundled = env["DENO_BINARY"] === "1";
    return { kind: bundled ? "deno-binary" : "unknown", canExtractAssets: bundled };
  }

  if (typeof versions["node"] === "string") {
    // Node SEA: process.versions has node + the user opted-in via env.
    const sea = env["NODE_SEA"] === "1";
    return {
      kind: sea ? "node-sea" : "node-source",
      canExtractAssets: sea,
    };
  }

  return { kind: "unknown", canExtractAssets: false };
}

/**
 * Resolve a path to an embedded resource, given the resource name and
 * the runtime probe. For source mode, returns `name` unchanged (callers
 * can resolve relative to the project root). For binary modes, returns
 * a synthetic path under `/sea-assets/` so the caller's resource layer
 * knows to read from the binary's asset table.
 *
 * Pure on its inputs.
 */
export function resolveAssetPath(name: string, probe: RuntimeProbe): string {
  if (name.length === 0) {
    throw new Error("resolveAssetPath: empty asset name");
  }
  if (probe.canExtractAssets) {
    // Use a virtual path so callers can branch on /sea-assets/ prefix.
    return `/sea-assets/${name}`;
  }
  return name;
}

/**
 * Build the env probe object from `process.env` keys that matter for
 * single-binary detection. Caller is responsible for actually reading
 * `process.env`; this function just filters to the relevant subset.
 */
export function buildBinaryEnv(
  source: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string | undefined>> {
  const keys = ["NODE_SEA", "BUN_BINARY_BUNDLE", "DENO_BINARY"] as const;
  const out: Record<string, string | undefined> = {};
  for (const k of keys) {
    out[k] = source[k];
  }
  return Object.freeze(out);
}
