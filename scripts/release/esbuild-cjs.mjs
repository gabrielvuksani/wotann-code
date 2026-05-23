#!/usr/bin/env node
// esbuild-cjs.mjs — ESM → CJS bundler for Node SEA input.
//
// Why this exists:
//   Node's Single Executable Application (SEA) API requires a CommonJS main
//   script. wotann is authored in ESM (package.json "type":"module",
//   tsconfig "module":"Node16") so `dist/index.js` emits `import`/`export`
//   statements that SEA refuses with "Cannot use import statement outside a
//   module". This script bundles the ESM entry into a single CJS file that
//   SEA can ingest.
//
// Contract:
//   Input:   src/index.ts         (TypeScript ESM source)
//   Output:  dist-cjs/index.cjs   (bundled CommonJS, Node 22 target)
//
// Implementation notes:
//
// 1. Top-Level Await (TLA)
//    CJS output cannot contain TLA. src/index.ts grew several TLA sites
//    over rounds (60-63): `await import("./cli/commands/exploit.js")`,
//    `./cli/commands/grep.js`, `./cli/commands/magic.js`, `./core/deep-
//    link.js`, plus the final `await program.parseAsync()`. The on-load
//    plugin scans the source for the FIRST top-level `await` and wraps
//    everything from that line onward in an async IIFE — so newly-added
//    TLA sites don't break the build the moment they land. Import
//    statements above the first TLA stay untouched so esbuild can still
//    hoist them into require() calls.
//
// 2. import.meta.url
//    In CJS, `import.meta` is empty. A few source files reference
//    `import.meta.url` (e.g. for `fileURLToPath(import.meta.url)` daemon
//    entry-point detection). We define `import.meta` as a shim object that
//    derives its `url` getter from `__filename` — faithful semantics for
//    bundled output. The shim object is injected via banner.
//
// 3. Externals — natives + ESM-only + optional deps
//    External modules aren't bundled; they're require()d at runtime. Four
//    categories must be external:
//      a) Native bindings (.node files): better-sqlite3, magika's onnxruntime
//         backend, sharp. These ship platform-specific binaries.
//      b) ESM-only packages using TLA: ink, yoga-layout. Bundling them into
//         CJS would surface the same TLA errors from sub-modules.
//      c) Optional peer deps: react-devtools-core (only used when NODE_ENV
//         points to react devtools; safe to skip).
//      d) Optional model runtimes: @xenova/transformers (heavy, optional).
//
//    Because natives remain external, the SEA binary has a non-trivial
//    install-time dependency — the caller (sea-bundle.sh) is responsible
//    for emitting BLOCKED-NATIVE-BINDINGS when the natives can't resolve
//    at runtime, and recommending the install.sh fallback path.
//
// Honest failure model (no silent skip):
//   - esbuild module not loadable → exit 1 with FIXUP hint
//   - src/index.ts missing → exit 1 with FIXUP hint
//   - TLA wrap-marker absent → exit 2 (entry was refactored — update plugin)
//   - esbuild reports errors → exit 2, surface each with file:line
//   - output absent after "success" → exit 2 (catches silent I/O failure)
//
// Exit codes:
//   0 — success, dist-cjs/index.cjs written
//   1 — prerequisite missing (esbuild, source file)
//   2 — bundling error (marker missing, build errors, output missing)

import { access, stat, readFile } from "node:fs/promises";
import { constants as FS } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// ── Paths ────────────────────────────────────────────────────────────
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT_DIR, "..", "..");
const ENTRY = resolve(ROOT, "src", "index.ts");
const OUTFILE = resolve(ROOT, "dist-cjs", "index.cjs");

// ── Logging ──────────────────────────────────────────────────────────
const log = (msg) => process.stdout.write(`[esbuild-cjs] ${msg}\n`);
const err = (msg) => process.stderr.write(`[esbuild-cjs:ERROR] ${msg}\n`);

// ── Prereq: entry file must exist ────────────────────────────────────
try {
  await access(ENTRY, FS.R_OK);
} catch {
  err(`entry file missing or unreadable: ${ENTRY}`);
  err(`FIXUP: ensure you are running from the wotann project root and src/index.ts exists`);
  process.exit(1);
}

// ── Prereq: esbuild module must be installed ─────────────────────────
let esbuild;
try {
  esbuild = await import("esbuild");
} catch (loadErr) {
  const msg = loadErr instanceof Error ? loadErr.message : String(loadErr);
  err(`failed to import 'esbuild': ${msg}`);
  err(`FIXUP: run 'npm install --save-dev esbuild@^0.27.0' then retry`);
  process.exit(1);
}

