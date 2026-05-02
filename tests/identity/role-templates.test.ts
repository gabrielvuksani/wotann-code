import { describe, expect, it } from "vitest";

import {
  CSM_TEMPLATE,
  DEVREL_TEMPLATE,
  getRoleTemplate,
  isRoleTemplateId,
  listRoleTemplates,
  RECRUITER_TEMPLATE,
  ROLE_TEMPLATES,
  ROLE_TEMPLATE_IDS,
  SDR_TEMPLATE,
  SUPPORT_TEMPLATE,
  type RoleTemplate,
} from "../../src/identity/role-templates/index.js";

describe("role-templates", () => {
  describe("registry shape", () => {
    it("registers all 5 personas", () => {
      expect(Object.keys(ROLE_TEMPLATES)).toHaveLength(5);
      expect(ROLE_TEMPLATE_IDS).toHaveLength(5);
    });

    it("each id maps to a template with the matching id", () => {
      for (const id of ROLE_TEMPLATE_IDS) {
        const t = ROLE_TEMPLATES[id];
        expect(t.id).toBe(id);
      }
    });

    it("each template is frozen", () => {
      for (const id of ROLE_TEMPLATE_IDS) {
        expect(Object.isFrozen(ROLE_TEMPLATES[id])).toBe(true);
      }
    });
  });

  describe("template data quality", () => {
    const all: ReadonlyArray<RoleTemplate> = [
      SDR_TEMPLATE,
      CSM_TEMPLATE,
      RECRUITER_TEMPLATE,
      SUPPORT_TEMPLATE,
      DEVREL_TEMPLATE,
    ];

    it("each template has a non-empty name", () => {
      for (const t of all) {
        expect(t.name.length).toBeGreaterThan(0);
      }
    });

    it("each template has a system prompt with workflow guidance", () => {
      for (const t of all) {
        expect(t.systemPrompt.length).toBeGreaterThan(50);
        expect(t.systemPrompt.toLowerCase()).toContain("workflow");
      }
    });

    it("each template has at least 2 allowed tools", () => {
      for (const t of all) {
        expect(t.allowedTools.length).toBeGreaterThanOrEqual(2);
      }
    });

    it("each template has at least 1 recommended skill", () => {
      for (const t of all) {
        expect(t.recommendedSkills.length).toBeGreaterThanOrEqual(1);
      }
    });

    it("each template has at least 2 knowledge-base tags", () => {
      for (const t of all) {
        expect(t.knowledgeBaseTags.length).toBeGreaterThanOrEqual(2);
      }
    });
  });

  describe("getRoleTemplate", () => {
    it("returns the template for a valid id", () => {
      expect(getRoleTemplate("sdr")).toBe(SDR_TEMPLATE);
      expect(getRoleTemplate("csm")).toBe(CSM_TEMPLATE);
    });

    it("returns null for an unknown id", () => {
      expect(getRoleTemplate("ghost")).toBeNull();
    });
  });

  describe("isRoleTemplateId", () => {
    it("accepts canonical ids", () => {
      for (const id of ROLE_TEMPLATE_IDS) {
        expect(isRoleTemplateId(id)).toBe(true);
      }
    });

    it("rejects unknown ids", () => {
      expect(isRoleTemplateId("ceo")).toBe(false);
      expect(isRoleTemplateId("")).toBe(false);
    });
  });

  describe("listRoleTemplates", () => {
    it("returns all templates in canonical order", () => {
      const all = listRoleTemplates();
      expect(all.map((t) => t.id)).toEqual([...ROLE_TEMPLATE_IDS]);
    });
  });
});
