/**
 * node-sqlite3 backend — V9 FT.3.1 Termux-tier fallback.
 *
 * WHAT: A `StorageAdapter` that wraps the `sqlite3` npm package (the
 *   asynchronous, callback-style binding). Used when `better-sqlite3`
 *   fails to load — canonical case: Termux ARM64 where the nodejs-lts
 *   package ships without the gyp toolchain for native compilation.
 *
 * WHY: `sqlite3` ships precompiled binaries for Android ARM64 / ARMv7
 *   / x86_64 under Termux. Performance is lower than better-sqlite3
 *   and the native API is async, but the functional surface keeps
 *   WOTANN's memory store running. Without this fallback, every
 *   Termux user would see the harness crash on first run.
 *
 * WHERE: Selected by `selectStorageAdapter()` in `src/storage/index.ts`
 *   only after `BetterSqliteAdapter.probe()` reports unavailable.
 *   Threaded through the existing memory store unchanged — callers see
 *   the same synchronous `StoragePreparedStatement` interface.
 *
 * HOW: The `sqlite3` driver is callback-async. WOTANN's
 *   `StoragePreparedStatement` contract is synchronous (the OMEGA
 *   layers + FTS5 search code in `src/memory/store.ts` rely on
 *   blocking semantics). Bridging requires deasync.
 *
 *   We use a Node `worker_threads` + `SharedArrayBuffer` + `Atomics.wait`
 *   pattern: the worker owns the actual `sqlite3.Database` and handles
 *   queries asynchronously. The main thread posts a request, then
 *   blocks on `Atomics.wait` until the worker flips the sync flag and
 *   stashes the JSON-serialisable result on its message port. Node
 *   20+ permits `Atomics.wait` on the main thread; engine requirement
 *   is `>=20`.
 *
 *   The worker is shipped as an inline JavaScript blob (no extra file
 *   to deploy). It dynamic-imports `sqlite3` on its own side, so a
 *   missing module still surfaces via the `loadDriver()` probe before
 *   any worker is spawned.
 *
 * Honest stub: if `sqlite3` fails to import, `available` is `false`,
 *   `unavailableReason` includes the import error, and `open()` throws
 *   `StorageNotSupportedError`. Never silently swallows errors —
 *   propagates the worker's error message verbatim into the calling
 *   thread on every `run`/`all`/`get`.
 *
 * Immutability: the adapter exposes no shared mutable state. Each
 *   `open()` creates a fresh worker + handle. Closed handles refuse
 *   further calls rather than mutating the database from a stale
 *   reference.
 */

import { Worker, receiveMessageOnPort } from "node:worker_threads";
import type {
  StorageAdapter,
  StorageHandle,
  StoragePreparedStatement,
  StorageRow,
  StorageRunResult,
} from "./storage-adapter.js";
import { StorageNotSupportedError } from "./storage-adapter.js";

/**
 * Cached driver-availability state. Same three-state pattern as the
 * better-sqlite3 backend: `null` = un-probed, `false` = probe failed,
 * `true` = driver loads.
 *
 * We only need to know whether `sqlite3` can be imported — the actual
 * `Database` constructor lives inside the worker, so the main thread
 * never holds a reference to it.
 */
type DriverState = null | false | true;

let driverCache: DriverState = null;
let driverLoadError = "";

/**
 * Lazy-import the `sqlite3` npm package. We do NOT declare it as a
 * runtime dependency of WOTANN — Termux users install it manually via
 * `npm install -g sqlite3` (the install-termux.sh script handles
 * this). Non-Termux users never load this module.
 *
 * On import failure we cache the error message so `probe()` can
 * surface it to the doctor command and the tier-2 selector.
 */
async function loadDriver(): Promise<DriverState> {
  if (driverCache !== null) {
    return driverCache;
  }
  try {
    // @ts-expect-error sqlite3 is an optional Termux-only dependency
    await import("sqlite3");
    driverCache = true;
    return driverCache;
  } catch (err) {
    driverLoadError =
      err instanceof Error ? err.message : `unknown error loading sqlite3: ${String(err)}`;
    driverCache = false;
    return driverCache;
  }
}

/**
 * Test-only hook to reset the driver-cache. Lets the test suite force
 * a re-probe between assertions without leaking module-global state.
 * Not part of the public surface; flagged with the conventional
 * underscore prefix.
 */
export function _resetDriverCacheForTests(): void {
  driverCache = null;
  driverLoadError = "";
}

/**
 * Expose the probe for the doctor command + tests. Mirrors
 * `isBetterSqliteAvailable()`.
 */
