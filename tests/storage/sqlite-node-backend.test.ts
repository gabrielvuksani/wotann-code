/**
 * Tests for the V9 FT.3.1 Termux-tier sqlite3 backend.
 *
 * IMPORTANT: the `sqlite3` npm package is NOT in WOTANN's package.json
 * (it's a Termux-only optional install — see `install-termux.sh`).
 * If you want the integration tests to run locally, install it once:
 *
 *     npm install --no-save sqlite3
 *
 * Without it, every integration test in this file SKIPS via `it.skipIf`
 * and the suite still reports green so CI on non-Termux runners isn't
 * blocked. The "always-run" suites at the top exercise the
 * not-available code path and the test-only cache reset.
 */

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  NodeSqliteAdapter,
  createNodeSqliteAdapter,
  isNodeSqliteAvailable,
  _resetDriverCacheForTests,
} from "../../src/storage/sqlite-node-backend.js";
import { StorageNotSupportedError } from "../../src/storage/storage-adapter.js";

let sqlite3Installed = false;

beforeAll(async () => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    await import("sqlite3");
    sqlite3Installed = true;
  } catch {
    sqlite3Installed = false;
  }
});

afterEach(() => {
  _resetDriverCacheForTests();
});

// --------------------------------------------------------------------
// Always-run: API surface + not-available path
// --------------------------------------------------------------------

describe("NodeSqliteAdapter — API surface", () => {
  it("constructs with sane defaults", () => {
    const adapter = new NodeSqliteAdapter();
    expect(adapter.platform).toBe("node-sqlite3");
    expect(adapter.available).toBe(false);
    expect(adapter.unavailableReason).toBe("");
  });

  it("createNodeSqliteAdapter probes immediately", async () => {
    const adapter = await createNodeSqliteAdapter();
    expect(adapter.platform).toBe("node-sqlite3");
    // `available` is true on a runner with sqlite3 installed, false
    // otherwise. The test does NOT assert a fixed value because it
    // depends on whether the optional dep is present.
    expect(typeof adapter.available).toBe("boolean");
    if (!adapter.available) {
      expect(adapter.unavailableReason.length).toBeGreaterThan(0);
    } else {
      expect(adapter.unavailableReason).toBe("");
    }
  });

  it("isNodeSqliteAvailable agrees with the adapter probe", async () => {
    const probeMatches = await isNodeSqliteAvailable();
    const adapter = await createNodeSqliteAdapter();
    expect(probeMatches).toBe(adapter.available);
  });
});

// --------------------------------------------------------------------
// Skip-if-not-installed: real sqlite3 integration via :memory:
// --------------------------------------------------------------------

