import { test } from "node:test";
import assert from "node:assert/strict";
import { needsCheck } from "./toCheck.ts";

const lead = (over: Partial<Parameters<typeof needsCheck>[0]> & { url?: string }) => ({
  input: { name: "Game Paradise", url: over.url ?? "", notes: "phone +33 1 23 45 67 89" },
  status: "done" as const,
  verdict: "DISQUALIFY" as const,
  icpExplanation: "Video arcade, website unverified. Score from verified evidence: the machines or games the ICP targets are not shown; 0 of 4 qualify signals confirmed.",
  ...over,
});

test("no website, type not confirmed: to check", () => {
  assert.equal(needsCheck(lead({})), true);
  assert.equal(needsCheck(lead({ verdict: "BORDERLINE" })), true);
});

test("a website, a Qualify, or not finished: not flagged", () => {
  assert.equal(needsCheck(lead({ url: "https://gameparadise.fr" })), false);
  assert.equal(needsCheck(lead({ verdict: "QUALIFY" })), false);
  assert.equal(needsCheck(lead({ status: "failed" as never, verdict: null })), false);
});

test("ruled out for a real reason: not flagged", () => {
  assert.equal(needsCheck(lead({ icpExplanation: "Slot hall. Score from verified evidence: not the ICP's kind of business; 0 of 4 qualify signals confirmed." })), false);
  assert.equal(needsCheck(lead({ icpExplanation: "Bar. Score from verified evidence: fits the ICP's target; disqualified: online only." })), false);
});

test("only play venues are flagged: not hotels, shops or B&Bs without a website", () => {
  const withCategory = (category: string) => lead({ input: { name: "X", url: "", category, notes: "phone +39 02 123456" } });
  assert.equal(needsCheck(withCategory("Ten Pin Bowling Alley")), true);
  assert.equal(needsCheck(withCategory("Indoor playground")), true);
  assert.equal(needsCheck(withCategory("Amusement center")), true);
  assert.equal(needsCheck(withCategory("Bar, Video arcade")), true);
  assert.equal(needsCheck(withCategory("Bed & breakfast")), false);
  assert.equal(needsCheck(withCategory("Bar, Department store")), false);
  assert.equal(needsCheck(withCategory("Hotel")), false);
  assert.equal(needsCheck(withCategory("Video game store")), false);
  assert.equal(needsCheck(withCategory("Escape room center")), false);
  assert.equal(needsCheck(withCategory("Video game store, Video arcade")), true);
});

test("no phone to call, or a betting hall: not flagged", () => {
  const named = (name: string, notes = "phone +39 02 123456") => lead({ input: { name, url: "", category: "Video arcade", notes } });
  assert.equal(needsCheck(named("Area giochi - Ortica", "")), false);
  assert.equal(needsCheck(named("Area giochi - Ortica", "Rating 4.2")), false);
  assert.equal(needsCheck(named("Punto Snai")), false);
  assert.equal(needsCheck(named("SALA VLT DI YAO")), false);
  assert.equal(needsCheck(named("Win Point & Sala Slot")), false);
  assert.equal(needsCheck(named("Fec S.r.l.")), true);
});

test("an arcade, bowling or game center stays flagged without a phone; public playgrounds never", () => {
  const place = (name: string, category: string, notes = "") => lead({ input: { name, url: "", category, notes } });
  assert.equal(needsCheck(place("Game Center", "Video arcade")), true);
  assert.equal(needsCheck(place("Bowling Gabriele", "Ten Pin Bowling Alley")), true);
  assert.equal(needsCheck(place("Laser Quest", "Laser tag center")), true);
  assert.equal(needsCheck(place("Kids Fun", "Amusement center")), false);
  assert.equal(needsCheck(place("Area Giochi - del Corno", "Amusement center", "phone +39 02 123456")), false);
});

test("old explanation without the reasons: not flagged", () => {
  assert.equal(needsCheck(lead({ icpExplanation: "Arcade with limited info." })), false);
});
