import { test } from "node:test";
import assert from "node:assert/strict";
import type { GameOverlayState, GuessTheIdolOverlayState } from "../overlayState.js";
import type { Picture } from "./pool.js";
import type { GuessRoundRecord } from "./store.js";

// The session's imports read the environment. None of it is used here.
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
const { GuessTheIdolSession } = await import("./session.js");
const { PicturePicker } = await import("./pool.js");

const picture = (idol: string, file: string, act = "Group"): Picture => ({
  mediaId: file,
  path: `gifs/${act}/${idol}/${file}.gif`,
  mimeType: "image/gif",
  contestant: { idolId: idol, actId: act, stageName: idol, actName: act, actKind: "GROUP" },
  names: { idol: [idol], act: { kind: "GROUP", names: [act] }, groups: [act, "Other"] },
});

const viewer = (name: string) => ({
  platform: "twitch" as const,
  externalId: name,
  displayName: name,
});

interface Options {
  rounds?: number;
  requireAct?: boolean;
  scoring?: "first" | "everyone";
  stillThere?: (id: string) => Promise<boolean>;
  pictures?: Picture[];
  onShow: (state: GuessTheIdolOverlayState, session: InstanceType<typeof GuessTheIdolSession>) => void;
}

async function play(options: Options) {
  const shown: GuessTheIdolOverlayState[] = [];
  const said: string[] = [];
  const saved: GuessRoundRecord[] = [];
  const controller = new AbortController();
  const session = new GuessTheIdolSession({
    gameId: "g",
    config: {
      rounds: options.rounds ?? 1,
      roundSeconds: 0.09,
      pauseSeconds: 0.01,
      media: "any",
      scoring: options.scoring ?? "first",
      requireAct: options.requireAct ?? false,
      actIds: [],
    },
    pictures: options.pictures ?? [picture("Karina", "k1")],
    announcer: { say: async (text) => void said.push(text) },
    screen: {
      show: (state: GameOverlayState | null) => {
        if (state?.kind !== "guessTheIdol") return;
        shown.push(state);
        // After the session has finished moving to this phase.
        setImmediate(() => options.onShow(state, session));
      },
      votes: () => {},
    },
    signal: controller.signal,
    startedByLogin: "admin",
    saveRound: async (record) => void saved.push(record),
    stillThere: options.stillThere ?? (async () => true),
    timing: { introMs: 1, graceMs: 30, gameOverMs: 1, stoppedMs: 1 },
  });
  await session.run();
  return {
    shown,
    said,
    saved,
    phases: shown.map((s) => (s.phase === "guessing" ? `zoom${s.zoom}` : s.phase)),
  };
}

test("a round nobody wins goes through every zoom and the grace period", async () => {
  const { phases, shown, saved } = await play({ onShow: () => {} });
  assert.deepEqual(phases, ["intro", "zoom0", "zoom1", "zoom2", "timesup", "result", "gameover"]);
  assert.deepEqual(
    shown.filter((s) => s.phase === "guessing").map((s) => [s.picture!.scale, s.points]),
    [
      [4, 3],
      [2, 2],
      [1, 1],
    ],
  );
  const result = shown.find((s) => s.phase === "result")!;
  assert.equal(result.winner, null);
  assert.deepEqual(result.answer, { act: "Group", name: "Karina" });
  // Nothing before the result names them.
  assert.ok(shown.slice(0, 5).every((s) => s.answer === null && s.winner === null));
  assert.deepEqual(saved[0]!.right, []);
  assert.deepEqual(shown.at(-1)!.leaderboard, { top: [], more: 0 });
});

test("the first right guess ends the round, worth that zoom's points", async () => {
  const { phases, shown, saved } = await play({
    onShow: (s, session) => {
      if (s.phase !== "guessing" || s.zoom !== 1) return;
      assert.equal(session.handleMessage(viewer("wrong"), "winter"), false);
      assert.equal(session.handleMessage(viewer("first"), "karina!"), true);
      // Taken, so it goes no further, but too late.
      assert.equal(session.handleMessage(viewer("second"), "karina"), true);
    },
  });
  assert.deepEqual(phases, ["intro", "zoom0", "zoom1", "result", "gameover"]);
  assert.deepEqual(shown.find((s) => s.phase === "result")!.winner, { name: "first", points: 2 });
  assert.deepEqual(
    saved[0]!.right.map((r) => r.guess),
    ["karina!"],
  );
  assert.ok(shown.every((s) => s.guessed === null));
  assert.deepEqual(shown.at(-1)!.leaderboard!.top, [{ place: 1, name: "first", points: 2, wins: 1 }]);
});

test("a guess in the grace period counts, one after it doesn't", async () => {
  const late = await play({
    onShow: (s, session) => void (s.phase === "timesup" && session.handleMessage(viewer("late"), "karina")),
  });
  assert.equal(late.shown.find((s) => s.phase === "result")!.winner?.points, 1);
  const tooLate = await play({
    onShow: (s, session) => void (s.phase === "result" && session.handleMessage(viewer("x"), "karina")),
  });
  assert.equal(tooLate.shown.at(-1)!.leaderboard!.top.length, 0);
});

