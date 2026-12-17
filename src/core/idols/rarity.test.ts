import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RARITY_WEIGHTS,
  formatRarity,
  parseRarityWeights,
  rarityOdds,
  rollRarity,
  RARITY_KEYS,
  type Rarity,
  type RarityWeights,
} from "./rarity.js";

const ALL = new Set<Rarity>(RARITY_KEYS);

test("odds follow the weights when every tier has files", () => {
  const odds = rarityOdds(DEFAULT_RARITY_WEIGHTS, ALL);
  assert.equal(odds.COMMON, 0.6);
  assert.equal(odds.LEGENDARY, 0.01);
  const total = RARITY_KEYS.reduce((sum, key) => sum + odds[key], 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
});

test("a tier with no files is skipped and its weight shared out", () => {
  const odds = rarityOdds(DEFAULT_RARITY_WEIGHTS, new Set<Rarity>(["COMMON", "EPIC"]));
  assert.equal(odds.UNCOMMON, 0);
  assert.equal(odds.LEGENDARY, 0);
  assert.equal(odds.COMMON, 60 / 64);
  assert.equal(odds.EPIC, 4 / 64);
});

test("a tier weighted 0 is never rolled, even with files", () => {
  const weights: RarityWeights = { ...DEFAULT_RARITY_WEIGHTS, COMMON: 0 };
  for (const r of [0, 0.3, 0.999999]) {
    assert.notEqual(
      rollRarity(weights, ALL, () => r),
      "COMMON",
    );
  }
});

test("only common files means every pull is common", () => {
  const onlyCommon = new Set<Rarity>(["COMMON"]);
  for (const r of [0, 0.5, 0.999999]) {
    assert.equal(
      rollRarity(DEFAULT_RARITY_WEIGHTS, onlyCommon, () => r),
      "COMMON",
    );
  }
});

test("rolls land in the tier their slice of [0, 1) covers", () => {
  const roll = (r: number) => rollRarity(DEFAULT_RARITY_WEIGHTS, ALL, () => r);
  assert.equal(roll(0), "COMMON");
  assert.equal(roll(0.5999), "COMMON");
  assert.equal(roll(0.7), "UNCOMMON");
  assert.equal(roll(0.9), "RARE");
  assert.equal(roll(0.97), "EPIC");
  assert.equal(roll(0.995), "LEGENDARY");
  assert.equal(roll(0.9999999999), "LEGENDARY");
});

test("no files at all gives null", () => {
  assert.equal(rollRarity(DEFAULT_RARITY_WEIGHTS, new Set()), null);
});

test("files only in tiers weighted 0 get even odds rather than no pull", () => {
  const weights: RarityWeights = { COMMON: 0, UNCOMMON: 0, RARE: 0, EPIC: 0, LEGENDARY: 10 };
  const odds = rarityOdds(weights, new Set<Rarity>(["COMMON", "RARE"]));
  assert.equal(odds.COMMON, 0.5);
  assert.equal(odds.RARE, 0.5);
  assert.equal(odds.LEGENDARY, 0);
});

test("chat format shows stars then the label", () => {
  assert.equal(formatRarity("COMMON"), "★ COMMON");
  assert.equal(formatRarity("EPIC"), "★★★★ EPIC");
});

test("portal weights must be whole numbers with at least one above 0", () => {
  const form = { COMMON: "50", UNCOMMON: "30", RARE: "15", EPIC: "4", LEGENDARY: "1" };
  assert.deepEqual(parseRarityWeights(form), { COMMON: 50, UNCOMMON: 30, RARE: 15, EPIC: 4, LEGENDARY: 1 });
  assert.equal(parseRarityWeights({ ...form, RARE: "1.5" }), null);
  assert.equal(parseRarityWeights({ ...form, RARE: "-1" }), null);
  assert.equal(parseRarityWeights({ ...form, RARE: "" }), null);
  assert.equal(
    parseRarityWeights({ COMMON: "0", UNCOMMON: "0", RARE: "0", EPIC: "0", LEGENDARY: "0" }),
    null,
  );
});
