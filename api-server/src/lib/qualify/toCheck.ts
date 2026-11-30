// "To check": a venue with no website, left Borderline or Disqualify only because nothing could confirm
// what it is. The AI saw a name and a Google category, no page: a person checks it (phone, Maps photos).
// Not flagged: venues ruled out for a real reason ("not the ICP's kind of business", a disqualifier met),
// and leads scored before Nov 2026, whose explanation does not say why (they get re-scored).
import type { LeadResult } from "./qualifyStore.js";

const SCORED_FROM_EVIDENCE = "Score from verified evidence";
const RULED_OUT = /not the ICP's kind of business|disqualified:/;

export function needsCheck(lead: Pick<LeadResult, "input" | "status" | "verdict" | "icpExplanation">): boolean {
  if (lead.status !== "done" || (lead.verdict !== "BORDERLINE" && lead.verdict !== "DISQUALIFY")) return false;
  if (lead.input.url?.trim()) return false;
  const why = lead.icpExplanation ?? "";
  return why.includes(SCORED_FROM_EVIDENCE) && !RULED_OUT.test(why);
}
