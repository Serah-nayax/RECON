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
const GAMBLING_NAME = /\b(snai|sisal|lottomatica|gamenet|goldbet|eurobet|maxbet|betflag|planetwin|bet\d*|poker\w*|scommesse|slots?|vlt|bingo|casin[oò]|777|paris sportifs|pmu|tabacchi)\b/i;

// Categories sure enough to keep a venue with no phone (it can still be visited or searched).
const MACHINE_CATEGORY = /arcade|bowling|game cent(er|re)|gaming cent(er|re)|laser ?(tag|game)/i;
// Public playgrounds, tagged "Amusement center" on Maps: not businesses.
const PUBLIC_PLAYGROUND = /\b(area|parco|aree) giochi\b|playground|aire de jeux|giardin/i;

// Hosts that never are a place's own website: social networks, link pages, chat links and link
// shorteners. FEC sent ~1,180 leads whose only "website" was one of these (Dec 1, 2026); reading
// them gave a login wall or the network's homepage (Hell Mouse Retro: vm.tiktok.com → TikTok home),
// and the lead was judged on that page. They count as no website.
const NOT_OWN_SITE_HOSTS = [
  "instagram.com", "instagr.am", "facebook.com", "fb.com", "fb.me", "fb.watch", "messenger.com",
  "tiktok.com", "youtube.com", "youtu.be", "twitter.com", "x.com", "t.co", "threads.net",
  "vk.com", "vk.ru", "vk.cc", "ok.ru", "linkedin.com", "pinterest.com", "snapchat.com",
  "wa.me", "whatsapp.com", "t.me", "telegram.me", "telegram.org",
  "linktr.ee", "linkin.bio", "lnk.bio", "beacons.ai", "bio.link", "taplink.cc", "solo.to", "campsite.bio",
  "bit.ly", "tinyurl.com", "goo.gl", "ow.ly", "cutt.ly", "rebrand.ly", "is.gd", "shorturl.at",
];

/** False for an empty URL or one on a social network, link page or link shortener. */
export function isOwnWebsite(url: string | undefined): boolean {
  const raw = url?.trim();
  if (!raw) return false;
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return true; // not ours to judge: the crawler reports it as unreadable
  }
  return !NOT_OWN_SITE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** The phone number Maps gave for a lead, kept in its notes ("phone +39 …"). */
export function phoneOf(notes: string | undefined): string | null {
  const m = notes?.match(/phone\s+(\+?[\d][\d\s().-]{5,})/i);
  return m ? m[1]!.trim() : null;
}

/**
 * A lead to check by phone: no website (or only a social link), and nothing confirmed what it is, so the AI verdict rests on
 * the name and the Google category only. Flagged: a play venue (or unknown category) with a phone
 * number, or an arcade, bowling, game center or laser game even without one. Not flagged: a lead ruled out for a
 * real reason, a hotel or shop, a betting hall, a public playground, or another place with no phone
 * (324 flagged before these rules on Nov 30, 2026, mostly public playgrounds).
 */
export function needsCheck(lead: Pick<LeadResult, "input" | "status" | "verdict" | "icpExplanation">): boolean {
  if (lead.status !== "done" || (lead.verdict !== "BORDERLINE" && lead.verdict !== "DISQUALIFY")) return false;
  // A social profile, link page or short link counts as no website (Dec 1, 2026).
  if (isOwnWebsite(lead.input.url)) return false;
  const category = lead.input.category?.trim() ?? "";
  if (GAMBLING_NAME.test(lead.input.name) || PUBLIC_PLAYGROUND.test(lead.input.name)) return false;
  if (!phoneOf(lead.input.notes) && !MACHINE_CATEGORY.test(category)) return false;
  if (category && !isPlayVenue(category)) return false;
  const why = lead.icpExplanation ?? "";
  return why.includes(SCORED_FROM_EVIDENCE) && !RULED_OUT.test(why);
}
