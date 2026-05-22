/**
 * Service manifest v1 for plugin/model-service discovery.
 */

import { z } from "zod";
import type { GpuBackend } from "../providers/hardware-tier.js";

const GPU_BACKENDS = ["apple", "amd", "arc", "intel", "nvidia", "multigpu", "cpu"] as const;

export const ServiceManifestV1Schema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().optional(),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  transport: z.enum(["stdio", "http", "sse"]).default("stdio"),
  capabilities: z.array(z.string().min(1)).default([]),
  compatibility: z
    .object({
      gpuBackends: z.array(z.enum(GPU_BACKENDS)).default(["cpu"]),
      minMemoryGb: z.number().positive().optional(),
      platforms: z.array(z.enum(["darwin", "linux", "win32", "ios", "android"])).default([
        "darwin",
        "linux",
        "win32",
      ]),
    })
    .default({ gpuBackends: ["cpu"], platforms: ["darwin", "linux", "win32"] }),
});

export type ServiceManifestV1 = z.infer<typeof ServiceManifestV1Schema>;

export interface ServiceManifestParseResult {
  readonly ok: boolean;
  readonly manifest?: ServiceManifestV1;
  readonly error?: string;
}

export function parseServiceManifestV1(raw: unknown): ServiceManifestParseResult {
  const parsed = ServiceManifestV1Schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.message };
  }
  return { ok: true, manifest: parsed.data };
}

export function manifestSupportsGpuBackend(
  manifest: ServiceManifestV1,
  backend: GpuBackend,
): boolean {
  return manifest.compatibility.gpuBackends.includes(backend);
}
