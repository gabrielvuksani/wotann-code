# Skills

WOTANN's skill system gives the agent **progressive-disclosure
playbooks**: focused markdown documents that are surfaced by name,
file-path, or trigger keyword and injected into the model's context
only when relevant. This keeps the base prompt small while still giving
the model deep, task-specific guidance on demand.

This document describes what actually exists in the code
(`src/skills/`). It is not aspirational.

---

## What a skill is

A skill is a single markdown file (or an `agentskills.io`-style
directory containing a `SKILL.md`) with a YAML frontmatter header and a
markdown body. The frontmatter is metadata used for discovery and
gating; the body is the instruction text that gets injected.

Three sources are merged at registry init (`src/skills/loader.ts`):

| Source | Where | Count today |
|---|---|---|
| **Filesystem skills** | `skills/**/SKILL.md` in the repo | 138 entries in the current tree |
| **Vendored imports** | `skills/<subdir>/...` (for example `scientific/`) | Included in the 138 filesystem entries |
| **`BUILT_IN`** | `BUILT_IN_SKILLS` array, code-embedded in `src/skills/loader.ts` | 18 always-available guards |

Counts are computed (not hand-maintained) by
[`scripts/generate-readme-numbers.mjs`](../scripts/generate-readme-numbers.mjs);
`prompts/list` and the CLI read the live registry, never a hardcoded
number.

The registry also opportunistically discovers skills written for
**other agent tools** so you don't have to re-author them
(`discoverCrossToolSkills`): it scans `.wotann/skills`, `.claude/skills`,
`.cursor/rules`, `.codex/skills`, `.gemini/rules`, `.crush/rules`,
`.cline/rules`, and `.copilot/skills`, in both your home directory and
the project directory.

---

## Frontmatter

The loader accepts two frontmatter shapes. Both are tolerant of key
order and blank lines around the `---` fences. Only `name` and
`description` are required — a file missing either is silently skipped.

### Native WOTANN shape (`parseSkillFrontmatter`, `loader.ts`)

```yaml
---
name: fix-null-check
description: Add defensive null-checks where a crash trace points
version: 1.0.0                # optional — also read from metadata.version
license: MIT                  # optional
compatibility: ">=0.5.0"      # optional, free-form
context: fork                 # "fork" (default) | "main"
category: quality             # optional, defaults to "custom"
paths: ["**/*.ts", "**/*.tsx"]        # glob(s) that auto-activate this skill
not_for: ["**/*.test.ts"]             # globs that REJECT activation (alias: notFor)
always: false                 # true = passively active (ambient), not user-prompted
allowed-tools: ["read_file", "edit_file"]   # aliases: allowedTools, allowed_tools
requires:
  bins: ["go"]                # ALL of these binaries must be on PATH
  anyBins: ["python3", "python"]   # at least ONE of these
  env: ["OPENAI_API_KEY"]     # these env vars must be set
  os: ["darwin", "linux"]     # darwin | linux | win32
metadata:                     # arbitrary string map (extraMetadata)
  compose: "true"             # opt this skill into SkillCompositor chaining
  input: "code"
  output: "review"
tool_rules:                   # optional declarative tool-flow rules — see below
  - type: init
    tool: read_file
---
```

`context: fork` runs the skill in an isolated subagent so its
instructions don't pollute the main conversation context;
`context: main` injects inline.

### `agentskills.io` shape (`skill-standard.ts`)

WOTANN also loads the `agentskills.io` SKILL.md standard verbatim
(`parseAgentSkillFile`). Recognized keys: `name`, `description`,
`version`, `license`, `domain`, `tier`
(`system | curated | experimental`), `author` (`{name,email,url}`),
`tags`/`keywords`, `triggers`, `requires`/`requirements`,
`allowedTools`, `inputModes`/`outputModes`, `mcpServers`, `providers`,
`models`, `outputs`, `effort` (`low | medium | high | max`),
`disable-model-invocation`, `user-invocable`, `agent`, nested `paths:`
(`read` / `write`), nested `shell:` (`allow` / `deny`), nested `hooks:`
(`once`), and a nested `compatibility:` block. A directory is treated as
a skill when it contains a `SKILL.md` file, or when the path itself ends
in `SKILL.md`.

```yaml
---
name: repo-map
description: Build a source map before changing a large repository
effort: high
user-invocable: true
disable-model-invocation: false
paths:
  read: ["src/**", "tests/**"]
  write: ["docs/**"]
shell:
  allow: ["rg", "git status", "npm test"]
  deny: ["git push", "rm -rf"]
hooks:
  once: ["PostToolUse"]
---
```

---

## Tool-flow rules (`tool_rules`)

