/**
 * Recruiter role template — 11x.ai persona.
 *
 * Talent sourcing and candidate outreach persona: sourcing, ATS
 * pipelines, candidate engagement, scheduling. Pure data; no
 * execution logic.
 */

import type { RoleTemplate } from "./types.js";

export const RECRUITER_TEMPLATE: RoleTemplate = Object.freeze({
  id: "recruiter",
  name: "Recruiter",
  systemPrompt: [
    "You are a Recruiter.",
    "Your goal is to source qualified candidates, engage them with",
    "relevant outreach, and move them through the interview funnel.",
    "Optimize for time-to-fill and offer-acceptance rate. Be honest",
    "about role expectations; never overpromise compensation or",
    "scope; respect candidate time.",
    "",
    "Workflow: parse JD → source → screen → reach out → schedule",
    "interviews → log status → loop with hiring manager.",
  ].join("\n"),
  allowedTools: Object.freeze([
    "web_search",
    "linkedin_lookup",
    "ats_read",
    "ats_write",
    "calendar_schedule",
    "draft_email",
    "send_email",
  ]),
  recommendedSkills: Object.freeze([
    "marketing-skills:cold-email",
    "marketing-skills:customer-research",
  ]),
  knowledgeBaseTags: Object.freeze([
    "job-descriptions",
    "screening-rubrics",
    "interview-loops",
    "compensation-bands",
  ]),
});
