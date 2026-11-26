/**
 * Tigapo's own locations, to flag the Maps places that already use Tigapo (or used it).
 *
 * Read from the Tigapo exports (SharePoint folder, data/tigapo/ or uploaded in Settings):
 * Locations.xlsx (name, operator, test/demo/closed), Customers.xlsx (operator names) and
 * Locations*.csv (address and GPS), joined on the location ID. Until RECON reads the Tigapo DB.
 *
 * A place is flagged when it shares a name word with a location (or its operator) within
 * 150 m, or shares 2 name words within 1.5 km ("maybe": Tigapo has Mountain Mike's Santa Rosa
 * at 2280 Santa Rosa Ave, Google Maps at 1150, 1 km apart).
 * Leads without GPS (an uploaded list) are matched in the same city on name and street address.
 * A name word in common is always needed: the address alone flagged every shop of a mall
 * (they share its address and nearly its GPS point) as a Tigapo customer (Nov 18, 2026).
 * Words of the place's own address (city, street, mall) do not count either: in the Kiryat Ono
 * mall, "קרביץ קרית אונו" matched the Tigapo location "די.טי משחקים קריית אונו" on "אונו".
 * Distance alone at 40-80 m gave false hits in Santa Rosa (a 7-Eleven, an Applebee's next to Tigapo venues). It is only a flag: nothing is hidden.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";
import { deleteConfig, getConfig, setConfig } from "./configStore.js";
import { logger } from "./logger.js";

export interface TigapoMatch {
  /** The Tigapo location's name. */
  name: string;
  /** The Tigapo customer (operator) it belongs to. */
  operator: string | null;
  /** false: the location is closed or disabled in Tigapo (a former customer). */
  active: boolean;
  /** null: matched on name and city (the lead had no GPS). */
  distanceM: number | null;
  /**
   * "name": close (or same street address) and same name;
   * "maybe": same name but up to 1.5 km away (the location moved, or its address is off),
   * or same name in the same city for a lead without GPS.
   */
  how: "name" | "maybe";
}

interface TigapoPoint {
  name: string;
  operator: string | null;
  active: boolean;
  lat: number;
  lng: number;
  words: Set<string>;
  /**
   * For an operator with several locations, the words of its brand (in the names of at least 2 of
   * its locations, or in the operator's name): one of them must be shared. The other words name
   * the branch, often the city ("די.טי משחקים קריית אונו"), and matched any shop of that city.
   * null: a single location, any word counts.
   */
  brandWords: Set<string> | null;
  /** The city name, in words, to match leads that have no GPS. */
  cityWords: string[];
  /** The street address ("3125 Cleveland Ave"), for leads that have no GPS. */
  street: { number: string; words: string[] } | null;
}

const NAME_RADIUS_M = 150;
const MAYBE_RADIUS_M = 1500;
const HOW_RANK = { name: 0, maybe: 1 } as const;

/** Words too common in venue names to tell two places apart. */
const GENERIC_WORDS = new Set([
  "the", "and", "inc", "llc", "ltd", "corp", "company", "arcade", "arcades", "game", "games", "gaming",
  "fun", "center", "centre", "family", "entertainment", "pizza", "pizzeria", "bar", "grill", "restaurant",
  "bowl", "bowling", "lanes", "club", "cafe", "kids", "park", "zone", "city", "street", "mall", "shopping",
  "vending", "amusement", "amusements", "store", "shop", "west", "east", "north", "south",
  // Hebrew: bowling, mall, center
  "באולינג", "קניון", "מרכז",
]);

function nameWords(text: string): string[] {
  return text
    .replace(/^z(?=[A-Z])/, "") // disabled locations are renamed "zName"
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9֐-׿]+/g, " ")
    .split(" ")
    .filter((w) => w.length >= 3 && !GENERIC_WORDS.has(w));
}

