// Reads a place's own website (free, no AI, no browser — just fetch + regex on the page text) to learn:
//   1. Is the website real? Dead domain, 404/410, a domain parked for sale -> FEC drops the link.
//   2. How are the games paid? Cashless game card / tokens, and the cashless supplier when the site
//      names it (Sacoa, Embed, Intercard, CenterEdge, Semnox...). Only what is written, with the
//      sentence kept as proof.
// Ported from FEC scripts/check-sites.mjs so both read a site the same way. Runs server-side (this
// api-server, off the Nayax network) because from a Nayax PC these reads trip the security filter.

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

/** Not the place's own site: nothing to read there, the link stays as it is. */
export const SOCIAL =
  /(^|\.)(facebook|instagram|tiktok|youtube|youtu|linktr|twitter|x|vk|ok|line|wa|bit|tinyurl|goo|google|maps\.app\.goo|yelp|tripadvisor|booking|linkedin|pinterest|threads|weibo|t)\.(com|ee|me|be|gl|ly|ru|co|net)$/i;

const PARKED_HOST =
  /(^|\.)(sedo|dan|afternic|hugedomains|parkingcrew|bodis|above|domainmarket|undeveloped|sav|uniregistry|parklogic|domainnameshop)\.(com|net|io)$/i;
const PARKED_TEXT =
  /(this|the) domain (name )?(is|may be) for sale|buy this domain|domain (is )?parked|domain for sale|diese domain (steht zum verkauf|kaufen)|ce (nom de )?domaine est (à vendre|en vente)|este dominio est[aá] (a la venta|en venta)/i;

// Cashless suppliers named on the site (text or a link to their domain).
// games=true: naming it means the games run on cards. CenterEdge is mostly the online booking /
// till system — a competitor, but it does not prove the games run on cards.
const SUPPLIERS: [name: string, rx: RegExp, games: boolean][] = [
  ["Sacoa", /\bsacoa\b/i, true],
  ["Intercard", /\bintercard\b|intercardinc/i, true],
  ["Embed", /embedcard|embed-?systems|\bembed (card|cashless|system|reader)s?\b/i, true],
  ["Semnox", /semnox|parafait/i, true],
  ["Core Cashless", /core ?cashless/i, true],
  ["Monyx", /\bmonyx\b/i, true],
  ["Tigapo", /\btigapo\b/i, true],
  ["CenterEdge", /center ?edge/i, false],
];

// How the games are paid, in the main languages of the list. "cashless" alone often means "no cash
// at the till" (card payments only): it counts only next to card / system / games.
const CASHLESS =
  /\b(game ?cards?|play ?cards?|power ?cards?|fun ?cards?|arcade cards?|cashless (game |arcade |play )?(cards?|systems?|gaming|games|arcade|wristbands?)|reloadable (game |arcade )?cards?|rechargeable cards?|top[- ]?up cards?|swipe cards?|rfid cards?|tap to play|cartes? (de )?jeux?|cartes? rechargeables?|carte cashless|spielkarten?|guthabenkarten?|chipkarten?|aufladbare karten?|tarjetas? (de juegos?|recargables?)|carta (gioco|giochi|ricaricabile)|tessera (gioco|ricaricabile)|speelkaart(en)?|spelkort|spillekort|karta (do gier|gracza))\b/i;
const TOKENS =
  /\b(tokens?|token machines?|jetons?|fichas|gettoni|spielmarken|munten|polletter|żetony|zetony)\b/i;
const MORE_PAGES =
  /price|pricing|tarif|prix|preis|precio|prezzi|cenik|cennik|faq|arcade|games|jeux|spiele|juegos|giochi|card|carte|karte|tarjeta|party|birthday/i;
// A token only counts when it pays for games: games/arcade/machine words close by.
const GAMEWORD = /arcade|game|machine|jeu|spiel|juego|gioco|automat|credit|play/i;

export type SiteStatus = "ok" | "dead" | "parked" | "moved" | "blocked" | "error";

/** One website's verdict — written onto the place (see mapsStore.applySiteResults). */
export interface SiteResult {
  status: SiteStatus;
  http: string;
  finalUrl: string;
  payment: string;
  supplier: string;
  proof: string;
  proofUrl: string;
  date: string;
}

const hostOf = (u: string): string => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};
const site = (h: string): string => h.split(".").slice(-2).join(".");
export const hostOfUrl = hostOf;
const today = (): string => new Date().toISOString().slice(0, 10);

function textOf(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");
}
function proofOf(text: string, m: RegExpExecArray): string {
  const i = m.index;
  const a = Math.max(0, text.lastIndexOf(".", i - 1) + 1, i - 110);
  const b = Math.min(text.length, i + m[0].length + 110);
  return text.slice(a, b).trim().replace(/"/g, "'");
}

interface Fetched {
  status: number;
  final: string;
  html: string;
}
async function get(url: string): Promise<Fetched> {
  const r = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(12000),
    headers: {
      "user-agent": UA,
      accept: "text/html,*/*;q=0.8",
      "accept-language": "en,fr;q=0.8,de;q=0.6,es;q=0.5",
    },
  });
  let html = "";
  if (/html|text/i.test(r.headers.get("content-type") || "")) {
    const buf = Buffer.from(await r.arrayBuffer());
    html = buf.subarray(0, 800000).toString("utf8");
  }
  return { status: r.status, final: r.url, html };
}

