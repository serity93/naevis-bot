import { test } from "node:test";
import assert from "node:assert/strict";
import type { PickedMedia } from "../../idols/mediaService.js";
import type { ThisOrThatOverlayState } from "../overlayState.js";
import type { ThisOrThatRound } from "./lineup.js";
import type { Song, SongAct } from "./songPool.js";

// The imports read the environment. None of it is used here.
for (const key of [
  "DISCORD_TOKEN",
  "DISCORD_CLIENT_ID",
  "TWITCH_CLIENT_ID",
  "TWITCH_CLIENT_SECRET",
  "TWITCH_CHANNELS",
  "DATABASE_URL",
]) {
  process.env[key] ??= "test";
}
const { actsToPlay, gatherSongs, SongPicker, songsNeeded } = await import("./songPool.js");
const { SongLineup } = await import("./songLineup.js");
const { ThisOrThatSession } = await import("./session.js");
const { songKey } = await import("../../songs/titles.js");

const picture = (id: string): PickedMedia => ({
  id,
  path: `gifs/${id}.gif`,
  mimeType: "image/gif",
  displayName: "Custom name",
});
const act = (n: number, pictures: PickedMedia[] = []): SongAct => ({
  id: `act${n}`,
  name: `Act ${n}`,
  deezerArtistId: n,
  pictures,
});
const song = (of: SongAct, title: string): Song => ({ act: of, title, key: songKey(title) });
const acts = (count: number) => Array.from({ length: count }, (_, i) => act(i + 1));

test("pictures can be required, optional or left out", () => {
  const pool = [act(1, [picture("p1")]), act(2)];
  const played = (pictures: "required" | "optional" | "none") =>
    actsToPlay(pool, pictures).map((a) => [a.id, a.pictures.length]);
  assert.deepEqual(played("required"), [["act1", 1]]);
  assert.deepEqual(played("optional"), [
    ["act1", 1],
    ["act2", 0],
  ]);
  assert.deepEqual(played("none"), [
    ["act1", 0],
    ["act2", 0],
  ]);
});

test("looks up only as many acts as a game needs", async () => {
  const asked: number[] = [];
  const { songs, failed } = await gatherSongs(acts(100), songsNeeded("normal", 5), {
    lookUp: async (id) => {
      asked.push(id);
      return ["One", "Two", "Three"];
    },
  });
  assert.equal(failed, 0);
  assert.ok(new Set(songs.map((s) => s.act.id)).size >= 10);
  // The last lookups can already be on their way when there are enough.
  assert.ok(asked.length <= 15, `${asked.length} lookups`);
});

test("passes over acts that fail or have no songs", async () => {
  const { songs, failed } = await gatherSongs(acts(9), 3, {
    lookUp: async (id) => {
      if (id % 3 === 0) throw new Error("down");
      return id % 3 === 1 ? [] : ["Song"];
    },
  });
  assert.deepEqual([...new Set(songs.map((s) => s.act.deezerArtistId % 3))], [2]);
  assert.equal(songs.length, 3);
  assert.ok(failed <= 3);
});

test("gives up at the deadline when nothing answers", async () => {
  // AbortSignal.timeout alone doesn't keep the process running.
  const alive = setInterval(() => {}, 1000);
  try {
    const { songs, failed } = await gatherSongs(acts(100), 10, {
      deadlineMs: 30,
      lookUp: (_id, signal) =>
        new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("late")))),
    });
    assert.equal(songs.length, 0);
    assert.equal(failed, 5);
  } finally {
    clearInterval(alive);
  }
});

test("draws from every act before one comes up again, and no song twice", () => {
  const [a, b, c] = acts(3) as [SongAct, SongAct, SongAct];
  const songs = [..."123456".split("").map((n) => song(a, `A${n}`)), song(b, "B"), song(c, "C")];
  const picker = new SongPicker(songs);
  const drawn = songs.map(() => picker.next()!);
  assert.deepEqual(new Set(drawn.slice(0, 3).map((s) => s.act.id)), new Set(["act1", "act2", "act3"]));
  assert.equal(new Set(drawn).size, songs.length);
  assert.ok(picker.next(), "starts over once they've all been");
});

test("a song never faces itself, even listed under two acts", () => {
  const [a, b] = acts(2) as [SongAct, SongAct];
  const mine = song(a, "Like Magic");
  const theirs = song(b, "LIKE MAGIC (feat. Act 1)");
  assert.equal(new SongPicker([mine, theirs]).next(mine), null);
  const other = song(b, "Other");
  for (let i = 0; i < 20; i++) assert.equal(new SongPicker([mine, theirs, other]).next(mine), other);
});

test("plays a game of songs and saves whose they were", async () => {
  const shown: ThisOrThatOverlayState[] = [];
  const said: string[] = [];
  const saved: ThisOrThatRound<Song>[] = [];
  const pool = [song(act(1, [picture("p1")]), "First"), song(act(2), "Second")];
  const session = new ThisOrThatSession({
    gameId: "g",
    config: {
      mode: "elimination",
      rounds: 1,
      roundSeconds: 0.05,
      pauseSeconds: 0.01,
      hidePercentages: false,
      actIds: [],
    },
    lineup: new SongLineup(pool, { saveRound: async (round) => void saved.push(round) }),
    announcer: { say: async (text) => void said.push(text) },
    screen: {
      show: (state) => {
        if (state?.kind !== "thisOrThat") return;
        shown.push(state);
        if (state.phase !== "voting") return;
        const side = state.cards!.findIndex((c) => c.name === "First") + 1;
        setImmediate(() =>
          session.handleMessage({ platform: "twitch", externalId: "a", displayName: "a" }, String(side)),
        );
      },
      votes: () => {},
    },
    signal: new AbortController().signal,
    startedByLogin: "admin",
    timing: { introMs: 1, graceMs: 20, tiebreakMs: 1, gameOverMs: 1, stoppedMs: 1, votesEveryMs: 5 },
  });
  await session.run();

  const cards = shown.find((s) => s.phase === "voting")!.cards!;
  const first = cards.find((c) => c.name === "First")!;
  // The act and title, whatever the picture's own custom name.
  assert.equal(first.act, "Act 1");
  assert.equal(first.mediaUrl, "/media/gifs/p1.gif");
  assert.equal(cards.find((c) => c.name === "Second")!.mediaUrl, null);
  assert.equal(shown[0]!.subtitle, "SONGS · ELIMINATION");
  assert.match(said[0]!, /^This or That: Songs \(Elimination\) is starting/);
  assert.equal(said.at(-1), "Game over! The champion is Act 1 - First!");
  assert.equal(saved[0]!.sides.find((s) => s.isWinner)!.subject.act.id, "act1");
});
