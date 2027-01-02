import type { Prisma } from "@prisma/client";
import { prisma } from "../../../db/client.js";
import type { GuessRoundData, RightGuess } from "../guessTheIdol/store.js";
import { userIdsFor } from "../records.js";
import { participantKey } from "../types.js";

// Kept in GameRound.data. Here rather than in GameRoundIdol, since a group's
// name has no idol and an idol's has no one act. scores is as in Guess the
// Idol, with at most one.
export interface ScrambleRoundData extends GuessRoundData {
  answer: string;
  scrambled: string;
  idolId: string | null;
  // The act in the name, or null for an idol's name alone.
  actId: string | null;
}

export interface ScrambleRoundRecord {
  gameId: string;
  number: number;
  startedAt: Date;
  answer: string;
  scrambled: string;
  idolId: string | null;
  actId: string | null;
  winner: RightGuess | null;
}

// Writes one finished round: what was scrambled, and the guess that won.
export async function saveScrambleRound(record: ScrambleRoundRecord): Promise<void> {
  const { winner, answer, scrambled, idolId, actId } = record;
  const userId = winner && (await userIdsFor([winner.participant])).get(participantKey(winner.participant))!;
  const data: ScrambleRoundData = {
    answer,
    scrambled,
    idolId,
    actId,
    scores: winner ? [{ userId: userId!, points: winner.points, ms: winner.ms }] : [],
  };
  await prisma.gameRound.create({
    data: {
      gameId: record.gameId,
      number: record.number,
      startedAt: record.startedAt,
      outcome: winner ? "WIN" : "NO_WINNER",
      data: data as unknown as Prisma.InputJsonValue,
      ...(winner
        ? { votes: { create: { userId: userId!, choice: winner.guess.slice(0, 100), createdAt: winner.at } } }
        : {}),
    },
  });
}