function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const x = (lng2 - lng1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  const y = (lat2 - lat1) * rad;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

/**
 * The Tigapo team keeps the exports up to date on SharePoint ("Tigapo_Team - Tools/Tigapo data"),
 * the same files the FEC app reads. RECON reads the OneDrive-synced copy of that folder first,
 * so a new export is picked up without copying it into data/tigapo/.
 */
const SHAREPOINT_DIR = path.join(os.homedir(), "OneDrive - Nayax LTD", "Tigapo_Team - Tools", "Tigapo data");

function dataDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.TIGAPO_DATA_DIR,
    existsSync(path.join(SHAREPOINT_DIR, "Locations.xlsx")) ? SHAREPOINT_DIR : undefined,
    path.resolve(here, "../../data/tigapo"), // dist/index.mjs
    path.resolve(here, "../../../data/tigapo"), // src/lib/tigapoLocations.ts
    path.resolve(process.cwd(), "data/tigapo"),
    path.resolve(process.cwd(), "../data/tigapo"),
  ].filter((p): p is string => !!p);
  return candidates.find((p) => existsSync(p)) ?? null;
}

// ── The files: from the folder, or uploaded in Settings ──────────────────────
//
// The hosted server has no OneDrive: the team uploads the exports in Settings (IT's advice,
// Nov 26, 2026, until RECON reads the Tigapo DB). They are kept in platform_config, so every
// RECON using this database gets them. The newest set wins (folder or upload).

export const TIGAPO_FILE_KINDS = ["locations_xlsx", "customers_xlsx", "locations_csv"] as const;
export type TigapoFileKind = (typeof TIGAPO_FILE_KINDS)[number];
const UPLOAD_KEY = (kind: TigapoFileKind) => `tigapo_file:${kind}`;

interface TigapoFile {
  name: string;
  /** Last change (folder) or upload time, epoch ms. */
  at: number;
  read: () => Buffer;
}
type TigapoFiles = Partial<Record<TigapoFileKind, TigapoFile>>;

/** The kind of an export from its file name, null for any other file. */
export function tigapoFileKind(name: string): TigapoFileKind | null {
  if (/^locations.*\.xlsx$/i.test(name)) return "locations_xlsx";
  if (/^customers.*\.xlsx$/i.test(name)) return "customers_xlsx";
  if (/^locations.*\.csv$/i.test(name)) return "locations_csv";
  return null;
}

function folderFiles(dir: string): TigapoFiles {
  const files: TigapoFiles = {};
  for (const name of readdirSync(dir)) {
    const kind = tigapoFileKind(name);
    if (!kind || files[kind]) continue;
    const file = path.join(dir, name);
    files[kind] = { name, at: statSync(file).mtimeMs, read: () => readFileSync(file) };
  }
  return files;
}

export interface UploadedTigapoFile {
  name: string;
  uploadedAt: string;
  base64: string;
}

function uploadedFiles(): TigapoFiles {
  const files: TigapoFiles = {};
  for (const kind of TIGAPO_FILE_KINDS) {
    const raw = getConfig(UPLOAD_KEY(kind));
    if (!raw) continue;
    try {
      const f = JSON.parse(raw) as UploadedTigapoFile;
      files[kind] = { name: f.name, at: new Date(f.uploadedAt).getTime(), read: () => Buffer.from(f.base64, "base64") };
    } catch {
      logger.warn({ kind }, "Tigapo locations: unreadable uploaded file");
    }
  }
  return files;
}

const complete = (f: TigapoFiles) => !!f.locations_xlsx && !!f.locations_csv;
const newest = (f: TigapoFiles) => Math.max(...Object.values(f).map((x) => x.at));

/** The set in use: the newest complete one. */
function currentSource(): { source: "upload" | "folder"; dir: string | null; files: TigapoFiles } | null {
  const sets: { source: "upload" | "folder"; dir: string | null; files: TigapoFiles }[] = [];
  const up = uploadedFiles();
  if (complete(up)) sets.push({ source: "upload", dir: null, files: up });
  const dir = dataDir();
  if (dir) {
    try {
      const f = folderFiles(dir);
      if (complete(f)) sets.push({ source: "folder", dir, files: f });
    } catch (err) {
      logger.warn({ err, dir }, "Tigapo locations: could not list the folder");
    }
  }
  sets.sort((a, b) => newest(b.files) - newest(a.files));
  return sets[0] ?? null;
}

