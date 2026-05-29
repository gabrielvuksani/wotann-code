# WOTANN — AppV4 Renderer Decision: Ink + `<Static>` vs OpenTUI

**Date:** 2026-05-29 · **Baseline:** `a54501f8` (v0.5.94) · **Status:** DECISION (evidence-based; for user sign-off)
**Question (from the user):** *"Decide whether building AppV4 on OpenTUI (@opentui/react) is the best way forward, and if so make it the rebuild target."*

> Evidence: a 4-agent research workflow (`wf_221e7685-78a`) + an empirical Node-runtime load test + the source-read parity analysis. This doc supersedes the "keep OpenTUI as a strategic spike" framing in `VERIFICATION-LEDGER.md` §C5 — see §6.

---

## 0. The answer in three sentences

**Build AppV4 on Ink + `<Static>`, NOT on OpenTUI.** The decisive blocker is empirical and hard: **OpenTUI loads its Zig core via `bun:ffi`, so it does not run under stock Node** — and wotann is a Node/npx-distributed CLI whose runtime can't move to Bun without a project-wide upheaval (daemon, npx path, the just-hardened Node-25 mount). OpenTUI is genuinely the more modern renderer on several axes (built-in markdown/diff/code, native scrollback, structural flicker-freedom) and is the field's trend — so we **harvest those wins on Ink** instead, keep OpenTUI on a "someday/if-we-move-to-Bun" radar, and retire the dead-under-Node `opentui-chat` fork.

---

## 1. The decisive fact — OpenTUI is dead-on-arrival under Node (triangulated)

| Signal | Evidence |
|---|---|
| **Runtime load test** | `node --input-type=module -e "await import('@opentui/core')"` under **Node v25.9.0** → **`Error: bun-ffi-structs requires Bun or Node.js with node:ffi enabled (--experimental-ffi --allow-ffi)`** |
| **Dist source** | `grep bun:ffi node_modules/@opentui/core/dist` → hits in `index-*.js`, `parser.worker.js`, `runtime-plugin.d.ts` |
| **Manifest** | `@opentui/core` `package.json` `engines: bun >=1.3.0`; docs: *"currently exclusive to Bun runtime"* (research agent, high confidence) |

**What this means:** wotann's existing `--renderer opentui` path (`opentui-chat.ts`, wired at `src/index.ts:504-519`) **typechecks** (`tsc --noEmit` exit 0) but has **never successfully run under Node** — it throws on import. The POC's apparent "it's wired and compiles" was a false comfort; the native FFI bridge fails at runtime.

