import type { GameKind, GameStatus, Prisma } from "@prisma/client";
import { prisma } from "../../db/client.js";
import { toDbPlatform } from "../platform.js";
import { recordUserSeen } from "../users/userService.js";
import { participantKey, type Participant } from "./types.js";

// The database side of games that every game shares: the Game row's life, and
// turning the people who voted into User ids.

export async function createGameRecord(input: {
  kind: GameKind;
  venue: string;
  config: unknown;
  startedByLogin: string;
}): Promise<string> {
  const game = await prisma.game.create({
    data: {
      kind: input.kind,
      venue: input.venue,
      config: input.config as Prisma.InputJsonValue,
      startedByLogin: input.startedByLogin,
    },
    select: { id: true },
  });
  return game.id;
}

export async function finishGameRecord(
  gameId: string,
  status: Exclude<GameStatus, "RUNNING">,
): Promise<void> {
  await prisma.game.update({ where: { id: gameId }, data: { status, endedAt: new Date() } });
}

// A game still RUNNING at startup was cut off by the bot stopping.
export async function abortInterruptedGames(): Promise<number> {
  const { count } = await prisma.game.updateMany({
    where: { status: "RUNNING" },
    data: { status: "ABORTED", endedAt: new Date() },
  });
  return count;
}

// User ids for everyone who took part, keyed by participantKey. One query per
// platform for those already known; anyone new gets a row, which is rare,
// since chatting already records them.
export async function userIdsFor(participants: Participant[]): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  const byPlatform = new Map<Participant["platform"], Participant[]>();
  for (const p of participants) {
    const list = byPlatform.get(p.platform) ?? [];
    list.push(p);
    byPlatform.set(p.platform, list);
  }
  for (const [platform, list] of byPlatform) {
    const rows = await prisma.user.findMany({
      where: { platform: toDbPlatform(platform), externalId: { in: list.map((p) => p.externalId) } },
      select: { id: true, externalId: true },
    });
    const known = new Map(rows.map((r) => [r.externalId, r.id]));
    for (const p of list) {
      const id =
        known.get(p.externalId) ??
        (await recordUserSeen(toDbPlatform(platform), p.externalId, p.displayName)).id;
      ids.set(participantKey(p), id);
    }
  }
  return ids;
}