function sheetRows(data: Buffer): Record<string, unknown>[] {
  const wb = XLSX.read(data);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  // The column names are on row 1 or 2 depending on the export (some have a title line above):
  // the header is the row holding "name".
  const top = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 }).slice(0, 5);
  const header = top.findIndex((row) => row.some((cell) => String(cell).trim() === "name"));
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { range: Math.max(0, header) });
}

/**
 * The CSV export is quoted twice over and some addresses run over two lines, so each record
 * is read from its ends: "ID;" at the start, ";city;state;lat;lng;country" at the end.
 */
function csvPoints(text: string): Map<string, { lat: number; lng: number; city: string; line1: string }> {
  // The SharePoint export (Nov 26, 2026) is a plain comma CSV: locationId,line1,city,state,lat,lon,countryCode.
  if (!text.split(/\r?\n/, 1)[0].includes(";")) return plainCsvPoints(text);
  const records: string[] = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    if (/^"?\d+;/.test(line) || records.length === 0) records.push(line);
    else records[records.length - 1] += " " + line;
  }
  const points = new Map<string, { lat: number; lng: number; city: string; line1: string }>();
  for (const raw of records) {
    const rec = raw.replace(/,+\s*$/, "").replace(/^"/, "").replace(/"$/, "").replace(/""/g, '"');
    const m = rec.match(/^(\d+);(.*);([^;]*);[^;]*;(-?\d+(?:\.\d+)?);(-?\d+(?:\.\d+)?);[A-Z]{2}$/);
    if (!m) continue;
    const lat = Number(m[4]);
    const lng = Number(m[5]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;
    points.set(m[1], { lat, lng, city: m[3].replace(/"/g, ""), line1: m[2].replace(/"/g, "") });
  }
  return points;
}

/**
 * Records of a comma CSV with quoted fields, "" escapes and line breaks inside quotes (RFC 4180).
 * A quote only closes a field before a comma or a line end: Hebrew abbreviations are exported
 * unescaped ("ב"ש" for Be'er Sheva) and otherwise shifted every following row (156 of 316 read).
 */
function csvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      const next = text[i + 1];
      if (ch === '"' && next === '"') { field += '"'; i++; }
      else if (ch === '"' && (next === "," || next === "\r" || next === "\n" || next === undefined)) quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") { record.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += ch;
  }
  if (field || record.length) { record.push(field); records.push(record); }
  return records;
}

function plainCsvPoints(text: string): Map<string, { lat: number; lng: number; city: string; line1: string }> {
  const [header, ...rows] = csvRecords(text.replace(/^﻿/, ""));
  const col = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
  const [id, line1, city, lat, lng] = ["locationId", "line1", "city", "lat", "lon"].map(col);
  const points = new Map<string, { lat: number; lng: number; city: string; line1: string }>();
  if ([id, line1, city, lat, lng].some((i) => i < 0)) return points;
  for (const r of rows) {
    const la = Number(r[lat]);
    const ln = Number(r[lng]);
    if (!r[id] || !r[lat]?.trim() || !r[lng]?.trim() || !Number.isFinite(la) || !Number.isFinite(ln) || (la === 0 && ln === 0)) continue;
    points.set(r[id].trim(), { lat: la, lng: ln, city: r[city] ?? "", line1: r[line1] ?? "" });
  }
  return points;
}

let cache: { stamp: string; points: TigapoPoint[] } | null = null;
/**
 * The folder is checked at most this often: findTigapoLocations runs over every lead on each
 * poll of a running search, and synchronous disk calls per lead blocked the server (500 leads
 * = ~600 ms of file checks each time).
 */
