// Where a venue is: its country and its town, read from the lead fields and its Google Maps address.

const COUNTRY_ALIASES: Record<string, string> = {
  uk: "United Kingdom",
  gb: "United Kingdom",
  "great britain": "United Kingdom",
  england: "United Kingdom",
  scotland: "United Kingdom",
  wales: "United Kingdom",
  london: "United Kingdom",
  us: "United States",
  usa: "United States",
  "united states of america": "United States",
  fr: "France",
  paris: "France",
  il: "Israel",
  jerusalem: "Israel",
  "tel aviv": "Israel",
  "ישראל": "Israel",
  de: "Germany",
  deutschland: "Germany",
  allemagne: "Germany",
  es: "Spain",
  españa: "Spain",
  it: "Italy",
  italia: "Italy",
  au: "Australia",
  ca: "Canada",
  jp: "Japan",
  dk: "Denmark",
};

// The countries RECON names (any other is "Other"). FEC reads this list from GET /api/countries:
// a country added here gets FEC's "Open in RECON" button by itself.
export const KNOWN_COUNTRIES = new Set([
  "United Kingdom", "United States", "France", "Israel", "Germany", "Spain", "Italy", "Australia",
  "Canada", "Japan", "Denmark", "Netherlands", "Belgium", "Switzerland", "Austria", "Portugal",
  "Ireland", "Sweden", "Norway", "Finland", "Poland", "Mexico", "Brazil", "United Arab Emirates",
]);

function normalizeCountry(value: string | undefined | null): string | null {
  if (!value) return null;
  const v = value.trim().replace(/^\d[\d\s-]*/, "").trim();
  if (!v) return null;
  const alias = COUNTRY_ALIASES[v.toLowerCase()];
  if (alias) return alias;
  const titled = v.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
  return KNOWN_COUNTRIES.has(titled) ? titled : null;
}

/** The lead's country, else the last part of its address ("…, Santa Rosa, CA 95401, United States"). */
export function countryOf(input: { country?: string; city?: string }): string {
  const fromField = normalizeCountry(input.country);
  if (fromField) return fromField;
  const address = input.city ?? "";
  const tail = address.split(",").pop() ?? "";
  const fromTail = normalizeCountry(tail);
  if (fromTail) return fromTail;
  // A local address has no country: "28 Rue Jean Jaurès, 92800 Puteaux", "Hauptstraße 5, 10115 Berlin".
  if (/[֐-׿]/.test(address) || /\bjerusalem\b/i.test(tail) || /\b\d{7}\s*$/.test(tail)) return "Israel";
  if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\s*$/.test(tail)) return "United Kingdom";
  if (/^\s*\d{5}\s+\p{L}/u.test(tail)) {
    if (/(stra(ss|ß)e|str\.|platz|weg|allee)\b/i.test(address)) return "Germany";
    if (/\b(rue|bd|boulevard|av|avenue|allée|all|chemin|quai|place|pl|parv|route|impasse|zone|zac|centre commercial)\b/i.test(address)) return "France";
  }
  return "Other";
}

/**
 * The town of an address, read from its end, without postcode, state code or country:
 * "36 Rue du Plat, 69002 Lyon, France" → "Lyon", "600 Santa Rosa Plaza, Santa Rosa, CA 95401, United States"
 * → "Santa Rosa", "Via Roma 1, 20121 Milano MI, Italy" → "Milano". "Unknown" when none is left.
 */
export function cityOf(address: string | undefined | null): string {
  const parts = (address ?? "").split(",").map((p) => p.trim()).filter(Boolean)
    // "Metropolitan City of Milan", "Provincia di Roma": the area around the town, not the town.
    .filter((p) => !/^(metropolitan city of|province of|provincia di|città metropolitana di)\b/i.test(p));
  // The country at the end, unless it is a town ("…, Jerusalem" also says the country).
  const last = parts[parts.length - 1];
  if (last && normalizeCountry(last) && !TOWN_ALIASES.has(last.replace(/^\d[\d\s-]*/, "").trim().toLowerCase())) parts.pop();
  for (let i = parts.length - 1; i >= 0; i--) {
    let words = parts[i]!.split(/\s+/);
    const hadCode = words.some((w) => /\d/.test(w));
    // The first part is the street when there is one: "36 Rue du Plat, …", "Rue des Estrées, …",
    // "Via SS 35 dei Giovi"; alone, "20135 Milan" and "St Helens" are towns.
    const street = STREET.test(parts[0]!);
    if (i === 0 && (parts.length > 1 ? hadCode || street : hadCode && street)) break;
    words = words.filter((w) => !/\d/.test(w));
    // Next to a postcode: "CA 95401", "Milano MI", "1012 AB Amsterdam".
    if (hadCode) words = words.filter((w) => !/^[A-Z]{1,3}$/.test(w));
    const town = words.join(" ").trim();
    // Alone: a state ("CA", "NSW") or nothing.
    if (!town || /^[A-Z]{2,3}$/.test(town)) continue;
    return townName(town);
  }
  return "Unknown";
}

/** Country aliases that are towns (see COUNTRY_ALIASES). */
const TOWN_ALIASES = new Set(["london", "paris", "jerusalem", "tel aviv"]);
const STREET = /\b(rue|bd|boulevard|av|avenue|allée|chemin|quai|impasse|route|via|viale|piazza|corso|largo|calle|carrer|avenida|plaza|st|street|rd|road|ave|lane|ln|dr|drive|way|blvd|strasse|straße|str|platz|weg|rehov|derech)\b\.?/i;

/** The same town under its local and English names, as Google writes both ("Milano", "Milan"). */
const TOWN_NAMES: Record<string, string> = {
  milano: "Milan", roma: "Rome", napoli: "Naples", torino: "Turin", firenze: "Florence", venezia: "Venice",
  münchen: "Munich", köln: "Cologne", wien: "Vienna", københavn: "Copenhagen", lisboa: "Lisbon",
  "ciudad de méxico": "Mexico City", cdmx: "Mexico City", "tel aviv": "Tel Aviv-Yafo", "tel aviv-yafo": "Tel Aviv-Yafo",
};

function townName(town: string): string {
  const named = TOWN_NAMES[town.toLowerCase()];
  if (named) return named;
  // "cardiff" → "Cardiff"
  return town === town.toLowerCase() ? town.replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase()) : town;
}