**The only ways to run OpenTUI for wotann users, both rejected as a foundation bet:**
- **Migrate wotann to the Bun runtime** — a project-wide migration (KAIROS daemon, build pipeline, `npx wotann` / `npm i -g` distribution, the Node-25 `_handle` mount hardening from PRs #35-#38). Far beyond "rebuild the TUI"; out of scope and high-risk.
- **Run Node with `--experimental-ffi --allow-ffi`** — experimental Node FFI, requires a re-exec'ing launcher with those flags (re-introducing exactly the mount-path fragility that caused the 3-session `npx wotann` silent-exit saga), expands the security surface, and is unproven across wotann's diverse target terminals/OSes. Inappropriate as the foundation for a production CLI.

---

## 2. To be fair — OpenTUI's genuine strengths (why this was a real question, not a strawman)

The research confirmed OpenTUI is a serious, modern renderer, not the "unmaintained 0.2.x fork" the original memo implied:
- **Built-in `<markdown>` (marked), `<code>` (web-tree-sitter syntax highlighting), `<diff>`** — wotann's #2 gap (no rich rendering in the TUI) would be solved *out of the box*.
- **`<scrollbox>` with `stickyScroll: 'bottom'`** — literally "default for chat/logs"; fixed-chrome + follow-latest for free, on a **cell-buffer renderer that is structurally flicker-free** (no erase-and-rewrite class at all).
- **`@opentui/react` is a full React reconciler** → the React mental model + ~half of wotann's shell (slash router, themes, `markdown-stream`, command registry) would port verbatim or be *replaced by richer natives*.
- **Full kitty-keyboard + mouse + selection**, focus/zIndex/overlays, and a **real testing story** (`createTestRenderer`, `captureCharFrame`, React `testRender`) — which would fix the skipped `AppV3.test`.
- **Production-proven**: opencode (by the same org) migrated its TUI **Go/Bubble Tea → SolidJS-on-OpenTUI** (see §4). Active investment (11.4k★, 937 commits, multiple reconcilers, Zig core).

These are real. They're why "harvest the wins on Ink" (§5) is the right response — not "OpenTUI is bad."

---

## 3. Why it's still not the Phase-1 target (blockers, ranked)

1. **Runtime incompatibility (decisive)** — Bun/experimental-FFI only; wotann is Node/npx. §1.
2. **No inline raster images** — OpenTUI has *zero* kitty/iTerm2/sixel support (the "jimp" premise was stale; v0.3.0 has no image lib). wotann ships true inline images today via `KittyGraphics`. On OpenTUI you'd get colored-cell downsampling, or rebuild an out-of-band escape layer that *fights* OpenTUI's full-frame repaint (same problem wotann's Ink hack has — possibly worse). A net image regression.
3. **Pre-1.0 extreme churn** — v0.3.0 landed one day before this eval; v0.2.8→v0.2.16 within two weeks, multiple releases/day. Host-element/hook/ScrollBox APIs can break between minors. Foundation-grade stability is unproven.
4. **`PromptInput` is a from-scratch rewrite** — its 608 LOC (vim modes, cross-session history, Ctrl+R search, Esc-Esc edit-prev, paste-image interception) have no OpenTUI native equivalent; adopting `<input>` *drops* features.
5. **Pervasive keymap-translation cost** — 11 `useInput` sites (incl. the 230-line PromptInput block + OnboardingTour) each need ink→`useKeyboard` `KeyEvent` translation; subtle Shift+Enter/alt/paste bugs are easy.
6. **No built-in theme system / no Modal primitives** — must be built on top (wotann has its own theme system to port regardless).
7. **Thin adoption / bus factor** — one production user (opencode), same author org.

---

## 4. The competitor renderer landscape (web-verified — also closes the survey's blind spot)

The field is **bimodal**, and the most polished agent CLIs sit in the **native cell-buffer** camp:

| Tool | Renderer camp | Stack (verified via dependency manifests) |
|---|---|---|
| **Codex** | Native cell-buffer | Rust / **ratatui** + crossterm, syntect (syntax), pulldown-cmark (md), diffy (diff) |
| **Charm Crush** | Native cell-buffer | Go / **Bubble Tea** + glamour (md) + chroma (syntax) + go-udiff |
| **opencode** | Native cell-buffer | **SolidJS on OpenTUI** (migrated from Go/Bubble Tea) — `@opentui/core`+`@opentui/solid`+`@opentui/keymap` |
| **gemini-cli** | React/Ink | Node / forked ink (`@jrichman/ink`) + react 19 + lowlight + diff |
| **Claude Code** | React/Ink | (the wotann north-star) |
| **aider** | Python | prompt_toolkit + Rich + pygments |

**Trend:** momentum is toward native cell-buffer (Codex did TS→Rust; opencode did Go→OpenTUI); *no surveyed tool moved native→Ink*. **But** the user's stated north-star — Claude Code — **stays on React/Ink**, which proves the target "addictive" feel is reproducible on Ink with `<Static>` discipline (consistent with wotann's own flicker RCA). So the trend is real but **not a forcing function** for wotann, especially given the Node blocker.

**Agent-conflict reconciled (honest note):** one agent declared "opencode is Go/Bubble Tea, premise busted" (reading the *old* `v0.1.0` go.mod); another found the *current* package.json + CONTRIBUTING.md showing **SolidJS-on-OpenTUI**. Resolution: opencode **migrated** Go→OpenTUI; the current-file read wins. *Also* notable: opencode is now spinning up an **Electron + SolidJS + ghostty-web** desktop GUI — a signal that even the OpenTUI flagship sees terminal-rendering ceilings (especially images). This *reinforces* keeping wotann's premium image/desktop ambitions on a stack that doesn't fight them.

---

## 5. The decision — Ink + `<Static>` AppV4, harvesting OpenTUI's wins manually

Build the rebuild on **Ink** (keep the hardened mount/guard/alt-buffer/viewport/KittyGraphics infra), and deliberately build the things OpenTUI would have given for free:

| OpenTUI freebie | How we get it on Ink |
|---|---|
| Flicker-free committed history | `<Static>` for finalized turns + one bounded live streaming row (flicker RCA P0-P1) |
| Fixed header/footer + follow-latest | The same `<Static>`+pinned-footer move (resolves the abandoned sticky-layout) |
| Built-in `<markdown>`/`<code>`/`<diff>` | **Resurrect** the dormant `DiffViewer.tsx` + wire `markdown-stream.ts`; add a syntax highlighter (lowlight/cli-highlight, as gemini-cli does) |
| Native scrollback | Ink `<Static>` rows become real terminal scrollback (works in inline/tmux mode too) |
| Testing | `ink-testing-library` (already a devDep) + a PTY byte-trace harness for the flicker acceptance gate |

**What wotann keeps that OpenTUI would have cost us:** the Node/npx distribution + Node-25 mount hardening, true inline images (`KittyGraphics` kitty/iTerm2/sixel), and the entire feature-complete v3 plumbing. Net: Ink+`<Static>` delivers every one of the user's hard requirements (fixed chrome, no flicker, rich rendering, interactive commands) **without the runtime blocker, the image regression, or the pre-1.0 churn.**

---

## 6. The `opentui-chat` fork — retire it (it can't run for users)

`VERIFICATION-LEDGER.md` §C5 softened to "keep OpenTUI as a strategic spike, not delete." **The empirical Node-load failure overrides that:** a spike that throws on import under the only runtime wotann ships can't function as a spike. Recommendation:
- **Remove `opentui-chat.ts` + the `--renderer opentui` branch** (`src/index.ts:504-519`) and the third agent-loop site it carries — *or*, if kept for future experiments, **hard-guard it behind a runtime check** that detects Bun/`node:ffi` and prints an honest refusal under stock Node (no more silently-DOA flag). Deleting is cleaner (it's an unmaintained 365-LOC POC and removes a third drifted agent loop). This also closes a `bootstrap.ts:86-92` staleness (its "single TUI shell" comment ignores the opentui path).

---

## 7. Someday / maybe — when OpenTUI would become viable

Re-open this decision **if** any of: (a) wotann adopts the Bun runtime for first-class reasons (not just the TUI); (b) Node's `node:ffi` graduates from experimental to stable AND wotann is willing to depend on it; (c) OpenTUI ships a Node-native (N-API) loader and reaches ≥1.0 with inline-image support. Until then, OpenTUI is a watch-item, not a target. (The harvested-on-Ink architecture in §5 — `<Static>` history, resurrected markdown/diff — would also make a *future* OpenTUI port easier, since the render contract would already be clean.)

---

## 8. Reconciliation with the chosen plan + effort

You chose **"surgical Ink fix now → rebuild as Phase 1."** This decision fits cleanly:
- **Phase 0.5 (surgical, ~2-3 days):** `<Static>` + pinned chrome + kill idle timers in the *current* AppV3 → ships no-flicker + fixed-header/footer immediately. Renderer-independent; pure Ink. **Not wasted** — it *is* the AppV4 render model, proven in place first.
- **Phase 1 (AppV4 on Ink, weeks):** clean shell on the same Ink+`<Static>` model + resurrect markdown/diff + unify the command system (incl. the dead-on-arrival command coverage from ledger §C1) + real telemetry + inline pickers (resurrect `OptionPicker`/`ModelPicker`). **No renderer migration, no Bun, no image regression.**
- **Decommission `opentui-chat`** as part of Phase 0.5/1 cleanup.

---

## 9. Honest residuals & provenance
- **Empirically verified:** the Node-load failure (the decisive fact) was run live on Node v25.9.0 — not inferred from `engines`.
- **`--experimental-ffi` path not benchmarked:** I did not test whether `node --experimental-ffi --allow-ffi` makes OpenTUI run, because even if it does, depending on experimental Node FFI for the production mount path is rejected on risk grounds (§1). If you want, I can spike it to quantify — but it doesn't change the recommendation.
- **OpenTUI's image story** is "no protocol images; colored-cell downsampling only" — triple-checked (deps, renderable exports, lib index) by the research agent; high confidence.
- **opencode-on-OpenTUI** rests on a current-file read (package.json + CONTRIBUTING.md) over a dissenting agent's stale-tag read; high confidence but worth a glance if it becomes load-bearing.
- Competitor renderer camps verified via each tool's dependency manifest (Cargo.toml/go.mod/package.json/requirements.txt), not READMEs.

### Bottom line
The question was worth asking — OpenTUI is the modern, on-trend renderer and a direct competitor ships on it. But for a **Node/npx-distributed CLI with first-class inline images and a just-hardened mount path, OpenTUI's `bun:ffi` runtime requirement is disqualifying as the Phase-1 foundation.** Build AppV4 on **Ink + `<Static>`**, harvest OpenTUI's rendering wins manually (resurrect markdown/diff, adopt the static-history model), retire the DOA OpenTUI fork, and revisit only if wotann moves to Bun.