const RECHECK_MS = 10_000;
let checkedAt = 0;

let current: { source: "upload" | "folder"; dir: string | null; files: TigapoFiles } | null = null;

/** The locations, re-read when an export changes or is uploaded (no restart needed). */
function loadPoints(): TigapoPoint[] {
  if (Date.now() - checkedAt < RECHECK_MS) return cache?.points ?? [];
  checkedAt = Date.now();
  current = currentSource();
  if (!current) {
    cache = null;
    return [];
  }
  const { source, dir, files } = current;
  const stamp = source + "|" + TIGAPO_FILE_KINDS.map((k) => `${files[k]?.name}:${files[k]?.at}`).join("|");
  if (cache?.stamp === stamp) return cache.points;

  try {
    const points = buildPoints(files);
    logger.info({ source, dir, locations: points.length, active: points.filter((p) => p.active).length }, "Tigapo locations loaded");
    cache = { stamp, points };
    return points;
  } catch (err) {
    logger.warn({ err, source, dir }, "Tigapo locations: could not read the Tigapo exports");
    cache = { stamp, points: [] };
    return [];
  }
}

function buildPoints(files: TigapoFiles): TigapoPoint[] {
  const operators = new Map<string, string>();
  if (files.customers_xlsx) {
    for (const c of sheetRows(files.customers_xlsx.read())) operators.set(String(c.id), String(c.name ?? ""));
  }
  const coords = csvPoints(files.locations_csv!.read().toString("utf8"));
  const points: TigapoPoint[] = [];
  for (const loc of sheetRows(files.locations_xlsx!.read())) {
    if (Number(loc.test) === 1 || Number(loc.demo) === 1) continue; // Tigapo's own test sites
    const at = coords.get(String(loc.ID));
    if (!at) continue;
    const name = String(loc.name ?? "").trim();
    const operator = operators.get(String(loc.customerId)) ?? null;
    const cityWords = new Set(nameWords(at.city));
    const words = new Set([...nameWords(name), ...nameWords(operator ?? "")].filter((w) => !cityWords.has(w)));
    points.push({
      name: name.replace(/^z(?=[A-Z])/, ""),
      operator,
      active: Number(loc.disabled) !== 1 && loc.currentState === "ACTIVE",
      lat: at.lat,
      lng: at.lng,
      words,
      brandWords: null,
      cityWords: [...cityWords],
      street: streetOf(at.line1),
    });
  }
  setBrandWords(points);
  return points;
}

export interface TigapoStatus {
  source: "upload" | "folder" | null;
  files: { kind: TigapoFileKind; name: string; at: string }[];
  locations: number;
  active: number;
}

export function tigapoStatus(): TigapoStatus {
  checkedAt = 0;
  const points = loadPoints();
  return {
    source: current?.source ?? null,
    files: TIGAPO_FILE_KINDS.flatMap((kind) => {
      const f = current?.files[kind];
      return f ? [{ kind, name: f.name, at: new Date(f.at).toISOString() }] : [];
    }),
    locations: points.length,
    active: points.filter((p) => p.active).length,
  };
}

/**
 * Saves uploaded exports, after checking that with the files already uploaded they give
 * locations. Throws a message for the user otherwise (nothing is saved).
 */