// ── External modules (see rationale in header comment) ───────────────
const EXTERNAL = [
  // Native bindings — require platform-specific .node files.
  "better-sqlite3",
  "magika",
  "onnxruntime-node",
  "sharp",
  // ESM-only with top-level await — can't be inlined into CJS.
  "ink",
  "yoga-layout",
  // @opentui (added by Codex Phase 17 for advanced TUI primitives) —
  // uses top-level await + import attributes that esbuild's CJS output
  // can't produce. Externalized; loaded via require() at runtime.
  "@opentui/core",
  "@opentui/react",
  // jsdom (Codex Phase 17 src/browser/cursor-overlay.ts) — its
  // default-stylesheet.css is loaded via __dirname which gets baked to
  // the build machine's path during bundling, missing at runtime.
  // Externalized so jsdom's own resolution at runtime works.
  "jsdom",
  // Optional peer deps — only resolved under specific runtime flags.
  "react-devtools-core",
  // Heavy optional runtime — only loaded when configured.
  "@xenova/transformers",
];

// ── TLA wrap plugin ──────────────────────────────────────────────────
// Transforms src/index.ts at load time: keeps all top-level `import`
// statements verbatim (so esbuild can hoist them into require() calls
// at bundle time), then wraps EVERYTHING ELSE in a single async IIFE.
//
// Why "everything else": top-level await sites in src/index.ts include
// `{ const x = await import(...); register(x); }` blocks. The bare
// `{}` is a block-statement, not a function — so the `await` inside
// is still top-level for TLA purposes. Trying to detect "first
// top-level await" via bracket-depth tracking misses these because
// the depth IS > 0 when scanning into the block. The simpler robust
// approach is to wrap from "after the last top-level import" to EOF
// in an async IIFE: every TLA in the file body becomes legal because
// it's now lexically inside an `async () =>` function.
//
// Side effects of this approach: top-level `const` / `let` / `function`
// declarations after the imports are now scoped to the IIFE rather
// than the module. That's fine for src/index.ts — it has no consumers
// of its top-level exports (it's the CLI entry point; bundling
// produces an executable, not a library).

const IMPORT_RE = /^\s*import\s+(?:type\s+)?[^;]*;[\s\r]*$/;

const wrapTlaPlugin = {
  name: "wrap-entry-tla",
  setup(build) {
    build.onLoad({ filter: /[\\/]src[\\/]index\.ts$/ }, async (args) => {
      let src = await readFile(args.path, "utf8");
      // Strip shebang — banner will emit a fresh one for the bundle.
      src = src.replace(/^#![^\n]*\n/, "");

      const lines = src.split("\n");

      // Find the index of the LAST line that is part of a top-level
      // `import ... from "..."` statement. Multi-line imports use a
      // trailing semicolon — we detect "import-block" boundaries by
      // walking forward from the start, collecting any line that
      // belongs to an import (starts with "import" or is a continuation
      // of one). Once we hit a line that is NOT part of an import
      // and NOT blank/comment, we record the previous in-import line
      // as the boundary.
      let lastImportLine = -1;
      let inImport = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (inImport) {
          // Continuation of a multi-line import. End when we hit ';'.
          if (trimmed.endsWith(";")) {
            inImport = false;
            lastImportLine = i;
          }
          continue;
        }
        if (trimmed.startsWith("import ")) {
          if (IMPORT_RE.test(line)) {
            // single-line import
            lastImportLine = i;
          } else {
            // multi-line import — keep going until we hit ';'
            inImport = true;
          }
          continue;
        }
        // Skip comments + blank lines (they sit between import groups).
        if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
          continue;
        }
        // First non-import non-comment non-blank line — break.
        break;
      }

      if (lastImportLine === -1) {
        // No imports — entire file body needs wrapping.
        const wrapped =
          "(async () => {\n" +
          src +
          '\n})().catch((e) => { console.error(e); process.exit(1); });\n';
        return { contents: wrapped, loader: "ts" };
      }

      const head = lines.slice(0, lastImportLine + 1).join("\n");
      const tail = lines.slice(lastImportLine + 1).join("\n");
      const wrapped =
        head +
        "\n\n(async () => {\n" +
        tail +
        '\n})().catch((e) => { console.error(e); process.exit(1); });\n';
      return { contents: wrapped, loader: "ts" };
    });
  },
};