export async function isNodeSqliteAvailable(): Promise<boolean> {
  const state = await loadDriver();
  return state === true;
}

/**
 * Worker source. Lives inline so we ship as a single TS file.
 *
 * Protocol (parent -> worker, JSON-serialised over `parentPort`):
 *   { kind: "open",  path: string }
 *   { kind: "schema", sql: string }            // schema-bootstrap, no rows
 *   { kind: "run",   sql: string, params: unknown[] }
 *   { kind: "all",   sql: string, params: unknown[] }
 *   { kind: "get",   sql: string, params: unknown[] }
 *   { kind: "close" }
 *
 * Replies (worker -> parent):
 *   { ok: true,  value: unknown }
 *   { ok: false, error: string }
 *
 * Synchronisation: the parent allocates a `SharedArrayBuffer` whose
 * first Int32 slot is 0 (busy) before each request. The parent calls
 * `Atomics.wait(view, 0, 0)`; the worker writes 1 with `Atomics.store`
 * and `Atomics.notify` once the result is queued on its port. The
 * parent then `receiveMessageOnPort`s the result synchronously.
 */
const WORKER_SOURCE = `
const { parentPort } = require("node:worker_threads");
let sqlite3;
let db;

parentPort.on("message", async (msg) => {
  const { sab, request } = msg;
  const view = new Int32Array(sab);
  let reply;
  try {
    if (request.kind === "open") {
      if (!sqlite3) {
        sqlite3 = require("sqlite3").verbose();
      }
      db = await new Promise((resolve, reject) => {
        const handle = new sqlite3.Database(request.path, (err) => {
          if (err) reject(err);
          else resolve(handle);
        });
      });
      reply = { ok: true, value: null };
    } else if (request.kind === "schema") {
      await new Promise((resolve, reject) => {
        db.exec(request.sql, (err) => {
          if (err) reject(err);
          else resolve(undefined);
        });
      });
      reply = { ok: true, value: null };
    } else if (request.kind === "run") {
      const result = await new Promise((resolve, reject) => {
        db.run(request.sql, request.params, function runCb(err) {
          if (err) reject(err);
          else resolve({ changes: this.changes, lastInsertRowid: this.lastID });
        });
      });
      reply = { ok: true, value: result };
    } else if (request.kind === "all") {
      const rows = await new Promise((resolve, reject) => {
        db.all(request.sql, request.params, (err, rows) => {
          if (err) reject(err);
          else resolve(rows);
        });
      });
      reply = { ok: true, value: rows };
    } else if (request.kind === "get") {
      const row = await new Promise((resolve, reject) => {
        db.get(request.sql, request.params, (err, row) => {
          if (err) reject(err);
          else resolve(row === undefined ? null : row);
        });
      });
      reply = { ok: true, value: row };
    } else if (request.kind === "close") {
      if (db) {
        await new Promise((resolve) => {
          db.close(() => resolve(undefined));
        });
        db = undefined;
      }
      reply = { ok: true, value: null };
    } else {
      reply = { ok: false, error: "unknown request kind: " + String(request.kind) };
    }
  } catch (err) {
    reply = { ok: false, error: err && err.message ? err.message : String(err) };
  }
  parentPort.postMessage(reply);
  Atomics.store(view, 0, 1);
  Atomics.notify(view, 0);
});
`;

/**
 * Reply shape from the worker. Discriminated on `ok`.
 */
type WorkerReply =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

/**
 * Synchronous round-trip to the worker. Sends a request, blocks the
 * thread via `Atomics.wait`, drains the reply queue via
 * `receiveMessageOnPort`. Throws `StorageNotSupportedError` on
 * worker-reported errors.
 *
 * Each call allocates a fresh `SharedArrayBuffer` so prior wait state
 * cannot bleed between requests. The 30-second wait ceiling protects
 * against worker hangs — a query that takes longer than that should
 * never make it through WOTANN's memory store, and surfacing a
 * timeout is preferable to deadlocking the calling thread.
 */
