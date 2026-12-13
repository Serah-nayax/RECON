// Searches the main Google category of each term too, so places Google lists only under that
// category are found (completeness). Measured gains on the same spot: "boulangerie" Lyon +
// "bakery" +45 places, "coiffeur" Marseille + "hair salon" +33, "mini golf" London +
// "miniature golf course" +32.
//
// Google ranks the best matches first, so the categories of the first results say which kind
// of place a term means, in any language (the scraper loads Maps in English). Every place found is
// stored; places clearly unrelated to the search are hidden from the list (see placeRelevance).

export interface RankedPlace {
  name: string;
  category?: string | null;
}

/** How many of Google's first results are read: enough to see the main categories. */
export const TOP_RESULTS = 20;
const MAX_EXPANSIONS = 2;

/** Categories carried by many kinds of places: never searched on their own ("barcade" must not become "bar"). */
const GENERIC_CATEGORIES = new Set([
  "bar", "pub", "restaurant", "cafe", "coffee shop", "event venue", "tourist attraction", "park",
  "shop", "store", "service establishment", "corporate office", "association / organization",
  // Public places and big containers: Tel Aviv "מתחם משחקים" learned "playground" (outdoor play
  // areas), 186 of the job's 677 cells for no venue. "Indoor playground" stays searchable.
  "playground", "city park", "garden", "national park", "nature preserve", "beach", "picnic ground",
  "dog park", "skate park", "shopping mall", "shopping center", "hotel", "community center",
  // Google's Chinese categories (Shanghai, Dec 2026: 娱乐 "entertainment" ran 212 cells for KTVs and
  // night clubs of every kind; 旅游胜地 "tourist attraction").
  "娱乐", "旅游胜地", "公园", "餐厅", "酒吧", "酒店", "商场", "购物中心",
  // Korean ones (Incheon, Dec 2026: 스포츠 "sports" and 호텔 "hotel" ran 338 of 1,474 cells).
  "스포츠", "호텔", "관광 명소", "공원", "음식점", "레스토랑", "카페", "술집", "바", "쇼핑몰",
  "쇼핑센터", "엔터테인먼트", "놀이터", "모텔",
  // Japanese ones, same kinds.
  "スポーツ", "ホテル", "観光名所", "公園", "レストラン", "カフェ", "バー", "居酒屋", "ショッピングモール",
  "娯楽", "遊び場",
]);

/**
 * Unrelated main categories as Google files them in China, in Chinese whatever the page language
 * (Shanghai: 5718 places filed 健身房 "gym" came from the learned term 健身房). No word boundaries in
 * Chinese: parks are matched exactly, since 蹦床公园 is a trampoline park and 主题公园 a theme park.
 */
const CJK_UNRELATED = /健身|瑜伽|普拉提|武术|跆拳道|美容|美发|理发|按摩|足浴|足疗|宾馆|酒店|旅馆|公司|办公|银行|医院|诊所|药店|药房|学校|培训|体育馆|游泳|商店|超市|商场|购物中心|^公园$/;
/** A main category of places of no interest, in English or in Chinese. */
const isUnrelatedCategory = (c: string) => UNRELATED_CATEGORY.test(c) || CJK_UNRELATED.test(c);

/**
 * Whether a Google category may become an extra search for `term`: not a category carried by many
 * kinds of places, nor a shop or an off-topic one (unless the term itself names such places).
 */
export function isSearchableExpansion(term: string, category: string): boolean {
  const key = term.toLowerCase().trim();
  const c = category.toLowerCase().trim();
  return (
    // A category of invisible characters only searched nothing (Incheon, Tokyo: 2 blank terms, 8-15 cells each).
    /\p{L}/u.test(c) &&
    c !== key &&
    !GENERIC_CATEGORIES.has(c) &&
    (isUnrelatedCategory(key) || !isUnrelatedCategory(c)) &&
    (BLOCKED_CATEGORY.test(key) || !BLOCKED_CATEGORY.test(c))
  );
}

