/**
 * Tests for db-fact-retrieval (mindsdb port).
 *
 * Coverage:
 *  1. Honest stub when no LLM provided.
 *  2. Honest stub when no backend provided.
 *  3. Honest validation error on empty query / empty schema.
 *  4. Refuses write keywords (DELETE, INSERT, UPDATE, DROP, ALTER, TRUNCATE).
 *  5. Refuses tables not declared in schema.
 *  6. Returns rows from the backend on a clean read.
 *  7. Surfaces translator + executor errors with stage tags.
 *  8. maxRows trims result set.
 */

import { describe, expect, it } from "vitest";

import {
  queryDbFacts,
  type DbBackend,
  type DbSchema,
  type NlToSqlFn,
} from "../../src/rag/db-fact-retrieval.js";

const SCHEMA: DbSchema = {
  tables: [
    { name: "users", columns: [{ name: "id", type: "INTEGER" }] },
    { name: "orders", columns: [{ name: "id", type: "INTEGER" }] },
  ],
};

function llm(sql: string): NlToSqlFn {
  return async () => ({ ok: true, sql });
}
function backend(rows: readonly Record<string, unknown>[]): DbBackend {
  return { runSql: async () => rows };
}

describe("db-fact-retrieval", () => {
  it("returns no-llm stub when nlToSql is missing", async () => {
    const r = await queryDbFacts("show me users", SCHEMA, {
      backend: backend([]),
      nlToSql: undefined,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.stage).toBe("no-llm");
  });

  it("returns no-backend stub when backend is missing", async () => {
    const r = await queryDbFacts("show me users", SCHEMA, {
      backend: undefined,
      nlToSql: llm("SELECT * FROM users"),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.stage).toBe("no-backend");
  });

  it("validates empty query and empty schema", async () => {
    const empty: DbSchema = { tables: [] };
    const r1 = await queryDbFacts("", SCHEMA, {
      backend: backend([]),
      nlToSql: llm("SELECT 1"),
    });
    const r2 = await queryDbFacts("hi", empty, {
      backend: backend([]),
      nlToSql: llm("SELECT 1"),
    });
    expect(r1.ok).toBe(false);
    expect(r2.ok).toBe(false);
    if (r1.ok || r2.ok) return;
    expect(r1.stage).toBe("validation");
    expect(r2.stage).toBe("validation");
  });

  it("refuses write keywords", async () => {
    const cases = [
      "DELETE FROM users WHERE id = 1",
      "INSERT INTO users VALUES (1)",
      "UPDATE users SET x = 2",
      "DROP TABLE users",
      "ALTER TABLE users ADD COLUMN x INTEGER",
      "TRUNCATE TABLE users",
    ];
    for (const sql of cases) {
      const r = await queryDbFacts("q", SCHEMA, {
        backend: backend([]),
        nlToSql: llm(sql),
      });
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.stage).toBe("schema-check");
    }
  });

  it("refuses tables not in schema", async () => {
    const r = await queryDbFacts("q", SCHEMA, {
      backend: backend([]),
      nlToSql: llm("SELECT * FROM secrets"),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.stage).toBe("schema-check");
    expect(r.error).toContain("secrets");
  });

  it("returns rows on a clean read", async () => {
    const r = await queryDbFacts("show me users", SCHEMA, {
      backend: backend([{ id: 1 }, { id: 2 }]),
      nlToSql: llm("SELECT * FROM users"),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.length).toBe(2);
    expect(r.sql).toBe("SELECT * FROM users");
  });

  it("surfaces translator errors with stage=translate", async () => {
    const failing: NlToSqlFn = async () => ({ ok: false, error: "model down" });
    const r = await queryDbFacts("q", SCHEMA, {
      backend: backend([]),
      nlToSql: failing,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.stage).toBe("translate");
  });

  it("surfaces executor errors with stage=execute", async () => {
    const broken: DbBackend = {
      runSql: async () => {
        throw new Error("db boom");
      },
    };
    const r = await queryDbFacts("q", SCHEMA, {
      backend: broken,
      nlToSql: llm("SELECT * FROM users"),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.stage).toBe("execute");
  });

  it("trims rows to maxRows", async () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
    const r = await queryDbFacts("q", SCHEMA, {
      backend: backend(rows),
      nlToSql: llm("SELECT * FROM users"),
      maxRows: 2,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.length).toBe(2);
  });
});
