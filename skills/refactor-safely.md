---
name: refactor-safely
description: Refactor with a safety net. Forces tests-first, small reversible steps, and runs the full verification chain after each step. Use when restructuring non-trivial code, extracting a module, renaming public types, or untangling spaghetti. Refuses to start until tests exist and pass.
type: workflow
---

# Refactor Safely — Tests-First, Step-Sized, Reversible

A refactor that is one big commit is not a refactor — it is a rewrite. This skill enforces the mechanics that make refactors safe: green tests before you start, one transformation per commit, and a working tree that always typechecks.

## When to invoke

- Extracting logic from a 1500-line file into smaller modules.
- Renaming a public type that is referenced in 20+ places.
- Untangling a circular dependency.
- Replacing a class hierarchy with composition.
- Migrating from one library to another with a different API.

## When NOT to invoke

- The code has no tests AND you're working alone on a throwaway prototype — you'll move faster without ceremony.
- The change is one-line and obvious. Just make it.

## The five mechanics

### 1. Tests first, green first
Before any refactor, the tests covering the code MUST pass. If coverage is missing, write characterization tests that lock in the *current* behavior — even the bugs. The point is to detect when your refactor changes behavior, not to fix bugs.

If tests are red, stop. Fix or accept the redness explicitly before refactoring.

### 2. One transformation per commit
Each commit answers ONE question: "extract this method", "rename this type", "invert this dependency". Multi-purpose commits hide bugs. They also make `git bisect` useless and review impossible.

Naming convention for commits: `refactor(scope): <verb> <noun>` — `refactor(auth): extract token-validator from AuthService`.

### 3. Reference-completeness sweep
Before changing a public signature:
1. Grep for ALL callers and references.
2. Update every one in the same commit.
3. Re-run typecheck. If ANY consumer breaks, you missed a reference.

This is not optional. A "mostly updated" rename is worse than no rename.

### 4. Verification chain after each step
After each commit, run:
- `typecheck` — did the change break the type graph?
- `test` — does the suite still pass?
- `lint` — is the formatting clean?

If any step fails, fix it before moving on. Do not pile up failures across commits.

### 5. Reversibility
At every checkpoint, you should be one `git revert` away from the previous green state. If a refactor reaches a point where reverting is too painful, you went too far in one step. Split it.

## Common refactor recipes

- **Extract method**: identify a chunk that has a single purpose, give it a name, move it. Tests still pass.
- **Rename type**: change definition, run typecheck, update every error site, run typecheck again.
- **Invert dependency**: change a concrete dependency to an interface, update the consumer, then update the producer to satisfy it.
- **Split file**: identify a cohesive subset, move it to a new file, update imports, run typecheck.

## Anti-patterns

- **Refactoring without tests** — you cannot tell if you broke anything.
- **Combining refactor with feature work** — review and bisect become impossible.
- **Editing as you go** — "while I'm here, let me fix this other thing". No. Separate PR.
- **Skipping the typecheck step** — "the tests passed locally" is not enough on a strict-mode project.

## Related

- `code-simplifier` — when the goal is reducing complexity, not restructuring
- `ai-slop-cleaner` — for cleaning AI-generated code, with a deletion-first bias
- `superpowers:test-driven-development` — for the tests-first mindset