/**
 * Categories of off-topic places ("laser" must not search hair removal, nor list laser cutting
 * workshops: France laser tag, 6 engravers counted as matches). A term that names one itself keeps it.
 */
const BLOCKED_CATEGORY =
  /laser cutting|engrav|welder|dermatolog|hair removal|electrolysis|tattoo|medical|doctor|physician|general practitioner|clini[cqk]|dental|dentist|optic|pharmac|facial spa|\bspa\b|print|copy shop|manufacturer|equipment rental|beauty|cosmetic|skin|surg|tanning|massage|\bnails?\b|esthet|epilat|lawn bowl/i;
// "lawn bowl": Melbourne "bowling alley" learned "lawn bowls club" (outdoor bowls for clubs, not a
// bowling alley): 26 extra cells and 104 bowls clubs listed as matches.

const splitCategories = (category?: string | null) =>
  (category ?? "").split(",").map((c) => c.trim().toLowerCase()).filter(Boolean);

/**
 * Words too generic to tie a category to a search ("club" would keep every sports club; "park" from
 * "trampoline park" matched every city park and parking lot; "family" matched "Family law attorney").
 */
const GENERIC_WORDS = new Set([
  "club", "centre", "center", "track", "venue", "service", "store", "school", "event", "park", "family",
]);

/** Words of the searched terms that identify the kind of place ("laser tag" → "laser", "tag"). */
const termWords = (searchTerms: string[]) => [
  ...new Set(
    searchTerms
      .flatMap((term) => term.toLowerCase().split(/[^a-z]+/))
      .filter((word) => word.length >= 4 && !GENERIC_WORDS.has(word)),
  ),
];

/**
 * A place whose main Google category is off-topic (a laser hair removal clinic found by "laser tag").
 * It is kept only when another category names what was searched: a laser tag centre with a
 * "Party equipment rental service" main category stays; a clinic with one stray "Hair salon" tag does not.
 * A place whose main category is relevant (a bar, a bowling alley) is always kept.
 */
export function isOffTopicPlace(category?: string | null, searchTerms: string[] = []): boolean {
  const categories = splitCategories(category);
  if (categories.length === 0 || !BLOCKED_CATEGORY.test(categories[0])) return false;
  // A search for such places ("clinic", "pharmacie") keeps them: relevance then judges them on the term.
  if (searchTerms.some((term) => BLOCKED_CATEGORY.test(term))) return false;
  // The term names this very category ("amusement equipment rental"): it was asked for.
  if (termNamesCategory(searchTerms, categories[0])) return false;
  const words = termWords(searchTerms);
  return !categories.some(
    (c) => !BLOCKED_CATEGORY.test(c) && words.some((word) => c.includes(word)),
  );
}

export type PlaceRelevance = "match" | "other" | "offTopic";

/** Words that say where, not what ("salle d'arcade" → only "arcade" says what; "bowling alley" → "Diagon Alley" is not one). */
const PLACE_WORDS = new Set(["salle", "sala", "room", "hall", "place", "zone", "lieu", "local", "spot", "alley"]);

/**
 * Main categories of places that have nothing to do with a venue search: shops, offices, services,
 * health, schools, monuments… (a Fnac or a lawyer named "Arcade" found by "arcade"). Only for places
 * that do not match the search; anything not listed here stays (bars, escape rooms, event planners…).
 */
