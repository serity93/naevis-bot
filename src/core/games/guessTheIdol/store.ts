import { prisma } from "../../../db/client.js";
import { userIdsFor } from "../records.js";
import { participantKey, type Participant } from "../types.js";
import type { Contestant } from "../thisOrThat/pool.js";

// Kept in GameRound.data for a round somebody won.
export interface GuessRoundData {
  points: number;
  // How long into the round the winning guess came.
  ms: number;
}

export interface GuessRoundRecord {
  gameId: string;
  number: number;
  startedAt: Date;
  contestant: Contestant;
  mediaId: string;
  win: ({ participant: Participant; guess: string; at: Date } & GuessRoundData) | null;
}

// Writes one finished round: the round, who was pictured, and the winning
// guess. Wrong guesses can't be told from ordinary chat, so they aren't kept.
export async function saveGuessRound(record: GuessRoundRecord): Promise<void> {
  const { win, contestant } = record;
  const userId = win ? (await userIdsFor([win.participant])).get(participantKey(win.participant))! : null;
  await prisma.$transaction(async (tx) => {
    // A file can be deleted in the portal while it's on screen. The round is
    // still worth keeping, without it.
    const media = await tx.idolMedia.findUnique({ where: { id: record.mediaId }, select: { id: true } });
    await tx.gameRound.create({
      data: {
        gameId: record.gameId,
        number: record.number,
        startedAt: record.startedAt,
        outcome: win ? "WIN" : "NO_WINNER",
        ...(win ? { data: { points: win.points, ms: win.ms } } : {}),
        idols: {
          create: {
            slot: 1,
            idolId: contestant.idolId,
            actId: contestant.actId,
            mediaId: media?.id ?? null,
          },
        },
        ...(win && userId
          ? { votes: { create: { userId, choice: win.guess.slice(0, 100), createdAt: win.at } } }
          : {}),
      },
    });
  });
}
