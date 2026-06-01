import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface HandlerBlock {
  readonly method: string;
  readonly args: string;
  readonly body: string;
}

const COMPANION_AUTH_EXEMPT_OBJECT_METHODS = new Set(["security.keyExchange"]);

const OWNER_BOUND_PARAM_FIELDS = [
  "sessionId",
  "deviceId",
  "creatorDeviceId",
  "claimedByDeviceId",
  "fromDeviceId",
  "toDeviceId",
  "subscriptionId",
  "handoffId",
  "approvalId",
  "deliveryId",
  "streamId",
] as const;

function extractQuotedStrings(source: string): readonly string[] {
  return [...source.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
}

function extractCompanionLocalOnlyPolicy(source: string): {
  readonly methods: ReadonlySet<string>;
  readonly prefixes: readonly string[];
} {
  const methodsBlock =
    /const COMPANION_LOCAL_ONLY_METHODS:[\s\S]*?new Set\(\[([\s\S]*?)\]\);/.exec(source)?.[1] ??
    "";
  const prefixesBlock =
    /const COMPANION_LOCAL_ONLY_PREFIXES:[\s\S]*?\[([\s\S]*?)\];/.exec(source)?.[1] ?? "";
  return {
    methods: new Set(extractQuotedStrings(methodsBlock)),
    prefixes: extractQuotedStrings(prefixesBlock),
  };
}

function isCompanionLocalOnly(
  method: string,
  policy: ReturnType<typeof extractCompanionLocalOnlyPolicy>,
): boolean {
  return policy.methods.has(method) || policy.prefixes.some((prefix) => method.startsWith(prefix));
}

function findBlockEnd(source: string, start: number): number {
  let depth = 1;
  for (let index = start; index < source.length; index++) {
    const char = source[index];
    if (char === "{") depth++;
    if (char === "}") {
      depth--;
      if (depth === 0) return index;
    }
  }
  throw new Error("unterminated handler block");
}

function extractHandlerBlocks(source: string): readonly HandlerBlock[] {
  const starts = source.matchAll(/this\.handlers\.set\("([^"]+)",\s*async\s*\(([^)]*)\)\s*=>\s*\{/g);
  return [...starts].map((match) => {
    const method = match[1] ?? "";
    const args = match[2] ?? "";
    const bodyStart = (match.index ?? 0) + match[0].length;
    const bodyEnd = findBlockEnd(source, bodyStart);
    return {
      method,
      args,
      body: source.slice(bodyStart, bodyEnd),
    };
  });
}

function extractCompanionHandlerBlocks(source: string): readonly HandlerBlock[] {
  const starts = source.matchAll(
    /this\.rpcHandler\.register\("([^"]+)",\s*async\s*\(([^)]*)\)\s*=>\s*\{/g,
  );
  return [...starts].map((match) => {
    const method = match[1] ?? "";
    const args = match[2] ?? "";
    const bodyStart = (match.index ?? 0) + match[0].length;
    const bodyEnd = findBlockEnd(source, bodyStart);
    return {
      method,
      args,
      body: source.slice(bodyStart, bodyEnd),
    };
  });
}

function readsOwnerBoundParam(block: HandlerBlock): boolean {
  return OWNER_BOUND_PARAM_FIELDS.some(
    (field) => block.body.includes(`params["${field}"]`) || block.body.includes(`params['${field}']`),
  );
}

function hasCompanionOwnershipCheck(block: HandlerBlock): boolean {
  if (!/\bcontext\b/.test(block.args)) return false;
  return /assertCompanion|canCompanionAccessApproval|getCompanionDeviceId|context\.companionAuth|SessionUnauthorizedError/.test(
    block.body,
  );
}

function hasCompanionServerDeviceCheck(block: HandlerBlock): boolean {
  if (!/\bcontext\b/.test(block.args)) return false;
  return /assertCompanionRpcDeviceParam|context\?\.authRecord|context\.authRecord/.test(block.body);
}

describe("Kairos RPC BOLA guardrail", () => {
  it("requires companion ownership checks for daemon handlers that accept device/session object ids", () => {
    const source = readFileSync(
      new URL("../../src/daemon/kairos-rpc.ts", import.meta.url),
      "utf-8",
    );
    const policy = extractCompanionLocalOnlyPolicy(source);
    const unguarded = extractHandlerBlocks(source)
      .filter(readsOwnerBoundParam)
      .filter((block) => !isCompanionLocalOnly(block.method, policy))
      .filter((block) => !hasCompanionOwnershipCheck(block))
      .map((block) => block.method);

    expect(unguarded).toEqual([]);
  });

  it("requires companion-server handlers that accept device ids to bind them to auth tokens", () => {
    const source = readFileSync(
      new URL("../../src/desktop/companion-server.ts", import.meta.url),
      "utf-8",
    );
    const unguarded = extractCompanionHandlerBlocks(source)
      .filter((block) => block.body.includes('params["deviceId"]'))
      .filter((block) => !COMPANION_AUTH_EXEMPT_OBJECT_METHODS.has(block.method))
      .filter((block) => !hasCompanionServerDeviceCheck(block))
      .map((block) => block.method);

    expect(unguarded).toEqual([]);
  });

  it("keeps value-carrying clipboard and keyboard fallbacks behind taint authorization", () => {
    const daemonSource = readFileSync(
      new URL("../../src/daemon/kairos-rpc.ts", import.meta.url),
      "utf-8",
    );
    const companionSource = readFileSync(
      new URL("../../src/desktop/companion-server.ts", import.meta.url),
      "utf-8",
    );

    expect(daemonSource).toMatch(
      /this\.handlers\.set\("clipboard\.inject"[\s\S]*?authorizeRpcTaintAction/,
    );
    expect(companionSource).toMatch(
      /this\.rpcHandler\.register\("clipboard\.inject"[\s\S]*?authorizeCompanionTaintAction/,
    );
    expect(companionSource).toMatch(
      /this\.rpcHandler\.register\("screen\.keyboard"[\s\S]*?authorizeCompanionTaintAction/,
    );
  });

  it("keeps raw screen and clipboard exports local-only until relay principals are canonical", () => {
    const source = readFileSync(
      new URL("../../src/daemon/kairos-rpc.ts", import.meta.url),
      "utf-8",
    );
    const policy = extractCompanionLocalOnlyPolicy(source);

    expect(isCompanionLocalOnly("screen.capture", policy)).toBe(true);
    expect(isCompanionLocalOnly("screen.stream", policy)).toBe(true);
    expect(isCompanionLocalOnly("clipboard.read", policy)).toBe(true);
  });
});
