import { prisma } from "../../../db/client.js";
import { participantKey } from "../types.js";
import { userIdsFor } from "../records.js";
import type { CastVote } from "../voteBox.js";
import type { RoundOutcome, VoteChoice } from "./logic.js";
import type { Contestant } from "./pool.js";

export interface ThisOrThatRoundRecord {
  gameId: string;
  number: number;
  startedAt: Date;
  outcome: RoundOutcome;
  sides: { contestant: Contestant; mediaId: string | null; votes: number; isWinner: boolean }[];
  votes: CastVote<VoteChoice>[];
}

// Writes one finished round: the round, both sides and every vote, together.
export async function saveThisOrThatRound(record: ThisOrThatRoundRecord): Promise<void> {
  const userIds = await userIdsFor(record.votes.map((v) => v.participant));
  await prisma.$transaction(async (tx) => {
    // A file can be deleted in the portal while it's on screen. The round is
    // still worth keeping, without it.
    const media = await tx.idolMedia.findMany({
      where: { id: { in: record.sides.flatMap((s) => s.mediaId ?? []) } },
      select: { id: true },
    });
    const stillThere = new Set(media.map((m) => m.id));
    const round = await tx.gameRound.create({
      data: {
        gameId: record.gameId,
        number: record.number,
        startedAt: record.startedAt,
        outcome: record.outcome,
        idols: {
          create: record.sides.map((side, i) => ({
            slot: i + 1,
            idolId: side.contestant.idolId,
            actId: side.contestant.actId,
            mediaId: side.mediaId !== null && stillThere.has(side.mediaId) ? side.mediaId : null,
            votes: side.votes,
            isWinner: side.isWinner,
          })),
        },
      },
      select: { id: true },
    });
    if (record.votes.length > 0) {
      await tx.gameVote.createMany({
        data: record.votes.map((v) => ({
          roundId: round.id,
          userId: userIds.get(participantKey(v.participant))!,
          choice: v.choice,
          createdAt: v.at,
        })),
        // Two platform identities of one person are two users, so this only
        // guards against the impossible.
        skipDuplicates: true,
      });
    }
  });
}
