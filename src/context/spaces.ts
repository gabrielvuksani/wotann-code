/**
 * spaces — GitHub Copilot Spaces-style curated context bundles.
 *
 * Copilot Spaces lets users curate a named bundle of files, snippets,
 * and external attachments that travel with chat threads. WOTANN's
 * Space is the same concept: typed value object + small CRUD service +
 * persistence at the boundary via atomicWriteJson.
 *
 * Pure data + IO at the boundary: the Space type is immutable, the
 * registry mutations return new Space objects (never in-place edits),
 * and all filesystem touches go through atomicWriteJson so a crash
 * mid-write can never leave a half-rendered JSON file.
 */

import { atomicWriteJson } from "../utils/atomic-write.js";

// ── Public types ────────────────────────────────────────────

/** Pointer to an external resource, e.g. a URL or a remote document id. */
export interface AttachmentRef {
  readonly type: "url" | "doc" | "issue" | "pr";
  readonly target: string;
  readonly label?: string;
}

export interface Space {
  readonly id: string;
  readonly name: string;
  /** File paths (relative to the workspace) that are "in" this space. */
  readonly sources: readonly string[];
  readonly attachments: readonly AttachmentRef[];
  /** Unix ms — caller-provided so the module stays pure. */
  readonly createdAt: number;
  readonly updatedAt: number;
}

// ── Helpers (pure) ─────────────────────────────────────────

function dedupe<T>(items: readonly T[]): readonly T[] {
  return Array.from(new Set(items));
}

// ── Pure CRUD ─────────────────────────────────────────

/**
 * Construct a new Space. Pure: returns a frozen value object.
 */
export function createSpace(
  id: string,
  name: string,
  now: number,
  init: { sources?: readonly string[]; attachments?: readonly AttachmentRef[] } = {},
): Space {
  return Object.freeze({
    id,
    name,
    sources: Object.freeze([...(init.sources ?? [])]),
    attachments: Object.freeze([...(init.attachments ?? [])]),
    createdAt: now,
    updatedAt: now,
  });
}

/** Add a source file to a space, returning a NEW Space (no mutation). */
export function addSource(space: Space, source: string, now: number): Space {
  const next = dedupe([...space.sources, source]);
  return Object.freeze({
    ...space,
    sources: Object.freeze([...next]),
    updatedAt: now,
  });
}

/** Remove a source file from a space, returning a NEW Space. */
export function removeSource(space: Space, source: string, now: number): Space {
  const next = space.sources.filter((s) => s !== source);
  return Object.freeze({
    ...space,
    sources: Object.freeze([...next]),
    updatedAt: now,
  });
}

/** Add an attachment to a space, returning a NEW Space. */
export function addAttachment(space: Space, attachment: AttachmentRef, now: number): Space {
  return Object.freeze({
    ...space,
    attachments: Object.freeze([...space.attachments, attachment]),
    updatedAt: now,
  });
}

/** Remove an attachment by target string, returning a NEW Space. */
export function removeAttachment(space: Space, target: string, now: number): Space {
  const next = space.attachments.filter((a) => a.target !== target);
  return Object.freeze({
    ...space,
    attachments: Object.freeze([...next]),
    updatedAt: now,
  });
}

/** Rename a space (immutable). */
export function renameSpace(space: Space, name: string, now: number): Space {
  return Object.freeze({ ...space, name, updatedAt: now });
}

// ── Persistence (atomic IO at the boundary) ─────────────────

/**
 * Persist a space to disk via atomicWriteJson. Layered as a thin
 * coercion to plain JSON so the on-disk shape is portable. Returns
 * the path written for confirmation.
 */
export async function persistSpace(path: string, space: Space): Promise<string> {
  // Spread to a plain object so JSON.stringify doesn't see frozen
  // proxies — Node 20 handles them fine, but explicitness is nicer.
  const payload = {
    id: space.id,
    name: space.name,
    sources: [...space.sources],
    attachments: space.attachments.map((a) => ({ ...a })),
    createdAt: space.createdAt,
    updatedAt: space.updatedAt,
  };
  await atomicWriteJson(path, payload);
  return path;
}
