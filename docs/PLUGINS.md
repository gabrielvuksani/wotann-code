# WOTANN Plugins — v1 Specification

A **WOTANN plugin** is a directory containing a single `plugin.yaml`
manifest at its root plus the entry module the manifest points at.
Plugins extend WOTANN with new memory backends, tools, providers,
skills, or I/O channels without forking core. This document describes
the v1 manifest format and the loader pipeline that consumes it. It
covers Stage 1 (manifest parsing + filesystem discovery); marketplace
integration is a follow-up (see `Stage 2` below).

## Directory layout

```
my-plugin/
  plugin.yaml      # required, lives at the root of the plugin dir
  index.js         # entry module (path set by manifest.entry)
  README.md        # optional
  ...              # additional source / asset files
```

A plugin is identified by the directory that contains `plugin.yaml`.
Nested manifests are **not** considered — `discoverPlugins(rootDir)`
walks exactly one level deep below `rootDir`.

## Manifest schema (v1)

| Field          | Required | Type       | Notes                                                     |
| -------------- | -------- | ---------- | --------------------------------------------------------- |
| `name`         | yes      | `string`   | Must match `/^[a-z0-9-]+$/`. Globally unique.             |
| `version`      | yes      | `string`   | Semver `MAJOR.MINOR.PATCH` with optional `-prerelease`.   |
| `kind`         | yes      | `string`   | One of `memory`, `tool`, `provider`, `skill`, `channel`.  |
| `entry`        | yes      | `string`   | Non-empty path (relative to the plugin dir).              |
| `description`  | no       | `string`   | One-line summary surfaced in UIs.                         |
| `capabilities` | no       | `string[]` | Free-form capability labels — interpretation is per-kind. |
| `author`       | no       | `string`   | Author or organisation name.                              |
| `license`      | no       | `string`   | SPDX identifier (e.g. `MIT`, `Apache-2.0`).               |
| `homepage`     | no       | `string`   | Project URL.                                              |

Unknown top-level fields are **accepted and ignored**. This keeps the
v1 manifest forward-compatible with later WOTANN versions: a v2
field will simply be ignored by a v1 loader instead of crashing it.

### Complete example

```yaml
name: memory-honcho
version: 1.2.3
kind: memory
entry: ./index.js
description: "Honcho cross-session user modelling backend."
author: WOTANN Authors
license: MIT
homepage: https://wotann.com
capabilities:
  - on_session_end
  - on_pre_compress
```

### Minimal example

```yaml
name: tiny-tool
version: 0.1.0
kind: tool
entry: main.js
```

## Lifecycle

1. **Discover** — `discoverPlugins(rootDir)` walks one level deep below
   `rootDir`, looking for `plugin.yaml` files. Every match becomes a
   `DiscoveredPlugin` record. Subdirectories without a manifest are
   skipped; subdirectories with an invalid manifest still appear in the
   result, with `manifest: null` and the parse errors attached.
2. **Parse** — `parsePluginManifest(yamlContent)` accepts the manifest
   text and returns `{ ok, manifest? , errors? }`. The parser never
   throws: YAML syntax errors, missing required fields, and type
   mismatches all surface as `ok: false` with a list of human-readable
   error strings.
3. **Validate** — performed inside `parsePluginManifest` against the
   schema above. Required fields are checked first; type / shape
   checks run next; unknown fields are accepted but ignored.
4. **Load** _(Stage 2)_ — once a manifest validates, the plugin's
   `entry` module will be dynamically imported by the marketplace
   loader. Stage 1 does not perform this step.
5. **Register** _(Stage 2)_ — the marketplace will route the loaded
   exports to the registry that matches `kind` (memory backend
   registry, tool registry, provider registry, etc.).

## Failure semantics

- `parsePluginManifest` is **pure**: it accepts a string, performs no
  filesystem reads, and returns a result record.
- `discoverPlugins` is **non-throwing**: filesystem errors for an
  individual plugin are reported in that plugin's `errors` array; the
  scan continues for siblings.
- Multiple validation errors are surfaced **together** in one
  `errors` array. The loader does not short-circuit on the first
  failure — this keeps developer feedback fast.

## Stage 2 (not in this release)

Integration with `src/marketplace/` is intentionally deferred. The
manifest loader in `src/plugins/manifest-loader.ts` is currently
exported as a self-contained primitive. Stage 2 will wire it into
`src/marketplace/registry.ts` so that installable plugins discovered
from a marketplace tarball or git source produce typed registrations
in the matching subsystem.
