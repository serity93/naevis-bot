import type { Rarity } from "@prisma/client";

export type { Rarity };

// How a tier looks wherever it's shown: the portal, the overlay and chat.
// Lowest first, matching the Rarity enum, so array order is tier order.
export interface RarityInfo {
  key: Rarity;
  label: string; // "EPIC"
  stars: number;
  color: string; // the tier's colour on the overlay and in the portal
}

export const RARITIES: readonly RarityInfo[] = [
  { key: "COMMON", label: "COMMON", stars: 1, color: "#e9e6f0" },
  { key: "UNCOMMON", label: "UNCOMMON", stars: 2, color: "#4ade80" },
  { key: "RARE", label: "RARE", stars: 3, color: "#3b9bff" },
  { key: "EPIC", label: "EPIC", stars: 4, color: "#b46bff" },
  { key: "LEGENDARY", label: "LEGENDARY", stars: 5, color: "#ff9a2e" },
];

export const RARITY_KEYS: readonly Rarity[] = RARITIES.map((r) => r.key);

const INFO_BY_KEY = new Map(RARITIES.map((r) => [r.key, r]));

export function rarityInfo(rarity: Rarity): RarityInfo {
  return INFO_BY_KEY.get(rarity)!;
}

export function isRarity(value: unknown): value is Rarity {
  return typeof value === "string" && INFO_BY_KEY.has(value as Rarity);
}

export type RarityWeights = Record<Rarity, number>;

// Relative odds of each tier, used until an admin sets their own in the
// portal. Relative rather than percentages, so they needn't add up to 100.
export const DEFAULT_RARITY_WEIGHTS: RarityWeights = {
  COMMON: 60,
  UNCOMMON: 25,
  RARE: 10,
  EPIC: 4,
  LEGENDARY: 1,
};

// Each tier's chance of being rolled, given which tiers have at least one
// pullable file. A tier with no files can't be pulled, so its weight is shared
// out among the rest rather than wasting the roll. If every tier that has
// files is weighted 0, those tiers get even odds instead, so a redemption is
// never refunded just because of the odds. Tiers that can't come up are 0;
// all are 0 when nothing can be pulled.
export function rarityOdds(weights: RarityWeights, available: ReadonlySet<Rarity>): RarityWeights {
  const odds = { COMMON: 0, UNCOMMON: 0, RARE: 0, EPIC: 0, LEGENDARY: 0 } satisfies RarityWeights;
  const withFiles = RARITY_KEYS.filter((key) => available.has(key));
  const weighted = withFiles.filter((key) => weights[key] > 0);
  const total = weighted.reduce((sum, key) => sum + weights[key], 0);
  if (total > 0) {
    for (const key of weighted) odds[key] = weights[key] / total;
  } else {
    for (const key of withFiles) odds[key] = 1 / withFiles.length;
  }
  return odds;
}

// Rolls a tier from the odds above. Null when no tier can be pulled. random
// is injectable for tests and must return a number in [0, 1).
export function rollRarity(
  weights: RarityWeights,
  available: ReadonlySet<Rarity>,
  random: () => number = Math.random,
): Rarity | null {
  const odds = rarityOdds(weights, available);
  const usable = RARITY_KEYS.filter((key) => odds[key] > 0);
  if (usable.length === 0) return null;
  let roll = random();
  for (const key of usable) {
    roll -= odds[key];
    if (roll < 0) return key;
  }
  // Floating point can leave a sliver past the last tier.
  return usable[usable.length - 1]!;
}

// "★★★★ EPIC", for chat.
export function formatRarity(rarity: Rarity): string {
  const info = rarityInfo(rarity);
  return `${"★".repeat(info.stars)} ${info.label}`;
}

// Weights as typed into the portal's form: whole numbers from 0 to 1000, at
// least one above 0. Returns null for anything else.
export function parseRarityWeights(input: Record<string, unknown>): RarityWeights | null {
  const weights = { ...DEFAULT_RARITY_WEIGHTS };
  for (const key of RARITY_KEYS) {
    const raw = input[key];
    if (typeof raw !== "string" || raw.trim() === "") return null;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > 1000) return null;
    weights[key] = value;
  }
  return RARITY_KEYS.some((key) => weights[key] > 0) ? weights : null;
}
