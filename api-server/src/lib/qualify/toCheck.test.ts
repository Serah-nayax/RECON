import { test } from "node:test";
import assert from "node:assert/strict";
import { needsCheck } from "./toCheck.ts";

const lead = (over: Partial<Parameters<typeof needsCheck>[0]> & { url?: string }) => ({
  input: { name: "Game Paradise", url: over.url ?? "" },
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

test("old explanation without the reasons: not flagged", () => {
  assert.equal(needsCheck(lead({ icpExplanation: "Arcade with limited info." })), false);
});
