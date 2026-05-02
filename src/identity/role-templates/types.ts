/**
 * Role-template shared types.
 *
 * Defines the canonical RoleTemplate interface that every role exports.
 * Each template is a pure data record — no behavior, no I/O. Callers
 * compose templates with the rest of WOTANN's identity / persona stack.
 */

export interface RoleTemplate {
  readonly id: string;
  readonly name: string;
  readonly systemPrompt: string;
  readonly allowedTools: ReadonlyArray<string>;
  readonly recommendedSkills: ReadonlyArray<string>;
  readonly knowledgeBaseTags: ReadonlyArray<string>;
}