// A token only counts when it pays for games: not "treat token", "batting cage tokens", "no tokens".
function gameToken(text: string): RegExpExecArray | null {
  const rx = new RegExp(TOKENS.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 70), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 70);
    if (
      /\b(no|without|sans|ohne|sin|senza)\b[^.]{0,25}$/i.test(before) ||
      /\b(treat|batting( cage)?|food|drink|parking|car ?wash|laundry|crypto|access|security|nft)\s*$/i.test(before)
    )
      continue;
    if (GAMEWORD.test(before + " " + after)) return m;
  }
  return null;
}

interface Found {
  supplier: string;
  payment: string;
  proof: string;
  proofUrl: string;
}
// What one page says: the supplier named (text, or a link to its site), and how the games are paid.
function read(html: string, url: string): Found | null {
  const text = textOf(html);
  const hrefs = html.match(/href="[^"]*"/gi) || [];
  let sup: { name: string; games: boolean; proof: string } | null = null;
  for (const [name, rx, games] of SUPPLIERS) {
    const m = rx.exec(text);
    if (m) {
      sup = { name, games, proof: proofOf(text, m) };
      break;
    }
    const h = hrefs.find((x) => rx.test(x));
    if (h) {
      sup = { name, games, proof: `link to ${name} on the page: ${h.slice(6, -1).slice(0, 120)}` };
      break;
    }
  }
  const c = CASHLESS.exec(text);
  const t = gameToken(text);
  const words = c && t ? "cashless and tokens" : c ? "cashless" : t ? "tokens" : "";
  if (!sup && !words) return null;
  const payment = words || (sup && sup.games ? "cashless" : "");
  const proof = [sup && sup.proof, words && proofOf(text, (c || t) as RegExpExecArray)]
    .filter(Boolean)
    .join(" … ");
  return { supplier: sup ? sup.name : "", payment, proof, proofUrl: url };
}

/** Reads one website end to end and returns its verdict. Never throws. */
export async function checkSite(url: string): Promise<SiteResult> {
  const out: SiteResult = {
    status: "error",
    http: "",
    finalUrl: "",
    payment: "",
    supplier: "",
    proof: "",
    proofUrl: "",
    date: today(),
  };
  let home: Fetched;
  try {
    home = await get(url);
  } catch (e) {
    const err = e as { cause?: { code?: string }; code?: string; name?: string };
    const code = err.cause?.code || err.code || err.name || "";
    out.http = code;
    out.status = /ENOTFOUND/.test(code) ? "dead" : "error"; // domain gone / anything else (timeout, TLS…) = not known
    return out;
  }
  out.http = String(home.status);
  out.finalUrl = home.final !== url ? home.final : "";
  const fh = hostOf(home.final);
  if (PARKED_HOST.test(fh) || PARKED_TEXT.test(textOf(home.html).slice(0, 4000))) {
    out.status = "parked";
    return out;
  }
  if (home.status === 404 || home.status === 410) {
    // A page that moved on a site that works: keep the site's home page instead.
    try {
      const root = new URL(home.final).origin + "/";
      if (
        new URL(home.final).pathname !== "/" &&
        site(hostOf(home.final)) === site(hostOf(url))
      ) {
        const r = await get(root);
        if (r.status < 400 && !PARKED_TEXT.test(textOf(r.html).slice(0, 4000))) {
          out.status = "moved";
          out.finalUrl = r.final;
          home = r;
        }
      }
    } catch {
      /* ignore */
    }
    if (out.status !== "moved") {
      out.status = "dead";
      return out;
    }
  }
  if (home.status >= 400) {
    out.status = "blocked"; // 403 / 429 / 5xx: the site exists but refused a robot
    return out;
  }
  if (out.status !== "moved") out.status = "ok";

  let found = read(home.html, home.final);
  // Nothing on the home page: up to 2 pages of the same site about prices, games or cards.
  if (!found || !found.supplier) {
    const links = [...home.html.matchAll(/<a\s[^>]*href="([^"#]+)"[^>]*>([\s\S]{0,120}?)<\/a>/gi)]
      .map((m) => {
        try {
          return { u: new URL(m[1], home.final).href, t: m[1] + " " + textOf(m[2]) };
        } catch {
          return null;
        }
      })
      .filter(
        (x): x is { u: string; t: string } =>
          !!x &&
          /^https?:/.test(x.u) &&
          site(hostOf(x.u)) === site(fh) &&
          MORE_PAGES.test(x.t) &&
          !/\.(pdf|jpe?g|png|zip)$/i.test(x.u),
      );
    const seen = new Set<string>([home.final]);
    for (const l of links) {
      if (seen.has(l.u) || seen.size > 2) continue;
      seen.add(l.u);
      try {
        const p = await get(l.u);
        if (p.status < 400) {
          const f = read(p.html, p.final);
          if (f && (!found || f.supplier)) {
            found = f;
            if (f.supplier) break;
          }
        }
      } catch {
        /* ignore */
      }
    }
  }
  if (found) {
    out.payment = found.payment;
    out.supplier = found.supplier;
    out.proof = found.proof;
    out.proofUrl = found.proofUrl;
  }
  return out;
}
