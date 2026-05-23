/**
 * Framework-aware route extraction for common web stacks.
 */

export type SupportedRouteFramework =
  | "django"
  | "flask"
  | "fastapi"
  | "express"
  | "laravel"
  | "rails"
  | "spring"
  | "gin"
  | "axum"
  | "aspnet"
  | "vapor"
  | "react-router"
  | "sveltekit";

export interface ExtractedRoute {
  readonly framework: SupportedRouteFramework;
  readonly method: string;
  readonly path: string;
  readonly handler?: string;
  readonly line: number;
}

interface RouteRule {
  readonly framework: SupportedRouteFramework;
  readonly pattern: RegExp;
  readonly method: (match: RegExpMatchArray) => string;
  readonly path: (match: RegExpMatchArray) => string;
  readonly handler?: (match: RegExpMatchArray) => string | undefined;
}

const RULES: readonly RouteRule[] = [
  rule("django", /path\(\s*["']([^"']*)["']\s*,\s*([A-Za-z_][\w.]*)/g, () => "ANY", 1, 2),
  rule("flask", /@app\.route\(\s*["']([^"']+)["'](?:,\s*methods=\[([^\]]+)\])?/g, (m) => methods(m[2] ?? "GET"), 1),
  rule("fastapi", /@app\.(get|post|put|patch|delete)\(\s*["']([^"']+)["']/g, (m) => m[1]!.toUpperCase(), 2),
  rule("express", /\b(?:app|router)\.(get|post|put|patch|delete|use)\(\s*["']([^"']+)["']\s*,\s*([A-Za-z_$][\w$]*)?/g, (m) => m[1]!.toUpperCase(), 2, 3),
  rule("laravel", /Route::(get|post|put|patch|delete|any)\(\s*["']([^"']+)["']\s*,\s*([^)]+)\)/g, (m) => m[1]!.toUpperCase(), 2, 3),
  rule("rails", /\b(get|post|put|patch|delete)\s+["']([^"']+)["'](?:\s+to:\s*["']([^"']+)["'])?/g, (m) => m[1]!.toUpperCase(), 2, 3),
  rule("spring", /@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*)?["']([^"']+)["']/g, (m) => m[1]!.replace("Request", "ANY").replace("Get", "GET").replace("Post", "POST").replace("Put", "PUT").replace("Patch", "PATCH").replace("Delete", "DELETE"), 2),
  rule("gin", /\brouter\.(GET|POST|PUT|PATCH|DELETE|Any)\(\s*["']([^"']+)["']\s*,\s*([A-Za-z_][\w.]*)/g, (m) => m[1]!.toUpperCase(), 2, 3),
  rule("axum", /\.route\(\s*["']([^"']+)["']\s*,\s*(get|post|put|patch|delete)\(([A-Za-z_][\w:]*)\)/g, (m) => m[2]!.toUpperCase(), 1, 3),
  rule("aspnet", /\[Http(Get|Post|Put|Patch|Delete)(?:\("([^"]+)"\))?\]/g, (m) => m[1]!.toUpperCase(), 2),
  rule("vapor", /\bapp\.(get|post|put|patch|delete)\(\s*["']([^"']+)["'](?:,\s*["']([^"']+)["'])?/g, (m) => m[1]!.toUpperCase(), (m) => [m[2], m[3]].filter(Boolean).join("/")),
  rule("react-router", /<Route\s+path=["']([^"']+)["'](?:\s+element=\{?<([A-Za-z_$][\w$]*)\b)?/g, () => "GET", 1, 2),
  rule("sveltekit", /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\s*\(/g, (m) => m[1]!, () => "(file-route)"),
];

export function extractRoutes(source: string): readonly ExtractedRoute[] {
  const routes: ExtractedRoute[] = [];
  for (const rule_ of RULES) {
    for (const match of source.matchAll(rule_.pattern)) {
      const path = rule_.path(match).trim();
      if (!path) continue;
      routes.push({
        framework: rule_.framework,
        method: rule_.method(match),
        path,
        handler: rule_.handler?.(match),
        line: lineOf(source, match.index ?? 0),
      });
    }
  }
  return routes;
}

function rule(
  framework: SupportedRouteFramework,
  pattern: RegExp,
  method: ((match: RegExpMatchArray) => string) | string,
  pathGroup: number | ((match: RegExpMatchArray) => string),
  handlerGroup?: number,
): RouteRule {
  return {
    framework,
    pattern,
    method: typeof method === "string" ? () => method : method,
    path: typeof pathGroup === "number" ? (m) => m[pathGroup] ?? "" : pathGroup,
    handler: handlerGroup === undefined ? undefined : (m) => m[handlerGroup],
  };
}

function methods(raw: string): string {
  return raw
    .split(",")
    .map((part) => part.replace(/["'\s]/g, "").toUpperCase())
    .filter(Boolean)
    .join("|");
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split(/\r?\n/).length;
}