describe("NodeSqliteAdapter — integration (skips without sqlite3)", () => {
  it.skipIf(!sqlite3Installed)("opens an in-memory database", async () => {
    const adapter = await createNodeSqliteAdapter();
    expect(adapter.available).toBe(true);
    const handle = await adapter.open(":memory:");
    handle.close();
  });

  it.skipIf(!sqlite3Installed)("executes schema-bootstrap SQL via execSql", async () => {
    const adapter = await createNodeSqliteAdapter();
    const handle = await adapter.open(":memory:");
    handle.execSql("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
    handle.close();
  });

  it.skipIf(!sqlite3Installed)("run/all/get round-trip via the sync façade", async () => {
    const adapter = await createNodeSqliteAdapter();
    const handle = await adapter.open(":memory:");
    handle.execSql("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");

    const stmt = handle.prepare("INSERT INTO t (name) VALUES (?)");
    const r1 = stmt.run("alice");
    expect(r1.changes).toBe(1);
    expect(Number(r1.lastInsertRowid)).toBe(1);

    const r2 = stmt.run("bob");
    expect(Number(r2.lastInsertRowid)).toBe(2);

    const all = handle.prepare("SELECT id, name FROM t ORDER BY id");
    const rows = all.all();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.name).toBe("alice");
    expect(rows[1]?.name).toBe("bob");

    const one = handle.prepare("SELECT name FROM t WHERE id = ?");
    const got = one.get(2);
    expect(got?.name).toBe("bob");

    handle.close();
  });

  it.skipIf(!sqlite3Installed)(
    "get returns undefined when no row matches",
    async () => {
      const adapter = await createNodeSqliteAdapter();
      const handle = await adapter.open(":memory:");
      handle.execSql("CREATE TABLE t (id INTEGER PRIMARY KEY)");
      const stmt = handle.prepare("SELECT id FROM t WHERE id = ?");
      const got = stmt.get(999);
      expect(got).toBeUndefined();
      handle.close();
    },
  );

  it.skipIf(!sqlite3Installed)("all returns an empty array on no matches", async () => {
    const adapter = await createNodeSqliteAdapter();
    const handle = await adapter.open(":memory:");
    handle.execSql("CREATE TABLE t (id INTEGER PRIMARY KEY)");
    const stmt = handle.prepare("SELECT id FROM t");
    const rows = stmt.all();
    expect(rows).toHaveLength(0);
    handle.close();
  });

  it.skipIf(!sqlite3Installed)(
    "propagates sqlite errors as StorageNotSupportedError on bad SQL",
    async () => {
      const adapter = await createNodeSqliteAdapter();
      const handle = await adapter.open(":memory:");
      // No such table — sqlite3 errors via the callback, the façade
      // surfaces the message verbatim.
      const stmt = handle.prepare("SELECT * FROM does_not_exist");
      expect(() => stmt.all()).toThrow(StorageNotSupportedError);
      handle.close();
    },
  );

  it.skipIf(!sqlite3Installed)("close is idempotent", async () => {
    const adapter = await createNodeSqliteAdapter();
    const handle = await adapter.open(":memory:");
    handle.close();
    // Second close is a no-op, not an error.
    expect(() => handle.close()).not.toThrow();
  });

  it.skipIf(!sqlite3Installed)(
    "operations on a closed handle throw StorageNotSupportedError",
    async () => {
      const adapter = await createNodeSqliteAdapter();
      const handle = await adapter.open(":memory:");
      handle.close();
      expect(() => handle.execSql("CREATE TABLE t (id INTEGER)")).toThrow(
        StorageNotSupportedError,
      );
      expect(() => handle.prepare("SELECT 1")).toThrow(StorageNotSupportedError);
    },
  );

  it.skipIf(!sqlite3Installed)(
    "prepared statement is reusable across multiple binds",
    async () => {
      const adapter = await createNodeSqliteAdapter();
      const handle = await adapter.open(":memory:");
      handle.execSql("CREATE TABLE t (id INTEGER PRIMARY KEY, n INT)");
      const ins = handle.prepare("INSERT INTO t (n) VALUES (?)");
      for (let i = 0; i < 5; i++) {
        ins.run(i * 10);
      }
      const sel = handle.prepare("SELECT COUNT(*) AS c FROM t");
      const row = sel.get();
      expect(Number(row?.c)).toBe(5);
      handle.close();
    },
  );
});

// --------------------------------------------------------------------
// Not-installed path: must surface a clear, doctor-friendly message
// --------------------------------------------------------------------

describe("NodeSqliteAdapter — not-available path", () => {
  it.skipIf(sqlite3Installed)(
    "probe reports a doctor-friendly reason when sqlite3 is missing",
    async () => {
      const adapter = await createNodeSqliteAdapter();
      expect(adapter.available).toBe(false);
      expect(adapter.unavailableReason).toMatch(/sqlite3/);
    },
  );

  it.skipIf(sqlite3Installed)(
    "open throws StorageNotSupportedError when sqlite3 is missing",
    async () => {
      const adapter = await createNodeSqliteAdapter();
      await expect(adapter.open(":memory:")).rejects.toThrow(
        StorageNotSupportedError,
      );
    },
  );
});
