import { createHash } from "node:crypto";
import type { ExecutionResult, SandboxConfig, SandboxProvider } from "./docker-backend.js";

export interface SandboxSessionRecord {
  readonly sessionId: string;
  readonly containerId: string;
  readonly configHash: string;
  readonly createdAt: number;
  readonly lastUsedAt: number;
}

export interface SandboxSessionLifecycleOptions {
  readonly provider: SandboxProvider;
  readonly now?: () => number;
}

export interface SandboxSessionExecResult {
  readonly session: SandboxSessionRecord;
  readonly result: ExecutionResult;
  readonly recreated: boolean;
}

/**
 * Per-session Docker sandbox lifecycle manager.
 *
 * One WOTANN session maps to one long-lived container while the sandbox config
 * hash stays stable. If the caller changes image, volumes, network policy, CPU,
 * memory, or timeout, the old container is destroyed before a replacement is
 * created. This prevents privilege/config drift and avoids zombie containers.
 */
export class SandboxSessionLifecycle {
  private readonly provider: SandboxProvider;
  private readonly now: () => number;
  private readonly sessions = new Map<string, SandboxSessionRecord>();

  constructor(options: SandboxSessionLifecycleOptions) {
    this.provider = options.provider;
    this.now = options.now ?? Date.now;
  }

  list(): readonly SandboxSessionRecord[] {
    return [...this.sessions.values()];
  }

  get(sessionId: string): SandboxSessionRecord | undefined {
    return this.sessions.get(sessionId);
  }

  async getOrCreate(
    sessionId: string,
    config: SandboxConfig,
  ): Promise<{ readonly session: SandboxSessionRecord; readonly recreated: boolean }> {
    const configHash = hashSandboxConfig(config);
    const existing = this.sessions.get(sessionId);
    if (existing && existing.configHash === configHash) {
      const touched = { ...existing, lastUsedAt: this.now() };
      this.sessions.set(sessionId, touched);
      return { session: touched, recreated: false };
    }

    if (existing) {
      await this.provider.destroyContainer(existing.containerId);
    }

    const containerId = await this.provider.createContainer(config);
    const createdAt = this.now();
    const session: SandboxSessionRecord = {
      sessionId,
      containerId,
      configHash,
      createdAt,
      lastUsedAt: createdAt,
    };
    this.sessions.set(sessionId, session);
    return { session, recreated: existing !== undefined };
  }

  async execute(
    sessionId: string,
    config: SandboxConfig,
    command: string,
    workdir?: string,
  ): Promise<SandboxSessionExecResult> {
    const { session, recreated } = await this.getOrCreate(sessionId, config);
    const result = await this.provider.executeInContainer(session.containerId, command, workdir);
    const touched = { ...session, lastUsedAt: this.now() };
    this.sessions.set(sessionId, touched);
    return { session: touched, result, recreated };
  }

  async destroy(sessionId: string): Promise<boolean> {
    const existing = this.sessions.get(sessionId);
    if (!existing) return false;
    await this.provider.destroyContainer(existing.containerId);
    this.sessions.delete(sessionId);
    return true;
  }

  async destroyAll(): Promise<number> {
    const records = [...this.sessions.values()];
    const results = await Promise.allSettled(
      records.map((record) => this.provider.destroyContainer(record.containerId)),
    );
    this.sessions.clear();
    return results.filter((result) => result.status === "fulfilled").length;
  }
}

export function hashSandboxConfig(config: SandboxConfig): string {
  return createHash("sha256").update(stableStringify(normalizeConfig(config))).digest("hex");
}

function normalizeConfig(config: SandboxConfig): SandboxConfig {
  return {
    ...config,
    volumes: [...config.volumes].sort((a, b) => {
      const left = `${a.hostPath}\0${a.containerPath}\0${a.readOnly ? "1" : "0"}`;
      const right = `${b.hostPath}\0${b.containerPath}\0${b.readOnly ? "1" : "0"}`;
      return left.localeCompare(right);
    }),
  };
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