export async function uploadTigapoFiles(uploads: { name: string; base64: string }[]): Promise<TigapoStatus> {
  const uploadedAt = new Date().toISOString();
  const incoming: Partial<Record<TigapoFileKind, UploadedTigapoFile>> = {};
  for (const u of uploads) {
    const kind = tigapoFileKind(u.name);
    if (!kind) throw new Error(`${u.name}: not a Tigapo export (expected Locations.xlsx, Customers.xlsx or Locations*.csv)`);
    incoming[kind] = { name: u.name, uploadedAt, base64: u.base64 };
  }
  const files: TigapoFiles = uploadedFiles();
  for (const [kind, f] of Object.entries(incoming) as [TigapoFileKind, UploadedTigapoFile][]) {
    files[kind] = { name: f.name, at: Date.now(), read: () => Buffer.from(f.base64, "base64") };
  }
  if (!files.locations_xlsx) throw new Error("Locations.xlsx is missing: upload it with the CSV");
  if (!files.locations_csv) throw new Error("The Locations CSV (addresses and GPS) is missing: upload it with Locations.xlsx");
  let points: TigapoPoint[];
  try {
    points = buildPoints(files);
  } catch (err) {
    throw new Error(`The files could not be read: ${(err as Error).message}`);
  }
  if (points.length === 0) throw new Error("No Tigapo location found in these files (check that the xlsx and the CSV come from the same export)");
  for (const [kind, f] of Object.entries(incoming) as [TigapoFileKind, UploadedTigapoFile][]) {
    await setConfig(UPLOAD_KEY(kind), JSON.stringify(f), `Tigapo export: ${f.name}`, "tigapo");
  }
  return tigapoStatus();
}

/** Removes the uploaded exports (the folder, if any, is used again). */
export async function deleteTigapoUploads(): Promise<TigapoStatus> {
  for (const kind of TIGAPO_FILE_KINDS) await deleteConfig(UPLOAD_KEY(kind));
  return tigapoStatus();
}

function setBrandWords(points: TigapoPoint[]): void {
  const byOperator = new Map<string, TigapoPoint[]>();
  for (const p of points) {
    if (!p.operator) continue;
    const list = byOperator.get(p.operator) ?? [];
    list.push(p);
    byOperator.set(p.operator, list);
  }
  for (const [operator, list] of byOperator) {
    if (list.length < 2) continue;
    const count = new Map<string, number>();
    for (const p of list) for (const w of new Set(nameWords(p.name))) count.set(w, (count.get(w) ?? 0) + 1);
    const brand = new Set([...count].filter(([, n]) => n >= 2).map(([w]) => w));
    for (const w of nameWords(operator)) brand.add(w);
    for (const p of list) p.brandWords = new Set([...brand].filter((w) => p.words.has(w)));
  }
}

/** Words of the place's name shared with the location; 0 when no brand word is among them. */
function sharedWords(placeWords: string[], p: TigapoPoint): number {
  const shared = placeWords.filter((w) => p.words.has(w));
  if (p.brandWords && !shared.some((w) => p.brandWords!.has(w))) return 0;
  return shared.length;
}

interface TigapoPlace {
  name?: string;
  lat?: number;
  lng?: number;
  /** City or full address. */
  city?: string;
  /** Full address (Maps places). */
  address?: string;
}

/** A match and how good it is, to pick the best place when several claim one location. */
interface Candidate {
  match: TigapoMatch;
  point: TigapoPoint;
  shared: number;
}

/**
 * The Tigapo location of each place (or null), in the same order.
 * One location is one venue: when several places of the list match the same location (the shops
 * of a mall all carry the mall's name or address), only the best keeps it: the most name words in
 * common, then the closest. Matches are only ever made within one list (a search or a batch).
 */
export function findTigapoLocations(places: TigapoPlace[]): (TigapoMatch | null)[] {
  const points = loadPoints();
  if (points.length === 0) return places.map(() => null);
  const candidates = places.map((place) => bestCandidate(points, place));
  const winner = new Map<TigapoPoint, number>();
  candidates.forEach((c, i) => {
    if (!c) return;
    const j = winner.get(c.point);
    if (j === undefined || isBetter(c, candidates[j]!)) winner.set(c.point, i);
  });
  return candidates.map((c, i) => (c && winner.get(c.point) === i ? c.match : null));
}

function isBetter(a: Candidate, b: Candidate): boolean {
  if (HOW_RANK[a.match.how] !== HOW_RANK[b.match.how]) return HOW_RANK[a.match.how] < HOW_RANK[b.match.how];
  if (a.shared !== b.shared) return a.shared > b.shared;
  return (a.match.distanceM ?? Infinity) < (b.match.distanceM ?? Infinity);
}