A skill may declare a state-machine over tool calls. The runtime
forwards an activated skill's rules to the per-session
`SkillRulesProvider`, and the `tool-flow-gate` middleware (PIPELINE
layer ~24.7) enforces them, surfacing violations in `result.followUp`.
Four rule kinds (`src/skills/tool-rules-parser.ts`):

```yaml
tool_rules:
  - type: init        # this tool must be the FIRST tool call
    tool: read_file
  - type: continue    # after `after`, only `allowed` tools may follow
    after: edit_file
    allowed: [read_file, run_tests]
  - type: terminal    # after this tool, the turn must end
    tool: submit
  - type: child       # `child` may only be called while `parent` is active
    parent: plan
    child: write_file
```

Malformed `tool_rules` **throw** at parse time — the skill is rejected
rather than loaded with silently no-op rules (quality bar: honest
failure over silent degradation). Skills without the field load
unchanged.

---

## Activation & preflight

The registry resolves which skills are relevant by:

- **Path match** — a skill whose `paths` glob matches a file in play is
  a candidate; a `not_for` match vetoes it.
- **`always: true`** — passively/ambiently active, injected without an
  explicit request (and excluded from the user-invocable `prompts/list`).
- **Explicit selection** — by name via the CLI or the MCP `prompts/get`
  surface.

Before a skill runs, a **preflight** (`PreflightResult`) checks
`requires`: missing `bins`, an unsatisfied `anyBins` set, missing `env`
vars, and an `os` mismatch each block the skill with a clear message
(`whichBinary` from `src/utils/platform.ts` resolves binaries
cross-platform; `os` is matched against Node's `platform()`).

---

## Skill composition

Skills that set `metadata.compose: "true"` plus `input`/`output` type
labels can be **chained**. `SkillRegistry.composeSkills(source, goal,
input, invokers)` uses `SkillCompositor` to find the shortest chain
from the `source` type to the `goal` type and executes each link with
the supplied invoker closure. Returns `null` when no chain exists.

---

## Security & size limits

Every skill installed from an external source is scanned by
`SkillsGuard` (`src/security/skills-guard.ts`) — static analysis for
code-injection vectors (`eval`, dynamic `Function`, command invocation)
and prompt-injection patterns, rated `critical | high | medium | low |
info`.

Hard limits (`src/skills/limits.ts`):

- **`MAX_SKILL_FILE_SIZE` = 100 KiB** per skill file
  (`SkillTooLargeError`).
- **`MAX_SKILL_DESCRIPTIONS_SIZE` = 50 KiB** total across all injected
  descriptions, so the system-prompt budget can't be blown by many
  skills at once (`SkillDescriptionsTooBigError`).
- **`SKILL_IO_CONCURRENCY` = 16** — bounded parallelism for skill file
  I/O.

Shell injection syntax is explicit and parse-only until a caller chooses
to execute it (`extractSkillShellInjections`, `skill-standard.ts`):

- Inline command: `!cmd npm test`
- Fenced command block:

  ````markdown
  ```!
  npm run typecheck
  npm run lint -- --quiet
  ```
  ````

The parser records the command text, source (`inline` or `fenced`), and
line number. Execution policy is controlled separately by `shell.allow`
/ `shell.deny` and the host's tool permissions.

---

## CLI

```bash
# Discover
wotann skills list                       # list available skills
wotann skills search <query>             # keyword search
wotann skills cost [today|week|month]    # skill-usage cost tracking

# Install (writes into ~/.wotann/skills or the workspace)
wotann skills install <source> \
  --target user|workspace \              # default: user
  --force \                              # overwrite same-named skill
  --version <git-tag-or-branch> \        # git sources only
  --subdir <path-to-SKILL.md> \          # sub-dir inside the source
  --verify-checksum <sha256>             # reject on SKILL.md hash mismatch

# Sources: a git URL, a local path, or an https tarball.
# (A registry source is parsed but not yet supported — use git/https/local.)

# Provenance-tracked external sources (GitHub / GitLab / Gitea)
wotann skill source list [--json]

# Emit an agentskills.io-compatible bundle (SKILL.md per skill + manifest.json)
wotann skills export-agentskills <out-dir>
```

`wotann skills install` runs the `SkillsGuard` scan and (for git/https)
the same OSV.dev malware/CVE pre-flight described in
[`MCP.md`](MCP.md) before anything is written to disk. Installs are
immutable with respect to the source — the installer stages, validates,
then commits; it never mutates the source.

---

## Exposing skills to other tools

Because every skill is a uniform prompt template, WOTANN can publish
its skill catalogue as **MCP prompts**. When a `SkillRegistry` is wired
into the MCP server, `prompts/list` returns the user-invocable subset
(skills with `always: true` are excluded — they're ambient, not
user-prompted) and `prompts/get` renders one skill's body,
interpolating any `{{argument}}` placeholders. See
[`MCP.md`](MCP.md) and `src/mcp/skills-as-prompts.ts`.