test("hard mode needs the picture's own act", async () => {
  const { shown } = await play({
    requireAct: true,
    onShow: (s, session) => {
      if (s.phase !== "guessing") return;
      if (s.zoom === 0) {
        assert.equal(session.handleMessage(viewer("a"), "karina"), false);
        assert.equal(session.handleMessage(viewer("b"), "other karina"), false);
      }
      if (s.zoom === 1) session.handleMessage(viewer("c"), "group karina");
    },
  });
  assert.deepEqual(shown.find((s) => s.phase === "result")!.winner, { name: "c", points: 2 });
});

test("when everyone can score, the round runs on and names go up as they come", async () => {
  const once = new Set<string>();
  const { phases, shown, said, saved } = await play({
    scoring: "everyone",
    onShow: (s, session) => {
      const guess = (name: string, text = "karina") => {
        if (once.has(name)) return;
        once.add(name);
        assert.equal(session.handleMessage(viewer(name), text), true);
      };
      if (s.phase === "guessing" && s.zoom === 0) {
        guess("a");
        guess("b");
        // Already scored: taken, but no second go.
        assert.equal(session.handleMessage(viewer("a"), "karina"), true);
      }
      if (s.phase === "guessing" && s.zoom === 1) guess("c");
      if (s.phase === "timesup") guess("d");
      if (s.phase === "result") guess("late");
    },
  });
  // Every zoom, with an extra snapshot for each name.
  assert.deepEqual(
    phases.filter((p, i) => p !== phases[i - 1]),
    ["intro", "zoom0", "zoom1", "zoom2", "timesup", "result", "gameover"],
  );
  const zoom0 = shown.filter((s) => s.phase === "guessing" && s.zoom === 0);
  assert.deepEqual(
    zoom0.map((s) => [s.points, s.guessed!.players.map((p) => p.name)]),
    [
      [5, []],
      [4, ["a"]],
      [4, ["a", "b"]],
    ],
  );
  // The names show, but not the answer.
  assert.ok(shown.every((s) => s.phase === "result" || (s.answer === null && s.winner === null)));
  const result = shown.find((s) => s.phase === "result")!;
  assert.deepEqual(result.winner, { name: "a", points: 5 });
  assert.deepEqual(result.guessed, {
    count: 4,
    players: [
      { name: "a", points: 5 },
      { name: "d", points: 1 },
      { name: "c", points: 2 },
      { name: "b", points: 4 },
    ],
  });
  assert.deepEqual(
    saved[0]!.right.map((r) => [r.participant.displayName, r.points]),
    [
      ["a", 5],
      ["b", 4],
      ["c", 2],
      ["d", 1],
    ],
  );
  assert.deepEqual(
    shown.at(-1)!.leaderboard!.top.map((p) => [p.name, p.points]),
    [
      ["a", 5],
      ["b", 4],
      ["c", 2],
      ["d", 1],
    ],
  );
  // Chat hears the start, the round and its result, but nothing in between.
  assert.equal(said.length, 4);
  assert.match(said[2]!, /^a got round 1 first for 5 points! .* 3 more got it too!$/);
});

test("the box of names keeps the first and the newest when it's full", async () => {
  const { shown } = await play({
    scoring: "everyone",
    onShow: (s, session) => {
      if (s.phase !== "guessing" || s.guessed!.count > 0) return;
      for (let i = 1; i <= 14; i++) session.handleMessage(viewer(`v${i}`), "karina");
    },
  });
  const { count, players } = shown.find((s) => s.phase === "result")!.guessed!;
  assert.equal(count, 14);
  assert.deepEqual(
    players.map((p) => p.name),
    ["v1", "v14", "v13", "v12", "v11", "v10", "v9", "v8", "v7", "v6"],
  );
});

test("a file deleted during the game is passed over", async () => {
  const { saved } = await play({
    rounds: 2,
    pictures: [picture("Karina", "k1"), picture("Karina", "k2"), picture("Winter", "gone")],
    stillThere: async (id) => id !== "gone",
    onShow: () => {},
  });
  assert.deepEqual(saved.map((r) => r.mediaId).sort(), ["k1", "k2"]);
});

test("idols come up equally often, and files don't repeat while others are left", () => {
  const pictures = [
    ...["a1", "a2", "a3"].map((f) => picture("A", f)),
    picture("B", "b1"),
    picture("C", "c1"),
  ];
  // Many games, since a slip here only shows up on some draws.
  for (let game = 0; game < 200; game++) {
    const picker = new PicturePicker(pictures);
    const drawn = Array.from({ length: 9 }, () => picker.next()!);
    const idols = drawn.map((p) => p.contestant.idolId);
    for (let lap = 0; lap < 3; lap++) {
      assert.deepEqual(idols.slice(lap * 3, lap * 3 + 3).sort(), ["A", "B", "C"]);
    }
    assert.ok(idols.every((id, i) => id !== idols[i - 1]));
    const files = drawn.filter((p) => p.contestant.idolId === "A").map((p) => p.mediaId);
    assert.deepEqual(files.sort(), ["a1", "a2", "a3"]);
  }
});