function bestCandidate(points: TigapoPoint[], place: TigapoPlace): Candidate | null {
  if (place.lat == null || place.lng == null) return findByNameAndCity(points, nameWords(place.name ?? ""), place.city ?? "");
  const addressWords = new Set(nameWords(place.address ?? place.city ?? ""));
  const placeWords = nameWords(place.name ?? "").filter((w) => !addressWords.has(w));
  let best: Candidate | null = null;
  // 0.015° of latitude is over 1.5 km: skip the distance maths for far points.
  for (const p of points) {
    if (Math.abs(p.lat - place.lat) > 0.015) continue;
    const d = distanceM(place.lat, place.lng, p.lat, p.lng);
    if (d > MAYBE_RADIUS_M) continue;
    const shared = sharedWords(placeWords, p);
    const how =
      shared >= 1 && d <= NAME_RADIUS_M ? "name"
      : shared >= 2 ? "maybe"
      : null;
    if (!how) continue;
    const c: Candidate = { match: { name: p.name, operator: p.operator, active: p.active, distanceM: Math.round(d), how }, point: p, shared };
    if (!best || isBetter(c, best)) best = c;
  }
  return best;
}

/** Street types: "2280 Mendocino Ave" and "2280 Santa Rosa Ave" must not match on "ave". */
const STREET_TYPES = new Set([
  "ave", "avenue", "road", "street", "blvd", "boulevard", "drive", "lane", "way", "court", "place", "highway", "hwy",
  "suite", "ste", "unit", "rue", "route", "chemin", "allee", "rehov",
]);

/** "3125 Cleveland Ave" -> 3125 + ["cleveland", "ave"]; null without a house number. */
function streetOf(line1: string): { number: string; words: string[] } | null {
  const number = line1.match(/\d+/)?.[0];
  if (!number) return null;
  return { number, words: nameWords(line1).filter((w) => !/^\d+$/.test(w)) };
}

/**
 * A lead without GPS (an uploaded list), in the same city as a location:
 * - same street address and same name: "name";
 * - same name only (2 words, or the only word of a one-word name): "maybe".
 * The same street address without a name in common is not a match (every shop of a mall).
 * Santa Rosa has 3 Mountain Mike's: the street address tells which one it is.
 */
function findByNameAndCity(points: TigapoPoint[], placeWords: string[], address: string): Candidate | null {
  if (!address) return null;
  const addressWords = new Set(nameWords(address));
  const numbers = new Set(address.match(/\d+/g) ?? []);
  let best: (Candidate & { streetWords: number }) | null = null;
  for (const p of points) {
    if (p.cityWords.length === 0 || !p.cityWords.every((w) => addressWords.has(w))) continue;
    const own = placeWords.filter((w) => !p.cityWords.includes(w));
    const shared = sharedWords(own, p);
    // The street's own name: not the city ("Santa Rosa Ave" in Santa Rosa), not "Ave".
    const streetName = p.street?.words.filter((w) => !p.cityWords.includes(w) && !STREET_TYPES.has(w)) ?? [];
    const sameStreet = !!p.street && numbers.has(p.street.number) && streetName.some((w) => addressWords.has(w));
    const how =
      sameStreet && shared >= 1 ? "name"
      : shared >= 1 && shared >= Math.min(2, own.length) ? "maybe"
      : null;
    if (!how) continue;
    // Several "maybe" in a city (3 Mountain Mike's in Santa Rosa): the one on the lead's street.
    const streetWords = p.street?.words.filter((w) => addressWords.has(w)).length ?? 0;
    const better =
      !best || HOW_RANK[how] < HOW_RANK[best.match.how] || (how === best.match.how && streetWords > best.streetWords);
    if (better) best = { match: { name: p.name, operator: p.operator, active: p.active, distanceM: null, how }, point: p, shared, streetWords };
  }
  return best;
}
