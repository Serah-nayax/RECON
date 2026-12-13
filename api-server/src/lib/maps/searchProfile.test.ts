// Tests of the off-topic term rule. Run: pnpm --filter @workspace/api-server test
import { test } from "node:test";
import assert from "node:assert/strict";
import { isOffTopicTerm, isSearchableExpansion, placeRelevance } from "./searchProfile.ts";

const many = (category: string, n: number) => Array.from({ length: n }, () => category);

test("a term listing gyms only is off-topic", () => {
  assert.equal(isOffTopicTerm("运动", [...many("Gym", 70), ...many("Fitness center", 20), ...many("Sports complex", 10)]), true);
});

test("a term listing its venues is kept", () => {
  assert.equal(isOffTopicTerm("电玩城", [...many("Video arcade", 60), ...many("Gym", 20), ...many("Shopping mall", 20)]), false);
});

test("a laser tag term with some clinics is kept", () => {
  assert.equal(isOffTopicTerm("laser tag", [...many("Laser tag center", 30), ...many("Laser hair removal service", 50)]), false);
});

test("a term naming such places itself is never stopped", () => {
  assert.equal(isOffTopicTerm("climbing gym", many("Rock climbing gym", 100)), false);
  assert.equal(isOffTopicTerm("gym", many("Gym", 100)), false);
});

test("too few places: not judged yet", () => {
  assert.equal(isOffTopicTerm("健身房", many("Gym", 30)), false);
});

test("Chinese categories: gyms and generic ones are never learned as extra terms (Shanghai)", () => {
  assert.equal(isSearchableExpansion("arcade", "健身房"), false);
  assert.equal(isSearchableExpansion("arcade", "娱乐"), false);
  assert.equal(isSearchableExpansion("arcade", "儿童娱乐中心"), true);
  assert.equal(isSearchableExpansion("arcade", "游戏厅"), true);
});

test("Korean generic categories are not searched as extra terms", () => {
  assert.equal(isSearchableExpansion("오락실", "스포츠"), false);
  assert.equal(isSearchableExpansion("arcade", "호텔"), false);
  assert.equal(isSearchableExpansion("오락실", "전자오락실"), true);
  assert.equal(isSearchableExpansion("키즈카페", "어린이 놀이시설"), true);
  assert.equal(isSearchableExpansion("arcade", "‎"), false);
});

test("Chinese categories: a gym is hidden, a trampoline park or theme park is not", () => {
  assert.equal(placeRelevance({ name: "力美健健身房", category: "健身房" }, ["arcade", "电玩城"]), "offTopic");
  assert.notEqual(placeRelevance({ name: "蹦床乐园", category: "蹦床公园" }, ["trampoline park", "蹦床公园"]), "offTopic");
  assert.notEqual(placeRelevance({ name: "欢乐谷", category: "主题公园" }, ["arcade"]), "offTopic");
});

test("a category the search names itself is listed, never hidden, and never a match", () => {
  // Google files many indoor playgrounds as plain "Playground": BOUNCE Inc was hidden (3,778 places).
  assert.equal(placeRelevance({ name: "BOUNCE Inc Frankston", category: "Playground" }, ["indoor playground"]), "other");
  assert.equal(placeRelevance({ name: "Pygora Way Playground", category: "Playground" }, [], ["indoor playground"]), "other");
  // A search that does not name the category keeps hiding public play areas.
  assert.equal(placeRelevance({ name: "Pygora Way Playground", category: "Playground" }, ["arcade"]), "offTopic");
  // "trampoline park" names "Park", but a city park is not a venue: still hidden.
  assert.equal(placeRelevance({ name: "Parco Nord Milano", category: "Park" }, ["trampoline park"]), "offTopic");
});

test("a term listing gyms filed in Chinese is off-topic (Shanghai)", () => {
  // A term the user typed for gyms (健身房) is kept: they asked for them.
  assert.equal(isOffTopicTerm("健身房", many("健身房", 100)), false);
  assert.equal(isOffTopicTerm("运动", [...many("健身房", 80), ...many("健身室", 10), ...many("娱乐", 10)]), true);
});
