import { prisma } from "../../../db/client.js";
import { participantKey } from "../types.js";
import { userIdsFor } from "../records.js";
import type { CastVote } from "../voteBox.js";
import type { ThisOrThatRound } from "./lineup.js";
import type { VoteChoice } from "./logic.js";
import type { Contestant } from "./pool.js";
import type { Song } from "./songPool.js";

function voteRows(roundId: string, votes: CastVote<VoteChoice>[], userIds: Map<string, string>) {
  return votes.map((v) => ({
    roundId,
    userId: userIds.get(participantKey(v.participant))!,
    choice: v.choice,
    createdAt: v.at,
  }));
}

// Writes one finished round: the round, both sides and every vote, together.
export async function saveThisOrThatRound(record: ThisOrThatRound<Contestant>): Promise<void> {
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
            idolId: side.subject.idolId,
            actId: side.subject.actId,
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
        data: voteRows(round.id, record.votes, userIds),
        // Two platform identities of one person are two users, so this only
        // guards against the impossible.
        skipDuplicates: true,
      });
    }
  });
}

// GameRound.data for a round of songs. Whose songs they were, but not which:
// song titles are looked up for each game and never stored.
export interface SongRoundData {
  sides: { actId: string; votes: number; isWinner: boolean }[];
}

// Writes one finished round of songs, and every vote in it, together.
export async function saveSongRound(record: ThisOrThatRound<Song>): Promise<void> {
  const userIds = await userIdsFor(record.votes.map((v) => v.participant));
  const data = {
    sides: record.sides.map(({ subject, votes, isWinner }) => ({ actId: subject.act.id, votes, isWinner })),
  } satisfies SongRoundData;
  await prisma.$transaction(async (tx) => {
    const round = await tx.gameRound.create({
      data: {
        gameId: record.gameId,
        number: record.number,
        startedAt: record.startedAt,
        outcome: record.outcome,
        data,
      },
      select: { id: true },
    });
    if (record.votes.length > 0) {
      await tx.gameVote.createMany({ data: voteRows(round.id, record.votes, userIds), skipDuplicates: true });
    }
  });
}
