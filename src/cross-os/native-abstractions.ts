/**
 * Cross-OS native abstractions promoted from the iOS/Android companion apps.
 *
 * The platform-specific implementations still own OS APIs:
 * - iOS: Keychain, BGTaskScheduler, Live Activities, UserDefaults queue.
 * - Android: EncryptedSharedPreferences, WorkManager, notifications, Room queue.
 * - Desktop: keyring/keytar/file secure store, in-process scheduler, SQLite queue.
 *
 * This file is the shared contract plus desktop production adapters so core
 * code can target SecretStore / PeriodicWorkScheduler / EphemeralUpdateManager /
 * OfflineQueue instead of importing one surface's implementation directly.
 */

import { randomUUID } from "node:crypto";
import {
  secureStoreDelete,
  secureStoreGet,
  secureStoreSet,
  type SecureStoreSource,
} from "../auth/secure-store.js";
import {
  LiveActivityManager,
  type ExpandedStep,
  type LiveActivityOptions,
  type StepUpdate,
} from "../session/live-activity.js";
import { createSqliteKvStore, type SQLiteKvStore } from "../utils/sqlite-kv-store.js";

export type NativePlatformId = "ios" | "android" | "desktop" | "macos" | "linux" | "windows";

// ── SecretStore ─────────────────────────────────────────────

export interface SecretStoreKey {
  readonly namespace: string;
  readonly account: string;
}

export interface SecretStoreWriteResult {
  readonly stored: SecureStoreSource;
  readonly account: string;
  readonly error?: string;
}

export interface SecretStoreReadResult {
  readonly value: string | null;
  readonly source: SecureStoreSource;
}

export interface SecretStore {
  set(key: SecretStoreKey, value: string): Promise<SecretStoreWriteResult>;
  get(key: SecretStoreKey): Promise<SecretStoreReadResult>;
  delete(key: SecretStoreKey): Promise<boolean>;
}

export class DesktopSecretStore implements SecretStore {
  async set(key: SecretStoreKey, value: string): Promise<SecretStoreWriteResult> {
    validateSecretKey(key);
    if (typeof value !== "string") throw new Error("SecretStore value must be a string");
    const account = secretAccount(key);
    const result = await secureStoreSet(account, value);
    return { ...result, account };
  }

  async get(key: SecretStoreKey): Promise<SecretStoreReadResult> {
    validateSecretKey(key);
    const result = await secureStoreGet(secretAccount(key));
    return { value: result.password, source: result.source };
  }

  async delete(key: SecretStoreKey): Promise<boolean> {
    validateSecretKey(key);
    return secureStoreDelete(secretAccount(key));
  }
}

function validateSecretKey(key: SecretStoreKey): void {
  if (!key.namespace.trim()) throw new Error("SecretStore namespace must be non-empty");
  if (!key.account.trim()) throw new Error("SecretStore account must be non-empty");
}

function secretAccount(key: SecretStoreKey): string {
  return `${key.namespace}:${key.account}`;
}

// ── PeriodicWorkScheduler ──────────────────────────────────

export interface PeriodicWorkSpec {
  readonly id: string;
  readonly intervalMs: number;
  readonly requiresNetwork?: boolean;
  readonly runImmediately?: boolean;
}

export interface ScheduledWorkRecord extends PeriodicWorkSpec {
  readonly scheduledAt: number;
  readonly lastRunAt: number | null;
  readonly runCount: number;
}

export type PeriodicWorkHandler = (record: ScheduledWorkRecord) => Promise<void> | void;

export interface PeriodicWorkScheduler {
  schedule(spec: PeriodicWorkSpec, handler: PeriodicWorkHandler): ScheduledWorkRecord;
  cancel(id: string): boolean;
  list(): readonly ScheduledWorkRecord[];
  triggerNow(id: string): Promise<ScheduledWorkRecord>;
  stopAll(): void;
}

