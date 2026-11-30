import type { LeadResult } from "./qualifyStore.js";

const SCORED_FROM_EVIDENCE = "Score from verified evidence";
const RULED_OUT = /not the ICP's kind of business|disqualified:/;
// Venues whose own business is play: without a website they likely run machines, worth a call.
// Hotels, malls, B&Bs or bars without a website rarely do: flagging them filled the list with noise
// (test of Nov 30, 2026).
const PLAY_CATEGORY = /arcade|amusement|game|gaming|bowling|laser|trampoline|playground|play ?area|play ?center|children hall|kids|family entertainment|fun ?center|entertainment center|kart|mini ?golf|roller|skating|leisure|funfair|theme park|giochi|salle de jeux/i;
// Game shops and escape rooms match the words above but rarely run machines.
const NOT_PLAY = /store|shop|escape|casino|betting|lottery/i;
const isPlayVenue = (category: string) =>
  /arcade|amusement/i.test(category) || (PLAY_CATEGORY.test(category) && !NOT_PLAY.test(category));
// Betting and slot halls tagged "Video arcade" on Maps (Snai, VLT, Sala slot): gambling, not leads.
const GAMBLING_NAME = /\b(snai|sisal|lottomatica|goldbet|eurobet|bet\d*|scommesse|slots?|vlt|bingo|casin[oò]|paris sportifs|pmu|tabacchi)\b/i;

/** The phone number Maps gave for a lead, kept in its notes ("phone +39 …"). */
export function phoneOf(notes: string | undefined): string | null {
  const m = notes?.match(/phone\s+(\+?[\d][\d\s().-]{5,})/i);
  return m ? m[1]!.trim() : null;
}

/**
 * A lead to check by phone: no website, and nothing confirmed what it is, so the AI verdict rests on
 * the name and the Google category only. Flagged only when one call can settle it: a play venue (or
 * unknown category) with a phone number. Not flagged: a lead ruled out for a real reason, a hotel or
 * shop, a betting hall, or a place with no phone (public playgrounds: 267 of 324 on Nov 30, 2026).
 */
export function needsCheck(lead: Pick<LeadResult, "input" | "status" | "verdict" | "icpExplanation">): boolean {
  if (lead.status !== "done" || (lead.verdict !== "BORDERLINE" && lead.verdict !== "DISQUALIFY")) return false;
  if (lead.input.url?.trim()) return false;
  if (!phoneOf(lead.input.notes) || GAMBLING_NAME.test(lead.input.name)) return false;
  const category = lead.input.category?.trim() ?? "";
  if (category && !isPlayVenue(category)) return false;
  const why = lead.icpExplanation ?? "";
  return why.includes(SCORED_FROM_EVIDENCE) && !RULED_OUT.test(why);
}
