---
name: brooks-lint
description: Code review grounded in 8 classic books (Brooks, Hunt/Thomas, Fowler, Beck, Kernighan, Knuth, Parnas, Hickey) — every finding cites a specific principle
context: fork
paths: []
---

# Brooks Lint

A code review that earns its critique. Every finding must cite a specific principle from one of the eight foundational books below. No "this feels off"; no "consider refactoring." If you can't trace it to a principle, you don't have a finding — you have a preference.

## The books

| Source | Author | Year | What it grounds |
|---|---|---|---|
| The Mythical Man-Month | Brooks | 1975 | Schedule realism, conceptual integrity, the surgeon team |
| The Pragmatic Programmer | Hunt & Thomas | 1999 | DRY, orthogonality, broken-windows, tracer bullets |
| Refactoring | Fowler | 1999 | Code smells, mechanical refactorings, equivalent transformations |
| Test-Driven Development | Beck | 2002 | RED-GREEN-REFACTOR, fake-it-till-you-make-it, triangulation |
| The Elements of Programming Style | Kernighan & Plauger | 1978 | Format clarity, simplicity over cleverness, comments-as-prose |
| The Art of Computer Programming | Knuth | 1968+ | Algorithmic correctness, complexity bounds, premature optimization |
| Software Fundamentals | Parnas | 2001 | Information hiding, module decomposition, parnas-style specs |
| Simple Made Easy | Hickey | 2011 | Complecting vs. composition, complexity vs. familiarity |

## Workflow

For each diff hunk:

1. Read it twice — once for what changed, once for what's around it.
2. Identify ALL findings (severity 1-4: CRITICAL, HIGH, MEDIUM, LOW).
3. For each finding, name the book + principle. If you can't, drop the finding.
4. Phrase the finding as: `[BOOK §PRINCIPLE] <one-sentence problem statement> → <one-sentence concrete fix>`

## Heuristics by book

### Brooks (Mythical Man-Month)

- **Conceptual integrity**: Does this code share the same mental model as its neighbors? If `OrderService` uses callbacks but `PaymentService` uses promises, that's a Brooks violation.
- **Plan to throw one away**: First-implementation code that's now load-bearing is a Brooks finding. "This was a prototype" is not a defense.
- **No silver bullet**: A new framework/library introduced "to solve everything" should be challenged. Trace the actual saved LOC.

### Hunt & Thomas (Pragmatic Programmer)

- **DRY (Don't Repeat Yourself)**: Three or more copies of the same conceptual logic. Not just textual duplication — duplicated *intent*.
- **Orthogonality**: Changes in module A should not require changes in module B unless a documented contract changes. If editing X breaks Y for unclear reasons, orthogonality is broken.
- **Tracer bullets**: For new features, did the developer build an end-to-end thin slice first, or build the foundation first? Foundation-first is the trap.

### Fowler (Refactoring)

- **Code smells** (the canonical 22): Long Method, Large Class, Long Parameter List, Divergent Change, Shotgun Surgery, Feature Envy, Data Clumps, Primitive Obsession, Switch Statements, Parallel Inheritance, Lazy Class, Speculative Generality, Temporary Field, Message Chains, Middle Man, Inappropriate Intimacy, Alternative Classes with Different Interfaces, Incomplete Library Class, Data Class, Refused Bequest, Comments (when masking unclear code).
- Cite the smell + the suggested mechanical refactor.

### Beck (TDD)

- **Fake it till you make it**: A new function that goes straight to "real" implementation skipped the fake-step that would've forced clarity. Less critical for trivial code; HIGH for non-trivial.
- **Triangulation**: A test that covers only the happy path. Add a second test that exercises the boundary; if it forces a different code path, the original code wasn't general.
- **Test isolation**: A test that depends on global state (env, DB, time) without explicit fixture. Cite as "Test isolation §3."

### Kernighan & Plauger (Elements of Programming Style)

- **Say what you mean, simply and directly**: A line of code where the next reader will pause for >5 seconds is a candidate. Examples: deeply-nested ternaries, magic numbers, inverted boolean conditions.
- **Don't sacrifice clarity for small gains in efficiency**: Pre-mature optimization (cf. Knuth).
- **Format a program to help the reader understand it**: Wrong indentation/spacing/naming is a real finding, not a nit.

### Knuth (TAOCP)

- **Premature optimization is the root of all evil**: Optimization without measurement is a Knuth finding. Demand a benchmark before any optimization is merged.
- **Big-O signal**: If the algorithm is O(n²) over an unbounded input, that's a finding even if N is currently small.
- **Correctness > speed**: A faster wrong answer isn't an improvement.

### Parnas (Software Fundamentals)

- **Information hiding**: A module's public surface should expose intent, not mechanism. If callers depend on the internal representation, that's a Parnas violation.
- **On the criteria to be used in decomposing systems into modules**: Modules should hide design decisions that are likely to change. If module boundaries follow the *flow* of a process rather than the *secrets* it hides, that's wrong.

### Hickey (Simple Made Easy)

- **Complect**: Mixing concerns into a single primitive (e.g., a class that bundles state, IO, and validation). That's Hickey's "complect" — the opposite of compose.
- **Easy ≠ simple**: A library that's easy to use but compiles ten layers of decoration is "easy and complex." Prefer simple-and-not-easy.

## Output format

Group findings by severity. Each finding:

```
### CRITICAL: [BRIEF]
**Cite**: <Book> §<Principle>
**File**: path/to/file.ts:42-58
**Problem**: <one sentence>
**Fix**: <one concrete sentence — name the refactor>
```

End with a one-line verdict: `APPROVE`, `APPROVE-with-fixes`, or `BLOCK`.

## Anti-patterns

- "Stylistic preference" with no cite. Drop it.
- "Could be cleaner." Drop it.
- "I would have written this differently." Drop it.
- Citing more than one book for the same finding. Pick the strongest.
- Finding a violation of a principle the diff *did not introduce*. Out of scope.