const UNRELATED_CATEGORY = new RegExp(
  "\\b(" +
    [
      "store", "shop", "supplier", "wholesaler", "manufacturer", "dealer", "distributor", "repair",
      "office", "company", "agency", "agents?", "consultant", "e-commerce", "website", "publisher",
      "solicitor", "lawyer", "attorney", "notary", "legal services", "accountant", "bank", "atm",
      "currency exchange", "insurance", "real estate", "apartment", "vacation rental", "hotel", "hostel",
      "storage", "warehouse", "shopping mall", "hypermarket", "supermarket", "flea market", "car rental",
      "parking", "tailor", "dry cleaner", "laundry", "package locker", "shipping", "courier", "jeweler",
      "pest control", "printer", "printing", "production service", "animation studio",
      "school", "college", "university", "training", "archive", "library", "dating service",
      "business park", "business center", "coworking", "pilates", "yoga", "gym", "fitness",
      "martial arts", "jujitsu", "karate", "judo", "fencing", "squash", "tennis", "climbing", "stadium",
      "wellness", "beauty", "hair salon", "barber", "massage", "spa", "physiotherapist", "doctor",
      "dentist", "clinic", "hospital", "pharmacy", "medical", "health", "care", "retirement",
      "church", "mosque", "synagogue", "place of worship", "embassy", "government", "city hall",
      "police", "post office", "historical landmark", "monument", "fountain", "memorial", "cemetery",
      "environmental", "charity", "volunteer organization",
      // Trades and services named after a word of the search ("Laser Team AG", sheet metal;
      // "LASER PROPRETÉ", cleaning; "Arcade Partners", executive search; "Arcade Flowers", florist).
      "contractor", "janitorial", "cleaning", "locksmith", "metal", "heat treating", "welding",
      "executive search", "recruiter", "employment agency", "professional association",
      "alternative medicine", "monogramming", "embroidery", "signwriting", "sign shop",
      "florist", "home help", "home health", "dormitory", "student housing", "music producer",
      "recording studio", "taxi", "mechanic", "surveyor", "architect", "hairdresser", "elevator",
      "physical therapist", "holistic", "newsstand", "car sharing", "plant nursery", "car factory",
      "dog trainer",
    ].join("|") +
    ")\\b|^(park|city park|garden|botanical garden|national park|dog park" +
    // Public outdoor places (Tel Aviv: 160 playgrounds listed). Exact only: "Indoor playground" is a venue.
    "|playground|community garden|beach|picnic ground|skate park|nature preserve|hiking area|scenic spot" +
    // Stops and holiday homes named after a street or a shopping arcade ("Burlington Arcade" bus
    // stop, "3BR Seaview | PS5 Arcade"). Exact only: "Team building activity" is a venue.
    // Not "Holiday home": UK holiday parks are filed so, and many have an arcade.
    "|house|cottage|cabin|lodging|holiday rental" +
    "|bus stop|bus station|bus interchange|transport hub|train station|subway station)$",
  "i",
);

/**
 * A main category that only says "a building": in UK towns mostly shopping arcades ("Regent
 * Arcade"), but some venues are filed so ("Super Bowl Ten-Pin Bowling Centre", "Magic City
 * Amusement Arcade"). Always listed as probable, never as a match.
 */
const BUILDING_CATEGORY = /^(building|apartment building)$/i;

/** A street address listed as a place ("16, St Georges Arcade", "Unit 4, The Arcade", "Suite 1.08, Clarence Arcade"). */
const ADDRESS_NAME = /^((units? |number |no\.? |suite |ste\.? |kiosk |g)?\d+[a-z]?([.\s]*[-/&.]\s*\d+[a-z]?)?|units? [a-z0-9]+),/i;
/** Probably an address ("14 Peter's Arcade", "Unit 10 2-4 Peter's Arcade"): listed, never a match. */
const ADDRESS_LIKE = /^((units?|suite|ste|kiosk|shop) \w*\d|\d+[a-z]?\s)/i;

const plain = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Public outdoor containers a term may name without meaning them: "trampoline park", "parco
 * trampolini" and "family entertainment center" all contain "park", and a city park is not a venue
 * (measured: the exemption below would have listed 1,081 city parks and gardens as probable).
 */
const NEVER_NAMED_CATEGORY =
  /^(park|city park|garden|botanical garden|national park|dog park|community garden|beach|picnic ground|skate park|nature preserve|hiking area|scenic spot|parco|jardin|giardino)$/i;

