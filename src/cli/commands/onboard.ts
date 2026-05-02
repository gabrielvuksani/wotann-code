/**
 * onboard — Continue.dev-style /onboard slash command.
 *
 * Continue's `/onboard` produces a structured tour of the current
 * project: README excerpt, package.json highlights, key folders, and
 * any well-known config files. WOTANN's variant is pure data — given
 * the cwd's listing as input, it produces a deterministic onboarding
 * string. Side-effectful filesystem reads happen at the boundary
 * (the CLI layer) so this module stays unit-testable.
 */

// ── Public types ────────────────────────────────────────────

/**
 * Minimal abstract filesystem the onboarding tour depends on. The CLI
 * layer wires this to fs/promises; tests pass a deterministic mock.
 */
export interface OnboardFs {
  readDir(path: string): readonly string[];
  readFile(path: string): string | null;
  exists(path: string): boolean;
}

export interface OnboardOptions {
  readonly cwd: string;
  readonly fs: OnboardFs;
  readonly maxReadmeChars?: number;
}

export interface OnboardTour {
  readonly title: string;
  readonly sections: readonly OnboardSection[];
}

export interface OnboardSection {
  readonly heading: string;
  readonly body: string;
}

// ── Recognisers ─────────────────────────────────────────

const README_NAMES = ["README.md", "readme.md", "README", "Readme.md"] as const;
const PKG_FILES = ["package.json", "pyproject.toml", "Cargo.toml", "go.mod", "Gemfile"] as const;
const CONFIG_HINTS = [
  "tsconfig.json",
  ".eslintrc",
  "eslint.config.js",
  ".prettierrc",
  "vitest.config.ts",
  "jest.config.js",
  "Dockerfile",
  ".env.example",
] as const;
const KEY_FOLDERS = ["src", "lib", "app", "tests", "docs", "scripts"] as const;

function joinPath(base: string, name: string): string {
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

// ── Section builders (each pure, no IO) ───────────────────

function readmeSection(opts: OnboardOptions): OnboardSection | null {
  const cap = opts.maxReadmeChars ?? 1_000;
  for (const name of README_NAMES) {
    const path = joinPath(opts.cwd, name);
    if (!opts.fs.exists(path)) continue;
    const raw = opts.fs.readFile(path);
    if (raw === null) continue;
    const trimmed = raw.length > cap ? `${raw.slice(0, cap)}…` : raw;
    return { heading: `README (${name})`, body: trimmed };
  }
  return null;
}

function packageSection(opts: OnboardOptions): OnboardSection | null {
  for (const name of PKG_FILES) {
    const path = joinPath(opts.cwd, name);
    if (opts.fs.exists(path)) {
      const body = opts.fs.readFile(path) ?? "(unable to read)";
      const headLines = body.split("\n").slice(0, 30).join("\n");
      return { heading: `Manifest (${name})`, body: headLines };
    }
  }
  return null;
}

function configSection(opts: OnboardOptions): OnboardSection | null {
  const found = CONFIG_HINTS.filter((name) => opts.fs.exists(joinPath(opts.cwd, name)));
  if (found.length === 0) return null;
  return {
    heading: "Config files detected",
    body: found.map((n) => `- ${n}`).join("\n"),
  };
}

function foldersSection(opts: OnboardOptions): OnboardSection | null {
  const present = KEY_FOLDERS.filter((name) => opts.fs.exists(joinPath(opts.cwd, name)));
  if (present.length === 0) return null;
  const body = present
    .map((name) => {
      const inner = opts.fs.readDir(joinPath(opts.cwd, name));
      const preview = inner.slice(0, 10).join(", ");
      return `- ${name}/ (${inner.length} entries: ${preview}${inner.length > 10 ? ", …" : ""})`;
    })
    .join("\n");
  return { heading: "Key folders", body };
}

// ── Public API ─────────────────────────────────────────

/**
 * Build the onboarding tour. Pure function: same inputs → same output.
 * Sections that don't apply are simply omitted; an empty project will
 * just yield the title with no body sections.
 */
export function buildOnboardTour(opts: OnboardOptions): OnboardTour {
  const sections: OnboardSection[] = [];
  const readme = readmeSection(opts);
  if (readme) sections.push(readme);
  const pkg = packageSection(opts);
  if (pkg) sections.push(pkg);
  const cfg = configSection(opts);
  if (cfg) sections.push(cfg);
  const folders = foldersSection(opts);
  if (folders) sections.push(folders);

  return Object.freeze({
    title: `Onboarding tour: ${opts.cwd}`,
    sections: Object.freeze(sections),
  });
}

/**
 * Render the tour as a single string suitable for printing to stdout
 * or returning from a slash command handler.
 */
export function renderOnboardTour(tour: OnboardTour): string {
  const lines: string[] = [`# ${tour.title}`, ""];
  for (const section of tour.sections) {
    lines.push(`## ${section.heading}`, "", section.body, "");
  }
  return lines.join("\n").trimEnd();
}