export class InProcessPeriodicWorkScheduler implements PeriodicWorkScheduler {
  private readonly now: () => number;
  private readonly timers = new Map<
    string,
    {
      readonly handler: PeriodicWorkHandler;
      readonly timer: ReturnType<typeof setInterval>;
      record: ScheduledWorkRecord;
      running: boolean;
    }
  >();

  constructor(options: { readonly now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  schedule(spec: PeriodicWorkSpec, handler: PeriodicWorkHandler): ScheduledWorkRecord {
    validateWorkSpec(spec);
    if (this.timers.has(spec.id)) {
      throw new Error(`Periodic work already scheduled: ${spec.id}`);
    }
    const record: ScheduledWorkRecord = {
      ...spec,
      scheduledAt: this.now(),
      lastRunAt: null,
      runCount: 0,
    };
    const entry = {
      handler,
      timer: setInterval(() => {
        void this.runEntry(spec.id);
      }, spec.intervalMs),
      record,
      running: false,
    };
    this.timers.set(spec.id, entry);
    if (spec.runImmediately === true) {
      void this.runEntry(spec.id);
    }
    return record;
  }

  cancel(id: string): boolean {
    const entry = this.timers.get(id);
    if (!entry) return false;
    clearInterval(entry.timer);
    this.timers.delete(id);
    return true;
  }

  list(): readonly ScheduledWorkRecord[] {
    return [...this.timers.values()].map((entry) => entry.record);
  }

  async triggerNow(id: string): Promise<ScheduledWorkRecord> {
    const entry = this.timers.get(id);
    if (!entry) throw new Error(`Periodic work not scheduled: ${id}`);
    await this.runEntry(id);
    return entry.record;
  }

  stopAll(): void {
    for (const id of [...this.timers.keys()]) {
      this.cancel(id);
    }
  }

  private async runEntry(id: string): Promise<void> {
    const entry = this.timers.get(id);
    if (!entry || entry.running) return;
    entry.running = true;
    try {
      const nextRecord: ScheduledWorkRecord = {
        ...entry.record,
        lastRunAt: this.now(),
        runCount: entry.record.runCount + 1,
      };
      entry.record = nextRecord;
      await entry.handler(nextRecord);
    } finally {
      entry.running = false;
    }
  }
}

function validateWorkSpec(spec: PeriodicWorkSpec): void {
  if (!spec.id.trim()) throw new Error("Periodic work id must be non-empty");
  if (!Number.isFinite(spec.intervalMs) || spec.intervalMs <= 0) {
    throw new Error(`Periodic work intervalMs must be > 0: ${spec.intervalMs}`);
  }
}

// ── EphemeralUpdateManager ─────────────────────────────────

export interface EphemeralUpdate {
  readonly sessionId: string;
  readonly title: string;
  readonly progress: number;
  readonly detail?: string;
  readonly icon?: string;
}

export interface EphemeralUpdateManager {
  update(update: EphemeralUpdate): "emitted" | "coalesced";
  flush(sessionId: string): ExpandedStep | null;
  flushAll(): readonly ExpandedStep[];
  current(sessionId: string): ExpandedStep | null;
  end(sessionId: string): boolean;
}

export class LiveActivityEphemeralUpdateManager implements EphemeralUpdateManager {
  private readonly liveActivity: LiveActivityManager;

  constructor(options: LiveActivityOptions = {}) {
    this.liveActivity = new LiveActivityManager(options);
  }

  update(update: EphemeralUpdate): "emitted" | "coalesced" {
    return this.liveActivity.step(toStepUpdate(update));
  }

  flush(sessionId: string): ExpandedStep | null {
    this.liveActivity.flush(sessionId);
    return this.current(sessionId);
  }

  flushAll(): readonly ExpandedStep[] {
    this.liveActivity.flushAll();
    return this.liveActivity.pendingAll();
  }

  current(sessionId: string): ExpandedStep | null {
    return this.liveActivity.pendingAll().find((step) => step.sessionId === sessionId) ?? null;
  }

  end(sessionId: string): boolean {
    const existed = this.current(sessionId) !== null;
    this.liveActivity.drop(sessionId);
    return existed;
  }
}

function toStepUpdate(update: EphemeralUpdate): StepUpdate {
  return {
    sessionId: update.sessionId,
    title: update.title,
    progress: update.progress,
    icon: update.icon,
    expandedDetail: update.detail,
  };
}

// ── OfflineQueue ───────────────────────────────────────────

export interface OfflineCommand {
  readonly id: string;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
  readonly enqueuedAt: number;
  readonly attempts: number;
}

export interface OfflineQueueDrainResult {
  readonly drained: number;
  readonly remaining: number;
  readonly failedId?: string;
  readonly error?: string;
}

export type OfflineQueueExecutor = (command: OfflineCommand) => Promise<void>;

export interface OfflineQueue {
  enqueue(command: Omit<OfflineCommand, "id" | "enqueuedAt" | "attempts"> & Partial<Pick<OfflineCommand, "id" | "enqueuedAt" | "attempts">>): OfflineCommand;
  list(): readonly OfflineCommand[];
  depth(): number;
  drain(executor: OfflineQueueExecutor): Promise<OfflineQueueDrainResult>;
  purge(): void;
  close(): void;
}

export class SqliteOfflineQueue implements OfflineQueue {
  private readonly store: SQLiteKvStore;

  constructor(dbPath: string, tableName: string = "offline_queue") {
    if (!dbPath.trim()) throw new Error("SqliteOfflineQueue dbPath must be non-empty");
    this.store = createSqliteKvStore(dbPath, tableName);
  }

  enqueue(input: Parameters<OfflineQueue["enqueue"]>[0]): OfflineCommand {
    validateOfflineCommandInput(input);
    const command: OfflineCommand = {
      id: input.id ?? randomUUID(),
      kind: input.kind,
      payload: input.payload,
      enqueuedAt: input.enqueuedAt ?? Date.now(),
      attempts: input.attempts ?? 0,
    };
    this.store.put(command.id, command);
    return command;
  }

  list(): readonly OfflineCommand[] {
    return this.store
      .loadAll<OfflineCommand>()
      .map((entry) => entry.value)
      .filter(isOfflineCommand)
      .sort((a, b) => a.enqueuedAt - b.enqueuedAt || a.id.localeCompare(b.id));
  }

  depth(): number {
    return this.list().length;
  }

  async drain(executor: OfflineQueueExecutor): Promise<OfflineQueueDrainResult> {
    let drained = 0;
    for (const command of this.list()) {
      try {
        await executor(command);
        this.store.delete(command.id);
        drained++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.store.put(command.id, { ...command, attempts: command.attempts + 1 });
        return {
          drained,
          remaining: this.depth(),
          failedId: command.id,
          error: message,
        };
      }
    }
    return { drained, remaining: this.depth() };
  }

  purge(): void {
    for (const command of this.list()) {
      this.store.delete(command.id);
    }
  }

  close(): void {
    this.store.close();
  }
}

function validateOfflineCommandInput(
  input: Omit<OfflineCommand, "id" | "enqueuedAt" | "attempts"> &
    Partial<Pick<OfflineCommand, "id" | "enqueuedAt" | "attempts">>,
): void {
  if (!input.kind.trim()) throw new Error("Offline command kind must be non-empty");
  if (!isRecord(input.payload)) throw new Error("Offline command payload must be an object");
  if (input.id !== undefined && !input.id.trim()) throw new Error("Offline command id must be non-empty");
  if (input.attempts !== undefined && (!Number.isInteger(input.attempts) || input.attempts < 0)) {
    throw new Error("Offline command attempts must be a non-negative integer");
  }
}

function isOfflineCommand(value: unknown): value is OfflineCommand {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.kind === "string" &&
    isRecord(value.payload) &&
    typeof value.enqueuedAt === "number" &&
    typeof value.attempts === "number"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
