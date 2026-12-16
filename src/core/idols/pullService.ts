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

// Picks a membership uniformly at random. Returns null when no idol data has
// been imported. Nothing is recorded: a pull is just a fetch for now.
export async function pullRandomIdol(): Promise<IdolPull | null> {
  const count = await prisma.actMembership.count();
  if (count === 0) return null;

  const membership = await prisma.actMembership.findFirst({
    // A stable order so the offset lands on a well-defined row.
    orderBy: { id: "asc" },
    skip: Math.floor(Math.random() * count),
    select: {
      idolId: true,
      actId: true,
      idol: { select: { stageName: true } },
      act: { select: { name: true, kind: true } },
    },
  });
  // Only possible if rows were deleted between the two queries.
  if (!membership) return null;

  return {
    idolId: membership.idolId,
    actId: membership.actId,
    idolStageName: membership.idol.stageName,
    actName: membership.act.name,
    actKind: membership.act.kind,
  };
}

// "aespa Winter" for a group or sub-unit, "SOLOIST IU" for a solo career. A
// solo act uses its own name, since that's what the solo work is released
// under and it can differ from the stage name.
export function formatPull(pull: IdolPull): string {
  return pull.actKind === "SOLO" ? `SOLOIST ${pull.actName}` : `${pull.actName} ${pull.idolStageName}`;
}
