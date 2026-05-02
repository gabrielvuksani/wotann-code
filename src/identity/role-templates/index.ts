/**
 * Role-template registry.
 *
 * Exposes the 5 typed templates (SDR, CSM, Recruiter, Support, DevRel)
 * as a constant registry plus convenience accessors. Pure data; no
 * runtime side effects.
 *
 * REFERENCE
 *   Round 58 competitor analysis — 11x.ai personas.
 */

import { SDR_TEMPLATE } from "./sdr.js";
import { CSM_TEMPLATE } from "./csm.js";
import { RECRUITER_TEMPLATE } from "./recruiter.js";
import { SUPPORT_TEMPLATE } from "./support.js";
import { DEVREL_TEMPLATE } from "./devrel.js";
import type { RoleTemplate } from "./types.js";

export type { RoleTemplate } from "./types.js";
export { SDR_TEMPLATE } from "./sdr.js";
export { CSM_TEMPLATE } from "./csm.js";
export { RECRUITER_TEMPLATE } from "./recruiter.js";
export { SUPPORT_TEMPLATE } from "./support.js";
export { DEVREL_TEMPLATE } from "./devrel.js";

export type RoleTemplateId = "sdr" | "csm" | "recruiter" | "support" | "devrel";

/**
 * Frozen registry mapping each id → its template. Lookup is O(1).
 */
export const ROLE_TEMPLATES: Readonly<Record<RoleTemplateId, RoleTemplate>> = Object.freeze({
  sdr: SDR_TEMPLATE,
  csm: CSM_TEMPLATE,
  recruiter: RECRUITER_TEMPLATE,
  support: SUPPORT_TEMPLATE,
  devrel: DEVREL_TEMPLATE,
});

/**
 * The list of supported role-template IDs, in canonical display order.
 */
export const ROLE_TEMPLATE_IDS: ReadonlyArray<RoleTemplateId> = Object.freeze([
  "sdr",
  "csm",
  "recruiter",
  "support",
  "devrel",
]);

/**
 * Look up a role template by id. Pure. Returns null when not found.
 */
export function getRoleTemplate(id: string): RoleTemplate | null {
  if (!isRoleTemplateId(id)) return null;
  return ROLE_TEMPLATES[id];
}

/**
 * Type guard for the RoleTemplateId literal union.
 */
export function isRoleTemplateId(id: string): id is RoleTemplateId {
  return id === "sdr" || id === "csm" || id === "recruiter" || id === "support" || id === "devrel";
}

/**
 * List every template as a readonly array — useful for UIs that
 * display all roles at once.
 */
export function listRoleTemplates(): ReadonlyArray<RoleTemplate> {
  return Object.freeze(ROLE_TEMPLATE_IDS.map((id) => ROLE_TEMPLATES[id]));
}
