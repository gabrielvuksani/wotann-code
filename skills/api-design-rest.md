---
name: api-design-rest
description: Design REST APIs that survive contact with real clients. Covers resource modeling, status codes, pagination, versioning, error envelopes, idempotency, and rate limiting — with concrete decision frameworks for each. Use when designing a new public API surface, replacing an RPC API with REST, or auditing an existing API for inconsistencies.
type: workflow
---

# API Design — REST

REST is easy to start and hard to get right. The default examples lead to APIs that work for the demo and break on the third client. This skill is the checklist that distinguishes "REST-ish" from "production REST".

## When to invoke

- Designing a new public API surface.
- Migrating from an RPC or GraphQL API to REST.
- Auditing an existing REST API for inconsistencies.
- Adding a new endpoint that doesn't fit cleanly into the existing scheme.

## When NOT to invoke

- Internal microservice-to-microservice calls — gRPC or tRPC may be a better fit.
- Real-time bidirectional flows — use WebSocket or SSE.

## Decision framework

### 1. Resources first, verbs never
URLs name *things*, methods name *actions*. `/users/123/posts` is correct; `/getUserPosts?id=123` is RPC-shaped.

When you reach for a verb in the URL, you usually need either:
- A new resource (`POST /password-resets` instead of `POST /users/123/reset-password`).
- A method change (`PATCH /users/123` to update, not `POST /updateUser`).

### 2. Pluralize collections
`/users` is the collection. `/users/123` is the item. Never mix. `/user/123` is a smell.

### 3. Status codes mean what they say
- `200` — success with body.
- `201` — created; include `Location` header.
- `204` — success, no body.
- `400` — client sent invalid input.
- `401` — not authenticated.
- `403` — authenticated but not authorized.
- `404` — resource doesn't exist.
- `409` — conflict (duplicate, version mismatch).
- `422` — well-formed but semantically invalid.
- `429` — rate limited.
- `500` — server bug; client cannot fix.
- `503` — server overloaded; retry advised.

Returning `200` for errors is a frequent self-inflicted wound. Don't.

### 4. Error envelope
Consistent shape on every error response:
```pseudo
{
  error: {
    code: "user_not_found",       // stable machine string
    message: "User does not exist", // human-readable
    details: [ ... ],              // field-specific issues, optional
    requestId: "abc123"            // for support correlation
  }
}
```

`code` is stable across versions. `message` may change. Clients branch on `code`.

### 5. Pagination
Default to cursor-based pagination for collections that grow without bound:
```pseudo
GET /posts?cursor=xyz&limit=50
-> { data: [...], nextCursor: "abc" | null }
```

Offset-based (`?page=N`) is fine for small bounded lists but breaks under inserts/deletes during paging. Choose deliberately.

### 6. Versioning
Public APIs: version in the URL path (`/v1/users`). Easy to route, easy to reason about, easy to deprecate.

Internal APIs: header versioning is fine. Don't mix the two on one host.

Never break v1. When you need a breaking change, ship v2 in parallel and announce a deprecation timeline.

### 7. Idempotency
Every state-changing endpoint accepts an `Idempotency-Key` header. The server stores the key + first-response for a window (24-48 hours) and returns the stored response on retry. This is non-negotiable for payments, outbound emails, and any irreversible action.

### 8. Rate limiting
- Apply at the authenticated identity, not the IP, when possible.
- Return `429` with a `Retry-After` header.
- Document limits in the response (`X-RateLimit-Remaining`, `X-RateLimit-Reset`).

### 9. Filtering, sorting, sparse fields
- Filter: `?status=active&role=admin`
- Sort: `?sort=-created_at,name` (RFC-style with `-` for descending)
- Sparse fields: `?fields=id,name,email`

Every collection endpoint should support all three. Pick one syntax and stick to it.

### 10. Documentation as a deliverable
OpenAPI 3.x is the format. Every endpoint, every status code, every header. Without it, "the API is whatever the implementation does", which is a maintenance trap.

## Anti-patterns

- **GET with side effects** — breaks caching, breaks retries, breaks every reasonable client.
- **Returning HTTP 200 with `{ error: ... }`** — clients never check the body for errors.
- **Inconsistent shapes across endpoints** — one returns `{data}`, another returns the array directly.
- **Versioning by accident** — adding fields silently is fine; removing or repurposing fields is breaking.
- **No rate limit until production catches fire** — design for it from day one.

## Related

- `api-design` — broader (covers REST + GraphQL + tRPC)
- `api-patterns` — decision framework across paradigms
- `fullstack-dev-skills:api-designer` — broader API design tooling
