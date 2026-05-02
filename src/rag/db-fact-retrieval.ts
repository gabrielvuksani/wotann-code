/**
 * db-fact-retrieval — port of mindsdb's NL-to-SQL fact pipeline.
 *
 * mindsdb's headline trick is "ask your database in English" — translate a
 * natural-language query into SQL using an LLM, run it, return rows. The
 * runtime here is provider-agnostic:
 *
 *   - `DbBackend.runSql(sql)` — caller plugs in their DB driver.
 *   - `NlToSqlFn(query, schema)` — caller plugs in their LLM.
 *
 * If either is missing we return an honest stub envelope: `ok: false` with
 * `stage: "no-llm"` or `stage: "no-backend"`. No silent empty success.
 *
 * The translator output is sanity-checked against `schema.tables` — we
 * refuse to run a query that references tables outside the declared schema.
 *
 * Quality bars: TS strict, immutable inputs, no external deps, <=300 LOC.
 */

// ── Schema types ──────────────────────────────────────────────

export interface ColumnSchema {
  readonly name: string;
  readonly type: string;
}

export interface TableSchema {
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
}

export interface DbSchema {
  readonly tables: readonly TableSchema[];
  /** Optional dialect hint (e.g. "sqlite", "postgres"). */
  readonly dialect?: string;
}

export interface DbRow {
  readonly [key: string]: unknown;
}

// ── Backends ──────────────────────────────────────────────────

export interface DbBackend {
  /** Runs a read-only SQL query. Caller is responsible for parameterization. */
  readonly runSql: (sql: string) => Promise<readonly DbRow[]>;
}

/**
 * NL-to-SQL translator. Returns an `ok` envelope so callers can surface
 * model failures without throwing.
 */
export type NlToSqlFn = (
  naturalQuery: string,
  schema: DbSchema,
) => Promise<
  { readonly ok: true; readonly sql: string } | { readonly ok: false; readonly error: string }
>;

// ── Result envelope ────────────────────────────────────────────

export interface DbFactsOk {
  readonly ok: true;
  readonly query: string;
  readonly sql: string;
  readonly rows: readonly DbRow[];
  readonly stage: "executed";
}

export interface DbFactsErr {
  readonly ok: false;
  readonly stage: "validation" | "no-llm" | "no-backend" | "translate" | "schema-check" | "execute";
  readonly error: string;
  readonly sql?: string;
  readonly hint?: string;
}

export type DbFactsResult = DbFactsOk | DbFactsErr;

// ── Options ────────────────────────────────────────────────────

export interface QueryDbFactsOptions {
  readonly backend: DbBackend | undefined;
  readonly nlToSql: NlToSqlFn | undefined;
  /** When true, refuse to run statements that mention non-DECLARED tables. Default true. */
  readonly enforceSchema?: boolean;
  /** Maximum rows to return. Default 1000. */
  readonly maxRows?: number;
}

// ── Helpers ────────────────────────────────────────────────────

const FORBIDDEN_KEYWORDS: readonly { re: RegExp; label: string }[] = [
  { re: /\bDROP\s+TABLE\b/i, label: "DROP TABLE" },
  { re: /\bDROP\s+DATABASE\b/i, label: "DROP DATABASE" },
  { re: /\bTRUNCATE\b/i, label: "TRUNCATE" },
  { re: /\bDELETE\s+FROM\b/i, label: "DELETE FROM" },
  { re: /\bINSERT\s+INTO\b/i, label: "INSERT INTO" },
  { re: /\bUPDATE\s+/i, label: "UPDATE" },
  { re: /\bALTER\s+TABLE\b/i, label: "ALTER TABLE" },
];

function containsWriteKeyword(sql: string): string {
  for (const { re, label } of FORBIDDEN_KEYWORDS) {
    if (re.test(sql)) return label;
  }
  return "";
}

function lowercaseTableSet(schema: DbSchema): Set<string> {
  const s = new Set<string>();
  for (const t of schema.tables) s.add(t.name.toLowerCase());
  return s;
}

/** Heuristic: extracts table names that follow `FROM` / `JOIN` / `UPDATE` / `INTO`. */
function referencedTables(sql: string): readonly string[] {
  const matches = sql.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([A-Za-z_][A-Za-z0-9_."]*)/gi);
  const out: string[] = [];
  for (const m of matches) {
    const raw = (m[1] ?? "").replace(/"/g, "");
    const name = raw.includes(".") ? (raw.split(".").pop() ?? raw) : raw;
    if (name.length > 0) out.push(name);
  }
  return out;
}

// ── Public API ─────────────────────────────────────────────────

export async function queryDbFacts(
  naturalQuery: string,
  schema: DbSchema,
  opts: QueryDbFactsOptions,
): Promise<DbFactsResult> {
  if (typeof naturalQuery !== "string" || naturalQuery.trim().length === 0) {
    return {
      ok: false,
      stage: "validation",
      error: "naturalQuery must be a non-empty string",
    };
  }
  if (!schema || !Array.isArray(schema.tables) || schema.tables.length === 0) {
    return {
      ok: false,
      stage: "validation",
      error: "schema.tables must be a non-empty list",
      hint: "describe the tables (and columns) the LLM may reference",
    };
  }
  if (!opts.nlToSql) {
    return {
      ok: false,
      stage: "no-llm",
      error: "no nlToSql translator provided",
      hint: "wire an LLM-backed translator before calling queryDbFacts",
    };
  }
  if (!opts.backend) {
    return {
      ok: false,
      stage: "no-backend",
      error: "no DbBackend provided",
      hint: "wire a DbBackend (e.g. better-sqlite3 wrapper) before calling queryDbFacts",
    };
  }

  // 1. Translate NL -> SQL.
  let translated: { ok: true; sql: string } | { ok: false; error: string };
  try {
    translated = await opts.nlToSql(naturalQuery, schema);
  } catch (err) {
    return {
      ok: false,
      stage: "translate",
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (!translated.ok) {
    return { ok: false, stage: "translate", error: translated.error };
  }
  const sql = translated.sql;

  // 2. Schema + write-keyword guard.
  const write = containsWriteKeyword(sql);
  if (write.length > 0) {
    return {
      ok: false,
      stage: "schema-check",
      error: `refusing to run statement containing write keyword: ${write}`,
      sql,
      hint: "queryDbFacts only runs read-only queries",
    };
  }
  const enforceSchema = opts.enforceSchema !== false;
  if (enforceSchema) {
    const allowed = lowercaseTableSet(schema);
    const refs = referencedTables(sql);
    for (const r of refs) {
      if (!allowed.has(r.toLowerCase())) {
        return {
          ok: false,
          stage: "schema-check",
          error: `query references table not in schema: ${r}`,
          sql,
          hint: "extend DbSchema.tables or fix the translator prompt",
        };
      }
    }
  }

  // 3. Run.
  let rows: readonly DbRow[];
  try {
    rows = await opts.backend.runSql(sql);
  } catch (err) {
    return {
      ok: false,
      stage: "execute",
      error: err instanceof Error ? err.message : String(err),
      sql,
    };
  }
  const maxRows = Math.max(0, opts.maxRows ?? 1000);
  const trimmed = rows.length > maxRows ? rows.slice(0, maxRows) : rows;
  return { ok: true, query: naturalQuery, sql, rows: trimmed, stage: "executed" };
}
