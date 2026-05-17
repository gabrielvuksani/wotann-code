# Dependency Modernization Report

> **Status: REPORT ONLY.** This document does **not** modify `package.json`.
> Dependency bumps are tracked as separate tasks. Every row below is grounded
> in real `npm outdated` / `npm audit` output captured on the date shown.

- **Date:** 2026-05-17
- **Node:** v25.9.0 (engines: `>=22.13.0`)
- **Source commands:** `npm outdated --json`, `npm audit --json`
- **Dependency totals (npm audit metadata):** prod 137, dev 352, optional 136, peer 1 — 559 total
- **Vulnerabilities:** 0 critical, 0 high, **2 moderate**, 0 low

---

## 1. Security snapshot (`npm audit`)

| Package | Severity | Direct? | Advisory | Vulnerable range | Fix |
|---|---|---|---|---|---|
| `@anthropic-ai/sdk` | moderate | yes (runtime) | [GHSA-p7fg-763f-g4gf](https://github.com/advisories/GHSA-p7fg-763f-g4gf) — insecure default file permissions in local-FS memory tool (CWE-732) | `>=0.79.0 <0.91.1` | `0.96.0` (**semver-major**) |
| `brace-expansion` | moderate | no (transitive) | [GHSA-f886-m6hf-6m8v](https://github.com/advisories/GHSA-f886-m6hf-6m8v) — zero-step sequence ReDoS / memory exhaustion (CWE-400, CVSS 6.5) + [GHSA-v6h2-p8h4-qcjw](https://github.com/advisories/GHSA-v6h2-p8h4-qcjw) (low) | `4.0.0 - 5.0.4` | available |

### brace-expansion — the existing override is **partially effective** (verified)

`package.json` already pins `"brace-expansion": "2.0.3"` in `overrides`. Empirical
inspection of `node_modules` shows:

- `node_modules/brace-expansion` → **2.0.3** (override working at top level — safe, pre-4.x)
- `node_modules/minimatch/node_modules/brace-expansion` → **4.0.0** (nested copy `minimatch` demands; **still in the vulnerable `>=4.0.0 <5.0.5` range**)

So `npm audit` continues to flag `brace-expansion` because the moderate ReDoS hits the
nested 4.x copy that the current `2.0.3` override does not reach (it pins the wrong major
line for that branch). **Recommendation:** broaden the override to also cover the 4.x
tree (e.g. add a scoped/version-range override that resolves the `minimatch` branch to a
patched `brace-expansion >= 5.0.5`, or bump `minimatch`). Out of scope for this report —
flagged for the dedicated override task. **This is not "already fully handled."**

---

## 2. Full outdated inventory (`npm outdated`)

Legend: **R** = runtime (`dependencies`), **D** = dev-only, **O** = optional, **P** = peer.
"Major?" = is `latest` a semver-major jump from `current`.

| Package | Type | Current | Wanted | Latest | Major? | Risk | Recommendation |
|---|---|---|---|---|---|---|---|
| `@anthropic-ai/sdk` | R | 0.82.0 | 0.82.0 | 0.96.0 | **yes** (0.x → 0.x, pre-1.0 minors are breaking) | High — breaking API surface + the only flagged **runtime** CVE | **DEFER (known)** — do not blind-bump; needs a dedicated migration + full test pass |
| `@anthropic-ai/claude-agent-sdk` | D + P (optional peer) | 0.2.141 | 0.2.141 | 0.3.143 | **yes** (0.2 → 0.3) | High — breaking minor, and it is an optional **peer** so a bump must move the `peerDependencies` range too | **DEFER** — coordinate with SDK migration; verify against the `@anthropic-ai/sdk` bump |
| `eslint` | D | 9.39.4 | 9.39.4 | 10.4.0 | **yes** (9 → 10) | Med — flat-config/plugin churn across the v10 boundary; dev-only so no runtime risk | **NEEDS-TESTING** — bump on a branch, run `npm run lint` + check `@typescript-eslint` / `eslint-plugin-react-hooks` compatibility |
| `eslint-config-prettier` | D | 9.1.2 | 9.1.2 | 10.1.8 | **yes** (9 → 10) | Low — config-only; v10 mainly drops legacy `.eslintrc` shims | **NEEDS-TESTING** — pair with the eslint 10 bump; verify `eslint.config.js` still resolves |
| `ink` | R | 6.8.0 | 6.8.0 | 7.0.3 | **yes** (6 → 7) | Med — runtime TUI renderer; v7 may shift React/reconciler peer + rendering behavior. `ink-text-input`/`ink-testing-library` must move in lockstep | **NEEDS-TESTING** — full TUI smoke + `ink-testing-library` suite required before merge |
| `esbuild` | D | 0.27.7 | 0.27.7 | 0.28.0 | **yes** (0.27 → 0.28, pre-1.0 minor = breaking) | Low — build/transform tool, dev-only; 0.28 changes are usually small but pre-1.0 | **NEEDS-TESTING** — bump on a branch, run `npm run build` + vitest |
| `onnxruntime-node` | O | 1.24.3 | 1.26.0 | 1.26.0 | no (minor) | Med — native ONNX runtime (optional dep). Native ABI sensitive to Node 25 | **NEEDS-TESTING** — minor only and `wanted`==`latest`, but native; rebuild + smoke the embeddings path |
| `better-sqlite3` | R | 12.8.0 | 12.10.0 | 12.10.0 | no (patch/minor) | Med — runtime native addon; safe semver, but native rebuild risk on Node 25 | **NEEDS-TESTING** — within `^12`, `wanted`==`latest`; rebuild + run DB-touching tests, then safe |
| `zod` | R | 4.3.6 | 4.4.3 | 4.4.3 | no (minor) | Low — runtime schema lib, pure JS, semver-disciplined within v4 | **SAFE-NOW** — within `^4`, additive minor; covered by `npm install` + existing tests |
| `react` | R | 19.2.4 | 19.2.6 | 19.2.6 | no (patch) | Low — runtime, patch within 19.2.x | **SAFE-NOW** — patch only; keep `@types/react` aligned |
| `ws` | R | 8.20.0 | 8.20.1 | 8.20.1 | no (patch) | Low — runtime WebSocket lib, patch within `^8` | **SAFE-NOW** — patch only |
| `isomorphic-dompurify` | R | 3.10.0 | 3.13.0 | 3.13.0 | no (minor) | Low — runtime sanitizer; security-positive to keep current within `^3` | **SAFE-NOW** — additive minor; security-relevant, prefer sooner |
| `@napi-rs/keyring` | O | 1.2.0 | 1.3.0 | 1.3.0 | no (minor) | Low — optional native credential store, minor within `^1` | **SAFE-NOW** — optional + minor; rebuild on install |
| `@types/node` | D | 25.5.0 | 25.8.0 | 25.8.0 | no (minor) | Low — types only, no runtime footprint | **SAFE-NOW** — types-only minor |
| `@typescript-eslint/eslint-plugin` | D | 8.58.2 | 8.59.3 | 8.59.3 | no (minor) | Low — dev lint plugin, minor within `^8` | **SAFE-NOW** — bump with parser in lockstep |
| `@typescript-eslint/parser` | D | 8.58.2 | 8.59.3 | 8.59.3 | no (minor) | Low — dev lint parser, minor within `^8` | **SAFE-NOW** — keep version-locked to the plugin |
| `@vitest/coverage-v8` | D | 4.1.5 | 4.1.6 | 4.1.6 | no (patch) | Low — dev test tooling, patch; must match `vitest` | **SAFE-NOW** — bump together with `vitest` |
| `vitest` | D | 4.1.5 | 4.1.6 | 4.1.6 | no (patch) | Low — dev test runner, patch within `^4` | **SAFE-NOW** — bump together with `@vitest/coverage-v8` |
| `tsx` | D | 4.21.0 | 4.22.1 | 4.22.1 | no (minor) | Low — dev TS runner (`dev`/`wotann` scripts), minor within `^4` | **SAFE-NOW** — additive minor |
| `prettier` | D | 3.8.2 | 3.8.3 | 3.8.3 | no (patch) | Low — dev formatter, patch within `^3` | **SAFE-NOW** — patch only |

---

## 3. Prioritized recommendations

### P0 — Security-driven, but DEFER (do not blind-bump)

1. **`@anthropic-ai/sdk` 0.82.0 → 0.96.0** — the only flagged **runtime** CVE
   (insecure default file permissions, GHSA-p7fg-763f-g4gf). This is a **known
   deferred semver-major** (0.x pre-1.0 minors are breaking). Requires a dedicated
   migration task: review breaking changes 0.82→0.96, update call sites, full
   `npm run typecheck` + vitest. **Do not auto-bump.**
2. **`brace-expansion` nested 4.0.0** — already partially overridden, but the
   `2.0.3` pin does not reach the `minimatch` nested 4.x copy that audit flags.
   Broaden the override (or bump `minimatch`) so the nested tree resolves to a
   patched `>= 5.0.5`. Tracked as the override task — **not yet fully handled.**

### P1 — Safe now (in-range, low risk, ship with a normal `npm install` + existing test run)

`zod`, `react`, `ws`, `isomorphic-dompurify` (security-relevant — prefer sooner),
`@types/node`, `tsx`, `prettier`, plus the lockstep pairs
`@typescript-eslint/{eslint-plugin,parser}` and `vitest` + `@vitest/coverage-v8`,
and the optional `@napi-rs/keyring`. All are patch/in-`^range` minor bumps with
no semver-major risk. `wanted` == `latest` for every one of these.

### P2 — Needs testing on a branch (native or build-path bumps)

- **`better-sqlite3` 12.8.0 → 12.10.0** — in-range minor but native; rebuild +
  run DB-touching tests on Node 25 before merge.
- **`onnxruntime-node` 1.24.3 → 1.26.0** — optional native ABI; rebuild + smoke
  the embeddings path.
- **`esbuild` 0.27.7 → 0.28.0** — pre-1.0 minor = breaking; run `npm run build`
  + vitest.

### P3 — Major framework bumps (plan a dedicated task each)

- **`ink` 6 → 7** (runtime TUI) — must move `ink-text-input` /
  `ink-testing-library` in lockstep; full TUI + testing-library smoke required.
- **`eslint` 9 → 10** + **`eslint-config-prettier` 9 → 10** — dev-only; bump as
  one unit, verify `eslint.config.js` flat-config + `@typescript-eslint` /
  `eslint-plugin-react-hooks` v10 compatibility.
- **`@anthropic-ai/claude-agent-sdk` 0.2 → 0.3** — optional peer; a bump must
  also widen the `peerDependencies` range, and should be coordinated with the
  `@anthropic-ai/sdk` migration above.

---

## 4. Summary

| Bucket | Count | Action |
|---|---|---|
| Safe now (P1) | 11 | Routine bump, covered by `npm install` + existing tests |
| Needs testing (P2) | 3 | Branch + native rebuild / build verification |
| Major / deferred (P0+P3) | 5 | Dedicated migration task each; **never blind-bump** |

No critical or high vulnerabilities. The two moderate findings
(`@anthropic-ai/sdk`, `brace-expansion`) are both **deferred / partially
handled** and explicitly excluded from any auto-bump. This report changes no
files; bumps are tracked as separate tasks.