function syncCall(
  worker: Worker,
  request: { readonly kind: string; readonly [k: string]: unknown },
): unknown {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  worker.postMessage({ sab, request });
  const status = Atomics.wait(view, 0, 0, 30_000);
  if (status === "timed-out") {
    throw new StorageNotSupportedError(
      "node-sqlite3",
      `sqlite3 worker timed out after 30s on ${request.kind} request`,
    );
  }
  // Node's runtime accepts a `Worker` here even though the .d.ts
  // declares only `MessagePort`. The runtime is correct (the worker
  // owns its parent-facing port internally) so we cast to satisfy
  // the type-checker without smuggling an unsound `any`.
  const drained = receiveMessageOnPort(
    worker as unknown as Parameters<typeof receiveMessageOnPort>[0],
  ) as { readonly message: WorkerReply } | undefined;
  if (!drained) {
    throw new StorageNotSupportedError(
      "node-sqlite3",
      "sqlite3 worker did not deliver a reply (deasync bug — please report)",
    );
  }
  const reply = drained.message;
  if (!reply.ok) {
    throw new StorageNotSupportedError("node-sqlite3", reply.error);
  }
  return reply.value;
}

/**
 * Build the prepared-statement façade. Each call hits the worker;
 * we do not cache compiled statements on the worker side because the
 * `sqlite3.Database.prepare()` statement lifecycle would need to be
 * tracked across worker messages — a complexity not worth paying for
 * in the Termux fallback path. The parent-side SQL string is the
 * cache key and re-sent on every invocation.
 */
function buildStatement(worker: Worker, sql: string): StoragePreparedStatement {
  return {
    run(...args: readonly unknown[]): StorageRunResult {
      const value = syncCall(worker, {
        kind: "run",
        sql,
        params: args,
      }) as { readonly changes: number; readonly lastInsertRowid: number | bigint };
      return {
        changes: value.changes,
        lastInsertRowid: value.lastInsertRowid,
      };
    },
    all(...args: readonly unknown[]): readonly StorageRow[] {
      const rows = syncCall(worker, {
        kind: "all",
        sql,
        params: args,
      }) as ReadonlyArray<unknown>;
      return rows.map((r) => (r as StorageRow) ?? {});
    },
    get(...args: readonly unknown[]): StorageRow | undefined {
      const row = syncCall(worker, {
        kind: "get",
        sql,
        params: args,
      });
      return row === null || row === undefined ? undefined : (row as StorageRow);
    },
  };
}

/**
 * Wrap the worker-backed sqlite3 database into a `StorageHandle`.
 * Idempotent close. Calls on a closed handle throw rather than
 * silently no-op, so misuse surfaces immediately.
 */
function wrapHandle(worker: Worker): StorageHandle {
  let closed = false;
  return {
    execSql(sql: string): void {
      if (closed) {
        throw new StorageNotSupportedError("node-sqlite3", "execSql called on a closed handle");
      }
      syncCall(worker, { kind: "schema", sql });
    },
    prepare(sql: string): StoragePreparedStatement {
      if (closed) {
        throw new StorageNotSupportedError("node-sqlite3", "prepare called on a closed handle");
      }
      return buildStatement(worker, sql);
    },
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      try {
        syncCall(worker, { kind: "close" });
      } catch {
        // Best-effort: even if the close-message failed, we still
        // want to terminate the worker so the process can exit
        // cleanly. The error is intentionally swallowed here ONLY
        // because we're already on the destruction path; live ops
        // never swallow.
      } finally {
        void worker.terminate();
      }
    },
  };
}

/**
 * Concrete adapter. Probes the driver lazily and, when present,
 * spawns a fresh worker per `open()` to host the async sqlite3
 * database. The synchronous façade hides the async hop from callers
 * via `Atomics.wait` deasync.
 */
export class NodeSqliteAdapter implements StorageAdapter {
  public readonly platform = "node-sqlite3" as const;
  public available = false;
  public unavailableReason = "";

  public async probe(): Promise<void> {
    const state = await loadDriver();
    if (state !== true) {
      this.available = false;
      this.unavailableReason =
        driverLoadError ||
        "sqlite3 npm package not installed (Termux users: `pkg install sqlite && npm install -g sqlite3`)";
      return;
    }
    this.available = true;
    this.unavailableReason = "";
  }

  public async open(path: string): Promise<StorageHandle> {
    const state = await loadDriver();
    if (state !== true) {
      throw new StorageNotSupportedError(
        "node-sqlite3",
        this.unavailableReason || "sqlite3 driver is not available on this platform",
      );
    }
    const worker = new Worker(WORKER_SOURCE, { eval: true });
    try {
      syncCall(worker, { kind: "open", path });
    } catch (err) {
      void worker.terminate();
      throw err;
    }
    return wrapHandle(worker);
  }
}

/**
 * Factory. Probes immediately so the selector can read `.available`
 * without an extra await round-trip.
 */
export async function createNodeSqliteAdapter(): Promise<NodeSqliteAdapter> {
  const adapter = new NodeSqliteAdapter();
  await adapter.probe();
  return adapter;
}