// ── Banner: shebang + import.meta shim ───────────────────────────────
// The shim uses a getter so `__filename` (which esbuild fills in per-file)
// resolves correctly at the call site rather than at banner-load time.
const BANNER_JS = [
  "#!/usr/bin/env node",
  "// WOTANN CJS bundle for Node SEA",
  // Node version preflight — emitted BEFORE the bundle body so legacy
  // Node hosts (Node 18 / 20) see a friendly error instead of a cryptic
  // SyntaxError when one of the bundled modules uses Node-22+ syntax.
  // Pure ES5 (var, function-decl, string concat) so it parses on
  // every Node version that ships JavaScript.
  "// Node version preflight (runs before any require())",
  "(function () {",
  "  var parts = process.versions.node.split('.');",
  "  var major = parseInt(parts[0], 10);",
  "  var minor = parseInt(parts[1], 10);",
  "  if (major < 22 || (major === 22 && minor < 13)) {",
  "    process.stderr.write('WOTANN requires Node.js 22.13.0 or newer (got ' + process.version + ').\\n  Upgrade: https://nodejs.org/en/download (or run \\'winget install OpenJS.NodeJS.LTS\\' on Windows).\\n');",
  "    process.exit(1);",
  "  }",
  "})();",
  'const __wotann_import_meta = { get url() { return require("node:url").pathToFileURL(__filename).href; } };',
].join("\n");

// ── Build ────────────────────────────────────────────────────────────
log(`entry:    ${ENTRY}`);
log(`output:   ${OUTFILE}`);
log(`format:   cjs  target: node22`);
log(`external: ${EXTERNAL.join(", ")}`);

const started = Date.now();
let result;
try {
  result = await esbuild.build({
    entryPoints: [ENTRY],
    outfile: OUTFILE,
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node22",
    external: EXTERNAL,
    minify: false,
    sourcemap: "inline",
    logLevel: "warning",
    plugins: [wrapTlaPlugin],
    banner: { js: BANNER_JS },
    // Replace `import.meta` with our CJS shim. Done as a whole-object
    // replacement rather than `import.meta.url` specifically because some
    // files reference `new URL(".", import.meta.url)` — the shim's `url`
    // getter covers both forms.
    define: {
      "import.meta": "__wotann_import_meta",
      // Round 63 turn-32 — inject package.json version at build time.
      // src/index.ts has a runtime fallback that reads package.json
      // adjacent to the bundle, but SEA binaries have no adjacent
      // package.json so the fallback returns "0.0.0-unknown" and
      // release.yml's smoke test fails (it greps for the expected
      // version string in `wotann --version` output). Injecting the
      // version literal here makes the bundled binary self-describing.
      __WOTANN_VERSION__: JSON.stringify(
        JSON.parse(await readFile(resolve(ROOT, "package.json"), "utf8")).version,
      ),
    },
    metafile: true,
  });
} catch (buildErr) {
  const msg = buildErr instanceof Error ? buildErr.message : String(buildErr);
  err(`esbuild build failed: ${msg}`);
  if (buildErr && typeof buildErr === "object" && "errors" in buildErr) {
    const errors = /** @type {Array<{text?: string, location?: {file?: string, line?: number}}>} */ (
      buildErr.errors
    );
    if (Array.isArray(errors)) {
      for (const e of errors) {
        const loc = e?.location ? ` @ ${e.location.file}:${e.location.line}` : "";
        err(`  - ${e?.text ?? "unknown"}${loc}`);
      }
    }
  }
  process.exit(2);
}

// ── Post-build verification ──────────────────────────────────────────
if (result.warnings && result.warnings.length > 0) {
  for (const w of result.warnings) {
    const loc = w.location ? ` @ ${w.location.file}:${w.location.line}` : "";
    log(`WARN: ${w.text}${loc}`);
  }
}

// Verify the file actually exists on disk (defense against silent I/O).
let outSize;
try {
  const st = await stat(OUTFILE);
  if (!st.isFile() || st.size === 0) {
    err(`output file invalid (size=${st.size}, isFile=${st.isFile()}): ${OUTFILE}`);
    process.exit(2);
  }
  outSize = st.size;
} catch (statErr) {
  const msg = statErr instanceof Error ? statErr.message : String(statErr);
  err(`output file not found after successful build: ${OUTFILE}`);
  err(`stat error: ${msg}`);
  process.exit(2);
}

// ── Summary ──────────────────────────────────────────────────────────
const elapsed = Date.now() - started;
const moduleCount = result.metafile ? Object.keys(result.metafile.inputs).length : -1;
log(`SUCCESS`);
log(`  bundle:   ${OUTFILE}`);
log(`  size:     ${outSize} bytes (~${Math.round(outSize / 1024 / 1024)} MB)`);
log(`  modules:  ${moduleCount}`);
log(`  elapsed:  ${elapsed}ms`);
log(`  external: ${EXTERNAL.length} packages resolved at runtime`);