/**
 * Whether the search itself names this category: a term searched contains it as whole words
 * ("indoor playground" contains "playground"). Such a category must never rule a place out — it
 * hides exactly what the team asked for, since Google files many indoor playgrounds as plain
 * "Playground". The lists above are read as whole terms ("playground" alone is a public play area),
 * so a two-word term did not recognise its own category.
 *
 * Measured on the 161,514 places stored (Dec 2026): 3,778 places came back, all filed "Playground"
 * by searches that name it; 2,030 of them have a website and 1,053 a phone (BOUNCE Inc, Funtopia,
 * Happy Hippos Playcentre…). They are listed as probable, never as matches, so the public play areas
 * among them stay behind the real venues. A search that does not name the category changes nothing.
 */
const termNamesCategory = (terms: string[], category: string) => {
  const c = plain(category).trim();
  if (!c || NEVER_NAMED_CATEGORY.test(c)) return false;
  return terms.some((t) => ` ${plain(t).replace(/\s+/g, " ").trim()} `.includes(` ${c} `));
};

/**
 * Where a place goes: first the places whose category or name says what was searched, then the
 * probable ones; "offTopic" places are left out of the list (a laser clinic for "laser tag", a game
 * shop for "arcade"). Works for any ICP: a bar is never off-topic (a barcade search wants bars).
 * `userTerms` are the terms typed (and their translations); `autoTerms` the Google categories RECON
 * added: those match only as a whole ("video arcade" must not pull in "Video game store").
 * `synonyms` (from the dictionary: "laser game" for "laser tag") also match only as a whole: the
 * word "game" alone would make every escape game a laser tag venue.
 */
export function placeRelevance(
  place: { name: string; category?: string | null },
  userTerms: string[],
  autoTerms: string[] = [],
  synonyms: string[] = [],
): PlaceRelevance {
  if (isOffTopicPlace(place.category, userTerms)) return "offTopic";
  const words = [
    ...new Set(
      userTerms
        .flatMap((term) => plain(term).split(/[^a-z]+/))
        .filter((w) => w.length >= 4 && !GENERIC_WORDS.has(w) && !PLACE_WORDS.has(w)),
    ),
  ];
  // A term made only of generic words ("school", "event venue") is matched as a whole phrase,
  // or the places it names were hidden.
  const genericTerms = userTerms.filter(
    (term) => !plain(term).split(/[^a-z]+/).some((w) => w.length >= 4 && !GENERIC_WORDS.has(w) && !PLACE_WORDS.has(w)),
  );
  const phrases = [...autoTerms, ...synonyms, ...genericTerms].map(plain).filter(Boolean);
  const says = (text: string) =>
    words.some((w) => new RegExp(`\\b${w}`).test(text)) || phrases.some((p) => text.includes(p));
  const categories = splitCategories(place.category);
  // A category off-topic for the search says nothing, wherever it is listed: "Manufacturer,
  // Janitorial service, Laser cutting service" is not a laser tag venue.
  const allowBlocked = userTerms.some((t) => BLOCKED_CATEGORY.test(t));
  const evidence = categories.filter((c) => allowBlocked || !BLOCKED_CATEGORY.test(c));
  // The category is the stronger evidence: a "Real estate developer" named "Arcade…" is not an arcade.
  // A shop or a supplier ("Bowling supply shop", "Laser equipment supplier") is not a venue, though,
  // unless such places are what was searched ("amusement machine supplier", "climbing gym").
  const allowUnrelated = userTerms.some((t) => isUnrelatedCategory(plain(t)));
  if (evidence.some((c) => (allowUnrelated || !isUnrelatedCategory(c)) && says(plain(c)))) return "match";
  const name = plain(place.name);
  const main = categories[0];
  // The whole term in the name ("laser game", "laser tag", not just "laser") is a venue whatever its
  // category: "Bowling Megazone Laser Games" is filed by Google as a gym. Only for terms of two
  // telling words: "centre de loisirs" would match a police youth club or a dog trainer.
  const spacedName = ` ${name.replace(/[^a-z]+/g, " ").trim()} `;
  const namesWholeTerm = [...userTerms, ...synonyms]
    .map((t) => plain(t).split(/[^a-z]+/).filter((w) => w && !PLACE_WORDS.has(w)))
    .filter((ws) => ws.filter((w) => w.length >= 3 && !GENERIC_WORDS.has(w)).length >= 2)
    .some((ws) => spacedName.includes(` ${ws.join(" ")}`));
  if (main && isUnrelatedCategory(main)) {
    if (namesWholeTerm) return "match";
    // A supplier of what was searched: a vendor, or a venue Google files wrongly (Megazone,
    // "Laser equipment supplier"). Listed as probable.
    // Same for a category the search names itself ("indoor playground" → "Playground"): probable,
    // never a match — "trampoline park" names "Park", and a city park is not a venue.
    return evidence.some((c) => says(plain(c))) || termNamesCategory([...userTerms, ...autoTerms], main)
      ? "other"
      : "offTopic";
  }
  if (!main && ADDRESS_NAME.test(place.name.trim())) return "offTopic";
  if (!main && ADDRESS_LIKE.test(place.name.trim())) return "other";
  if (main && BUILDING_CATEGORY.test(main)) return "other";
  return says(name) ? "match" : "other";
}

