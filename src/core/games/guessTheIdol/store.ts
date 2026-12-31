import type { Prisma } from "@prisma/client";
import { prisma } from "../../../db/client.js";
import { userIdsFor } from "../records.js";
import { participantKey, type Participant } from "../types.js";
import type { Contestant } from "../thisOrThat/pool.js";

// Kept in GameRound.data for a round somebody got: everyone who scored, in the
// order they got it. ms is how long into the round their guess came.
export interface GuessRoundData {
  scores: { userId: string; points: number; ms: number }[];
}

export interface RightGuess {
  participant: Participant;
  guess: string;
  at: Date;
  points: number;
  ms: number;
}

export interface GuessRoundRecord {
  gameId: string;
  number: number;
  startedAt: Date;
  contestant: Contestant;
  mediaId: string;
  // Everyone who scored, first to get it first. Empty when nobody did.
  right: RightGuess[];
}

// Writes one finished round: the round, who was pictured, and the guesses that
// scored. Wrong ones can't be told from ordinary chat, so they aren't kept.
export async function saveGuessRound(record: GuessRoundRecord): Promise<void> {
  const { right, contestant } = record;
  const ids = await userIdsFor(right.map((r) => r.participant));
  const scored = right.map((r) => ({ ...r, userId: ids.get(participantKey(r.participant))! }));
  const data: GuessRoundData = { scores: scored.map(({ userId, points, ms }) => ({ userId, points, ms })) };
  await prisma.$transaction(async (tx) => {
    // A file can be deleted in the portal while it's on screen. The round is
    // still worth keeping, without it.
    const media = await tx.idolMedia.findUnique({ where: { id: record.mediaId }, select: { id: true } });
    await tx.gameRound.create({
      data: {
        gameId: record.gameId,
        number: record.number,
        startedAt: record.startedAt,
        outcome: scored.length > 0 ? "WIN" : "NO_WINNER",
        ...(scored.length > 0 ? { data: data as unknown as Prisma.InputJsonValue } : {}),
        idols: {
          create: {
            slot: 1,
            idolId: contestant.idolId,
            actId: contestant.actId,
            mediaId: media?.id ?? null,
          },
        },
        votes: {
          createMany: {
            data: scored.map((s) => ({ userId: s.userId, choice: s.guess.slice(0, 100), createdAt: s.at })),
          },
        },
      },
    });
  });
}
