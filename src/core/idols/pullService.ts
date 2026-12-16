import { prisma } from "../../db/client.js";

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

// Picks a membership uniformly at random. Returns null when no idol data has
// been imported, or with withMedia, when no idol has an enabled gif yet.
// Nothing is recorded: a pull is just a fetch for now.
export async function pullRandomIdol(options: { withMedia?: boolean } = {}): Promise<IdolPull | null> {
  if (options.withMedia) return pullRandomIdolWithMedia();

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

// The same pull, limited to idol-in-act pairs with at least one enabled gif or
// clip, for the portal's test that shows the whole feature. Uniform over pairs,
// not files, so an idol with six gifs is no likelier than one with one.
async function pullRandomIdolWithMedia(): Promise<IdolPull | null> {
  const pairs = await prisma.idolMedia.findMany({
    where: { enabled: true },
    distinct: ["idolId", "actId"],
    select: { idolId: true, actId: true },
  });
  if (pairs.length === 0) return null;
  const pair = pairs[Math.floor(Math.random() * pairs.length)]!;
  // The media sync only adds files for a membership that exists.
  const membership = await prisma.actMembership.findFirst({
    where: { idolId: pair.idolId, actId: pair.actId },
    select: pullSelect,
  });
  return membership ? toPull(membership) : null;
}

// "aespa Winter" for a group or sub-unit, "SOLOIST IU" for a solo career. A
// solo act uses its own name, since that's what the solo work is released
// under and it can differ from the stage name.
export function formatPull(pull: IdolPull): string {
  return pull.actKind === "SOLO" ? `SOLOIST ${pull.actName}` : `${pull.actName} ${pull.idolStageName}`;
}
