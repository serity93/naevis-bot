import { prisma } from "../../../db/client.js";
import { logger } from "../../../logger.js";
import type { PickedMedia } from "../../idols/mediaService.js";
import { topSongs } from "../../songs/deezer.js";
import { songKey } from "../../songs/titles.js";
import type { SongsConfig, ThisOrThatMode } from "./config.js";

// An act whose songs can be looked up.
export interface SongAct {
  id: string;
  name: string;
  deezerArtistId: number;
  // What its songs can be shown with.
  pictures: PickedMedia[];
}

export interface Song {
  act: SongAct;
  title: string;
  // The same for one song however it's listed, so a collaboration that two
  // acts both have can't face itself.
  key: string;
}

// Only an act's best known songs come up.
const SONGS_PER_ACT = 25;
// Enough acts for variety. Deezer allows about 50 requests in 5 seconds, and
// each act takes one.
const ACTS_PER_GAME = 30;
const PARALLEL_LOOKUPS = 5;
// How long starting a game may wait for songs in all.
const LOOKUP_DEADLINE_MS = 15_000;

// Every act with a Deezer artist ID, limited to actIds when it isn't empty.
// Its pictures are its own images and clips or, when it has none, those of its
// members in their other acts: a soloist's from their group, say.
export async function loadSongActs(actIds: string[] = []): Promise<SongAct[]> {
  const [acts, media] = await Promise.all([
    prisma.act.findMany({
      where: { deezerArtistId: { not: null }, ...(actIds.length > 0 ? { id: { in: actIds } } : {}) },
      select: { id: true, name: true, deezerArtistId: true, memberships: { select: { idolId: true } } },
      orderBy: { name: "asc" },
    }),
    prisma.idolMedia.findMany({
      where: { enabled: true },
      select: { id: true, path: true, mimeType: true, displayName: true, idolId: true, actId: true },
    }),
  ]);
  return acts.map((act) => {
    const members = new Set(act.memberships.map((m) => m.idolId));
    const own = media.filter((m) => m.actId === act.id);
    const files = own.length > 0 ? own : media.filter((m) => members.has(m.idolId));
    return {
      id: act.id,
      name: act.name,
      deezerArtistId: act.deezerArtistId!,
      pictures: files.map(({ id, path, mimeType, displayName }) => ({ id, path, mimeType, displayName })),
    };
  });
}

// The acts a game can draw from, with only the pictures it should show.
export function actsToPlay(acts: readonly SongAct[], pictures: SongsConfig["pictures"]): SongAct[] {
  if (pictures === "none") return acts.map((act) => ({ ...act, pictures: [] }));
  return acts.filter((act) => pictures === "optional" || act.pictures.length > 0);
}

// How many songs a game can get through: two a round in normal mode, one new
// challenger a round in elimination.
export function songsNeeded(mode: ThisOrThatMode, rounds: number): number {
  return mode === "normal" ? rounds * 2 : rounds + 1;
}

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}

interface GatherOptions {
  rng?: () => number;
  lookUp?: (artistId: number, signal: AbortSignal) => Promise<string[]>;
  deadlineMs?: number;
}

// Looks up songs by random acts until there are enough for a game, from
// enough different acts. An act that can't be looked up, or has no songs, is
// passed over for another. May come back with fewer than needed, and then
// some are played twice.
export async function gatherSongs(
  acts: readonly SongAct[],
  needed: number,
  options: GatherOptions = {},
): Promise<{ songs: Song[]; failed: number }> {
  const { rng = Math.random, lookUp = topSongs, deadlineMs = LOOKUP_DEADLINE_MS } = options;
  const deadline = AbortSignal.timeout(deadlineMs);
  const queue = shuffled(acts, rng);
  const songs: Song[] = [];
  let found = 0;
  let failed = 0;

  const lookUpActs = async () => {
    while (queue.length > 0 && !deadline.aborted) {
      if (found >= Math.min(needed, ACTS_PER_GAME) && songs.length >= needed) return;
      const act = queue.shift()!;
      try {
        const titles = (await lookUp(act.deezerArtistId, deadline)).slice(0, SONGS_PER_ACT);
        if (titles.length === 0) continue;
        found++;
        songs.push(...titles.map((title) => ({ act, title, key: songKey(title) })));
      } catch (err) {
        failed++;
        logger.debug({ err, act: act.name }, "Couldn't look up an act's songs");
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_LOOKUPS }, lookUpActs));
  return { songs, failed };
}

// Draws songs for a game. Each draw is a random act out of those that have
// come up least, then a random song of theirs, so an act with a long list is
// no likelier to come up than one with a single song. No song is drawn twice
// until every one has been.
export class SongPicker {
  private readonly turns = new Map<string, number>();
  private readonly used = new Set<Song>();

  constructor(
    private readonly songs: readonly Song[],
    private readonly rng: () => number = Math.random,
  ) {}

  // Null when nothing but the opponent itself is left to draw, which only
  // happens with fewer than two songs.
  next(opponent: Song | null = null): Song | null {
    const allowed = this.songs.filter((s) => s.key !== opponent?.key);
    if (allowed.length === 0) return null;
    let fresh = allowed.filter((s) => !this.used.has(s));
    if (fresh.length === 0) {
      for (const song of allowed) this.used.delete(song);
      fresh = allowed;
    }
    const turnsOf = (s: Song) => this.turns.get(s.act.id) ?? 0;
    const fewest = Math.min(...fresh.map(turnsOf));
    const actIds = [...new Set(fresh.filter((s) => turnsOf(s) === fewest).map((s) => s.act.id))];
    const actId = this.pick(actIds);
    const song = this.pick(fresh.filter((s) => s.act.id === actId));
    this.turns.set(actId, fewest + 1);
    this.used.add(song);
    return song;
  }

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.rng() * items.length)]!;
  }
}
