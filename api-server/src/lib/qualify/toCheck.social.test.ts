// Tests of the social-link rule. Run: pnpm --filter @workspace/api-server test
import { test } from "node:test";
import assert from "node:assert/strict";
import { isOwnWebsite } from "./toCheck.ts";
import { needsCheck } from "./toCheck.ts";

test("social profiles, link pages and short links are not a website", () => {
  for (const url of [
    "https://vm.tiktok.com/ZMjQ9smnX/", "https://www.instagram.com/hellmouse/", "facebook.com/arcade",
    "https://m.facebook.com/x", "https://linktr.ee/bar", "https://vk.com/club1", "https://wa.me/33600000000",
    "https://t.me/arcade", "https://x.com/arcade", "https://youtu.be/abc", "https://bit.ly/3abc", "",
  ]) assert.equal(isOwnWebsite(url), false, url);
});

test("a real site is a website", () => {
  for (const url of ["https://www.arcade-paris.fr", "arcadex.com", "https://boxtiktok.com", "https://fun.example.co.uk/fr"])
    assert.equal(isOwnWebsite(url), true, url);
});

test("a play venue with only a TikTok link goes to To check", () => {
  const lead = {
    input: { name: "Hell Mouse Retro", url: "https://vm.tiktok.com/ZMjQ9smnX/", category: "Video arcade", notes: "phone +33 6 00 00 00 00" },
    status: "done", verdict: "BORDERLINE", icpExplanation: "Score from verified evidence: name and category only.",
  } as Parameters<typeof needsCheck>[0];
  assert.equal(needsCheck(lead), true);
  assert.equal(needsCheck({ ...lead, input: { ...lead.input, url: "https://hellmouse.fr" } }), false);
});
