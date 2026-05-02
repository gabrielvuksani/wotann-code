import { describe, it, expect } from "vitest";
import {
  buildRepoGraph,
  topologicalOrder,
  depsOf,
  reverseDepsOf,
  type PackageManifest,
} from "../../../src/intelligence/repo-knowledge/graph.js";

const NOW = "2026-04-30T12:00:00.000Z";

const manifests: readonly PackageManifest[] = [
  {
    name: "core",
    version: "1.0.0",
    ecosystem: "npm",
    path: "packages/core",
    deps: {},
  },
  {
    name: "ui",
    version: "0.1.0",
    ecosystem: "npm",
    path: "packages/ui",
    deps: { core: "^1.0.0" },
  },
  {
    name: "app",
    version: "0.0.1",
    ecosystem: "npm",
    path: "packages/app",
    deps: { ui: "^0.1.0", core: "^1.0.0", lodash: "^4.0.0" },
    buildBefore: ["ui"],
  },
];

describe("repo-knowledge/graph", () => {
  it("builds nodes for every manifest", () => {
    const g = buildRepoGraph(manifests, NOW);
    expect(g.nodes).toHaveLength(3);
    expect(g.stats.packages).toBe(3);
    expect(g.stats.builtAt).toBe(NOW);
  });

  it("only emits depends-on edges for known packages (skips lodash)", () => {
    const g = buildRepoGraph(manifests, NOW);
    const deps = g.edges.filter((e) => e.kind === "depends-on");
    expect(deps).toHaveLength(3); // ui->core, app->ui, app->core
    expect(deps.find((e) => e.to === "lodash")).toBeUndefined();
  });

  it("emits builds-before edges from manifest hints", () => {
    const g = buildRepoGraph(manifests, NOW);
    const builds = g.edges.filter((e) => e.kind === "builds-before");
    expect(builds).toHaveLength(1);
    expect(builds[0]?.from).toBe("app");
    expect(builds[0]?.to).toBe("ui");
  });

  it("topologicalOrder respects depends-on edges", () => {
    const g = buildRepoGraph(manifests, NOW);
    const order = topologicalOrder(g);
    expect(order).not.toBeNull();
    if (order) {
      // core must come before ui; ui before app
      expect(order.indexOf("core")).toBeLessThan(order.indexOf("ui"));
      expect(order.indexOf("ui")).toBeLessThan(order.indexOf("app"));
    }
  });

  it("topologicalOrder returns null on a cycle", () => {
    const cyclic: readonly PackageManifest[] = [
      { name: "a", version: "1", ecosystem: "npm", path: "a", deps: { b: "*" } },
      { name: "b", version: "1", ecosystem: "npm", path: "b", deps: { a: "*" } },
    ];
    const g = buildRepoGraph(cyclic, NOW);
    expect(topologicalOrder(g)).toBeNull();
  });

  it("depsOf and reverseDepsOf walk the graph", () => {
    const g = buildRepoGraph(manifests, NOW);
    expect(depsOf(g, "app").map((e) => e.to).sort()).toEqual(["core", "ui"]);
    expect(reverseDepsOf(g, "core").map((e) => e.from).sort()).toEqual(["app", "ui"]);
  });
});
