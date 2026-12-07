// FEC sample review (Dec 7, 2026): temporary events, side venues and placeholder sites.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readAssessment, scoreAssessment } from "./aiScoring.ts";
import { isPlaceholderPage } from "./websiteCrawler.ts";

const icp = {
  name: "FEC",
  description: "Arcades and family entertainment centers running arcade machines.",
  systemPrompt: "Targets: arcades, family entertainment centers.",
  qualifySignals: ["Arcade games on site"],
  disqualifySignals: [],
  scoreBands: [],
} as any;
const content = "LEAD\n- Category: Event venue\nCRAWLED WEBSITE CONTENT\nplay arcade games all day in our game room";
const reply = (over: Record<string, unknown>) => ({
  businessType: "family entertainment center",
  temporaryEvent: false,
  icpVenueQuote: "arcades",
  icpFitEvidence: "play arcade games all day",
  icpFit: "yes",
  icpFitReason: "An arcade.",
  qualifySignals: [{ signal: "q1", evidence: "play arcade games all day", label: "arcade games", status: "met" }],
  disqualifySignals: [],
  ...over,
});
const verdict = (over: Record<string, unknown>) =>
  scoreAssessment(readAssessment(reply(over), icp, content), { hasContent: true }).verdict;

test("a real arcade stays QUALIFY", () => assert.equal(verdict({}), "QUALIFY"));
test("a temporary event is DISQUALIFY even with games", () =>
  assert.equal(verdict({ temporaryEvent: true, businessType: "Christmas village event" }), "DISQUALIFY"));
test("a cinema is at most BORDERLINE", () => assert.equal(verdict({ businessType: "cinema multiplex" }), "BORDERLINE"));
test("a party hall is at most BORDERLINE", () => assert.equal(verdict({ businessType: "salón de fiestas" }), "BORDERLINE"));
test("a cinema named as an arcade keeps its verdict", () => assert.equal(verdict({ businessType: "cinema and arcade" }), "QUALIFY"));

const page = (title: string, bodyText: string) => ({ title, bodyText, headings: [] as string[] });
test("placeholder pages", () => {
  assert.equal(isPlaceholderPage(page("Welcome to nginx!", "If you see this page, the nginx web server is successfully installed.")), true);
  assert.equal(isPlaceholderPage(page("Videojuegos", "Página de prueba")), true);
  assert.equal(isPlaceholderPage(page("Site", "Just another WordPress site. Hello world!")), true);
  assert.equal(isPlaceholderPage(page("Fun Zone", "New VR games coming soon! " + "Arcade, bowling and parties for all ages. ".repeat(40))), false);
  assert.equal(isPlaceholderPage(page("Fun Zone", "Arcade and bowling")), false);
});
