import { prisma } from "../../db/client.js";
import { getSetting } from "../settings/settingsService.js";
import {
  DEFAULT_RARITY_WEIGHTS,
  RARITY_KEYS,
  rollRarity,
  type Rarity,
  type RarityWeights,
} from "./rarity.js";

// One gacha pull: an idol in one specific act. The pool is every membership,
// past and present, so an idol in a group, a sub-unit and a solo career is
// three separate pulls.
export interface IdolPull {
  idolId: string;
  actId: string;
  idolStageName: string;
  actName: string;
  actKind: "GROUP" | "SOLO";
}

const pullSelect = {
  idolId: true,
  actId: true,
  idol: { select: { stageName: true } },
  act: { select: { name: true, kind: true } },
} as const;

type PullRow = {
  idolId: string;
  actId: string;
  idol: { stageName: string };
  act: { name: string; kind: "GROUP" | "SOLO" };
};

function toPull(row: PullRow): IdolPull {
  return {
    idolId: row.idolId,
    actId: row.actId,
    idolStageName: row.idol.stageName,
    actName: row.act.name,
    actKind: row.act.kind,
  };
}

// Picks a membership uniformly at random, for the !idol command. Returns null
// when no idol data has been imported. Nothing is recorded: it's just a fetch.
export async function pullRandomIdol(): Promise<IdolPull | null> {
  const count = await prisma.actMembership.count();
  if (count === 0) return null;

  const membership = await prisma.actMembership.findFirst({
    // A stable order so the offset lands on a well-defined row.
    orderBy: { id: "asc" },
    skip: Math.floor(Math.random() * count),
    select: pullSelect,
  });
  // Only possible if rows were deleted between the two queries.
  return membership ? toPull(membership) : null;
}

// The tiers that have at least one enabled file, and so can be pulled.
export async function availableRarities(): Promise<Set<Rarity>> {
  const tiers = await prisma.idolMedia.groupBy({ by: ["rarity"], where: { enabled: true } });
  return new Set(tiers.map((t) => t.rarity));
}

// The odds set in the portal, or the defaults until someone sets them. A
// stored value that has stopped making sense also falls back to the defaults.
export async function getRarityWeights(): Promise<RarityWeights> {
  const stored = await getSetting("pull.rarityWeights");
  if (!stored) return DEFAULT_RARITY_WEIGHTS;
  const valid = RARITY_KEYS.every((key) => Number.isInteger(stored[key]) && stored[key] >= 0);
  return valid && RARITY_KEYS.some((key) => stored[key] > 0) ? stored : DEFAULT_RARITY_WEIGHTS;
}

export interface RarityPull {
  pull: IdolPull;
  rarity: Rarity;
}

export type RarityPullOutcome =
  | ({ status: "pulled" } & RarityPull)
  // No enabled file at all, or none in the forced tier.
  | { status: "no_media" };

// The bias pull: rolls a tier by the portal's odds (or takes forceRarity, for
// the portal's Test button), then picks an idol-in-act pair with an enabled
// file of that tier, so every pull shows one. Uniform over pairs, not files,
// so an idol with six epic gifs is no likelier than one with one.
export async function pullRandomIdolWithMedia(forceRarity?: Rarity): Promise<RarityPullOutcome> {
  const available = await availableRarities();
  const rarity = forceRarity
    ? available.has(forceRarity)
      ? forceRarity
      : null
    : rollRarity(await getRarityWeights(), available);
  if (!rarity) return { status: "no_media" };

  const pairs = await prisma.idolMedia.findMany({
    where: { enabled: true, rarity },
    distinct: ["idolId", "actId"],
    select: { idolId: true, actId: true },
  });
  // Only empty if the tier's last file was re-rated or synced away since the
  // roll.
  if (pairs.length === 0) return { status: "no_media" };
  const pair = pairs[Math.floor(Math.random() * pairs.length)]!;
  // The media sync only adds files for a membership that exists.
  const membership = await prisma.actMembership.findFirst({
    where: { idolId: pair.idolId, actId: pair.actId },
    select: pullSelect,
  });
  return membership ? { status: "pulled", pull: toPull(membership), rarity } : { status: "no_media" };
}

// "aespa Winter" for a group or sub-unit, "SOLOIST IU" for a solo career. A
// solo act uses its own name, since that's what the solo work is released
// under and it can differ from the stage name.
export function formatPull(pull: IdolPull): string {
  return pull.actKind === "SOLO" ? `SOLOIST ${pull.actName}` : `${pull.actName} ${pull.idolStageName}`;
}