/**
 * Whether a term lists mostly places of no interest: most of the places it found first carry an
 * unrelated main category (gyms, shops, clinics…). Shanghai "健身房" (gym) ran in 572 cells for
 * gyms only. A term that names such places itself ("climbing gym", "pharmacy") is never judged so:
 * the user asked for them. Categories are Google's English ones (pages load with hl=en).
 */
export function isOffTopicTerm(term: string, categories: Array<string | null | undefined>): boolean {
  const key = plain(term);
  if (isUnrelatedCategory(key) || BLOCKED_CATEGORY.test(key)) return false;
  const mains = categories.map((c) => splitCategories(c)[0]).filter(Boolean);
  if (mains.length < OFF_TOPIC_TERM_MIN_PLACES) return false;
  const unrelated = mains.filter((c) => isUnrelatedCategory(c) || BLOCKED_CATEGORY.test(c)).length;
  return unrelated >= mains.length * OFF_TOPIC_TERM_SHARE;
}
/** Places a term must have found before it is judged, and the unrelated share that stops it. */
const OFF_TOPIC_TERM_MIN_PLACES = 60;
const OFF_TOPIC_TERM_SHARE = 0.8;

/**
 * The extra searches for one term: its dominant categories in Google's ranking, best first.
 * `places` holds the places Google listed for the term in the middle of the area.
 */
export function learnExpansions(term: string, places: RankedPlace[]): string[] {
  // A shop, an office or a service only for a term of that kind ("family entertainment center"
  // once learned "video game store"; "climbing gym" may learn "rock climbing gym").
  const usable = (c: string) => isSearchableExpansion(term, c);
  const top = places.filter((p) => splitCategories(p.category).length > 0).slice(0, TOP_RESULTS);
  if (top.length < 3) return []; // too few places to learn from

  const primaries = top.map((p) => splitCategories(p.category)[0]);
  const counts = new Map<string, number>();
  for (const c of primaries) counts.set(c, (counts.get(c) ?? 0) + 1);

  // Worth searching: a category that leads the best results and covers a good share of them,
  // and that is not already the term. Weaker ones bring noise ("video arcade" for "laser tag"
  // adds adult stores).
  const leaders = new Set(primaries.slice(0, 5));
  return [...counts.entries()]
    .filter(([c, n]) => n >= Math.max(3, top.length * 0.25) && leaders.has(c) && usable(c))
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_EXPANSIONS)
    .map(([c]) => c);
}
