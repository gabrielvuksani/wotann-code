import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    exclude: ["node_modules", "dist"],
    // 20s baseline. Round 63 found that macos-latest CI runs cold-start
    // some integration tests close to 10s; the previous 10s ceiling
    // caused pipeline-flow.test.ts:79 to time out under CI cold caches
    // even though it runs in <1s locally. 20s gives headroom without
    // masking truly hung tests (vitest still prints long-running files).
    testTimeout: 20_000,
    // After exhausting forks (vitest 4 IPC stall in CI), threads
    // (process.chdir/exit incompat), and vmThreads (env pollution
    // from tests that mutate process.env without cleanup): forks
    // remains the only pool that runs all 583 files cleanly LOCALLY.
    // The CI flake on ubuntu-22.04 is mitigated at the WORKFLOW
    // level via matrix-parallel shards in .github/workflows/ci.yml —
    // each shard gets its own runner, capping per-process memory.
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
    // setupFiles run before each test file. The load-tracer is gated
    // by WOTANN_TEST_TRACE_LOAD=1 — when set, each file's setup logs
    // `[wotann-load] <iso-ts> <file>` to stderr so a hung CI run can
    // be diagnosed by reading the LAST line before the cancel marker.
    setupFiles: ["./tests/_helpers/load-tracer.ts"],
    coverage: {
      provider: "v8",
      reportsDirectory: "coverage",
      reporter: ["text", "text-summary", "lcov", "json-summary"],
      include: [
        "src/computer-use/screenshot-redactor.ts",
        "src/security/secret-redactor.ts",
        "src/security/pii-redactor.ts",
        "src/security/redact-overlapping-spans.ts",
        "src/security/secret-scanner.ts",
        "src/middleware/secret-redactor.ts",
        "src/middleware/file-type-gate.ts",
      ],
      thresholds: {
        lines: 70,
        branches: 60,
        functions: 70,
        statements: 70,
      },
    },
  },
});
