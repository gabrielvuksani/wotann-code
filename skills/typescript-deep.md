---
name: typescript-deep
description: Pocock-style deep TypeScript patterns — branded types, discriminated unions, conditional types, template literal types, and exhaustiveness checks. Invoke when designing types for new APIs, modeling domain primitives, or refactoring `any`-laden code into precise types. Pairs with the existing typescript-pro skill.
type: workflow
---

# TypeScript Deep — Type-Level Patterns

The shallow TypeScript answer is "use a type alias". The deep answer is to make invalid states unrepresentable. This skill covers the patterns that turn TypeScript from a linter into a compile-time correctness check.

## When to invoke

- Designing a new public API where misuse should be a compile error, not a runtime bug.
- Modeling domain primitives (UserId, Email, Cents) where mixing them up is a real risk.
- Refactoring code that passes `string` everywhere into something the compiler can verify.
- Writing utility types that future callers will compose with.

## Core patterns

### Branded types
Prevent string-typed primitives from being interchangeable. A `UserId` and a `PostId` are both strings at runtime, but at compile time they should never be assignable to each other.

```pseudo
type Brand<T, B> = T & { readonly __brand: B }
type UserId = Brand<string, "UserId">
type PostId = Brand<string, "PostId">
```

Construct via a single factory function — never cast directly. The brand is the entire point: lose the factory, lose the guarantee.

### Discriminated unions
Model state machines with a `kind` (or `type`, or `_tag`) field. Each member of the union carries a different payload, and `switch (state.kind)` becomes exhaustive.

```pseudo
type Loading = { kind: "loading" }
type Loaded = { kind: "loaded"; data: User }
type Error_ = { kind: "error"; message: string }
type State = Loading | Loaded | Error_
```

Pair with an exhaustiveness check (a `never`-typed default branch) so adding a new state is a compile error everywhere a switch lives.

### Conditional types
`T extends U ? A : B` lets a generic produce different types based on its input. Use sparingly — they are hard to read. Best for: stripping null, extracting return types, mapping over tuple types.

### Template literal types
`` `user-${string}` `` and `` `${Method} /${Path}` `` let you encode string formats at the type level. Useful for: route IDs, event names, format strings.

### Mapped types
`{ [K in keyof T]: ... }` rewrites every key of a type. Combine with `as` clauses for key remapping (`as `prefix-${K}``).

## Anti-patterns

- **`any` as escape hatch**: every `any` is a hole in the type system. Use `unknown` and narrow.
- **Type assertions over guards**: `x as Foo` is a lie to the compiler. Write a `isFoo(x): x is Foo` guard instead.
- **Overusing conditional types**: if a type is unreadable, it is a maintenance hazard. Extract a named alias.
- **Optional everywhere**: `field?: T` proliferates `undefined` checks downstream. Make it required and nullable, or split the type.

## Reference completeness

Before changing a public type signature:
1. Search for ALL callers (`grep -r "<TypeName>"`).
2. Update every consumer in the same change.
3. Add a regression test that locks in the new shape.

## Related

- `typescript-pro` — broader TS coverage, less type-theory-heavy
- `api-patterns` — when the type design is for an API contract
- `mattpocock/skills` — deeper pattern catalog (in awesome-imports)
