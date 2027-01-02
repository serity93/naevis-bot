import { test } from "node:test";
import assert from "node:assert/strict";
import type { GameOverlayState, NameScrambleOverlayState } from "../overlayState.js";
import type { NameScrambleConfig } from "./config.js";
import type { ScrambleData, ScrambleName } from "./pool.js";
import type { ScrambleRoundRecord } from "./store.js";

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
const { NameScrambleSession } = await import("./session.js");
const { allNames, NamePicker, namesToPlay, pickPicture } = await import("./pool.js");

const file = (idolId: string, actId: string, n = 1) => ({
  mediaId: `${actId}-${idolId}-${n}`,
  path: `gifs/${actId}/${idolId}/${n}.gif`,
  mimeType: "image/gif",
  idolId,
  actId,
});

const data: ScrambleData = {
  acts: [
    {
      id: "izone",
      name: "IZ*ONE",
      kind: "GROUP",
      members: [
        { idolId: "chaewon", stageName: "Chaewon" },
        { idolId: "yena", stageName: "Yena" },
      ],
    },
    {
      id: "lesserafim",
      name: "LE SSERAFIM",
      kind: "GROUP",
      members: [{ idolId: "chaewon", stageName: "Chaewon" }],
    },
    { id: "yena", name: "YENA", kind: "SOLO", members: [{ idolId: "yena", stageName: "Yena" }] },
    { id: "stayc", name: "STAYC", kind: "GROUP", members: [{ idolId: "j", stageName: "J" }] },
  ],
  media: [
    file("chaewon", "lesserafim", 1),
    file("chaewon", "lesserafim", 2),
    file("yena", "yena"),
    // No longer a member.
    file("yena", "lesserafim"),
  ],
};
const text = (names: ScrambleName[]) => names.map((n) => n.parts.join(" ")).sort();
const picturesOf = (names: ScrambleName[], name: string) =>
  names.find((n) => n.parts.join(" ") === name)!.pictures.map((p) => p.mediaId);

test("each kind of name, with the pictures that go with it", () => {
  const groups = allNames(data, "group");
  assert.deepEqual(text(groups), ["IZ*ONE", "LE SSERAFIM", "STAYC"]);
  assert.deepEqual(picturesOf(groups, "LE SSERAFIM"), ["lesserafim-chaewon-1", "lesserafim-chaewon-2"]);
  // None of its own, so its members' from elsewhere.
  assert.equal(picturesOf(groups, "IZ*ONE").length, 3);

  const idols = allNames(data, "idol");
  assert.deepEqual(text(idols), ["Chaewon", "J", "Yena"]);
  assert.deepEqual(picturesOf(idols, "Yena"), ["yena-yena-1"]);

  const both = allNames(data, "both");
  assert.deepEqual(text(both), ["IZ*ONE Chaewon", "IZ*ONE Yena", "LE SSERAFIM Chaewon", "STAYC J", "YENA"]);
  assert.deepEqual(picturesOf(both, "IZ*ONE Chaewon"), []);
});

test("the options decide which names can come up", () => {
  const options = { mode: "normal", pictures: "required", actIds: [] as string[] } as const;
  const both = allNames(data, "both");
  assert.deepEqual(text(namesToPlay(both, options)), ["LE SSERAFIM Chaewon", "YENA"]);
  assert.deepEqual(text(namesToPlay(both, { ...options, pictures: "optional", actIds: ["izone"] })), [
    "IZ*ONE Chaewon",
    "IZ*ONE Yena",
  ]);
  // J can't be scrambled by itself.
  const idols = allNames(data, "idol");
  assert.deepEqual(text(namesToPlay(idols, { ...options, pictures: "optional" })), ["Chaewon", "Yena"]);
  assert.deepEqual(text(namesToPlay(idols, { ...options, actIds: ["izone"] })), ["Chaewon", "Yena"]);
});

test("nobody repeats until everyone has come up, whatever act they're in", () => {
  const names = allNames(data, "both");
  for (let game = 0; game < 200; game++) {
    const picker = new NamePicker(names);
    const drawn = Array.from({ length: 9 }, () => picker.next()!.idolId);
    for (let lap = 0; lap < 3; lap++) {
      assert.deepEqual(drawn.slice(lap * 3, lap * 3 + 3).sort(), ["chaewon", "j", "yena"]);
    }
    assert.ok(drawn.every((id, i) => id !== drawn[i - 1]));
  }
});

test("a deleted picture is passed over, and a name can go without", async () => {
  const name = allNames(data, "idol").find((n) => n.idolId === "chaewon")!;
  const picture = await pickPicture(name, Math.random, async (id) => id.endsWith("2"));
  assert.equal(picture!.mediaId, "lesserafim-chaewon-2");
  assert.equal(await pickPicture(name, Math.random, async () => false), null);
});

const viewer = (name: string) => ({ platform: "twitch" as const, externalId: name, displayName: name });

interface Options extends Partial<NameScrambleConfig> {
  only?: string[];
  onShow?: (state: NameScrambleOverlayState, guess: (who: string, text: string) => boolean) => void;
}

async function play({ only, onShow = () => {}, ...options }: Options) {
  const shown: NameScrambleOverlayState[] = [];
  const said: string[] = [];
  const saved: ScrambleRoundRecord[] = [];
  const config: NameScrambleConfig = {
    names: "both",
    mode: "normal",
    rounds: 1,
    roundSeconds: 0.06,
    pauseSeconds: 0.01,
    pictures: "optional",
    actIds: [],
    ...options,
  };
  const everyName = allNames(data, config.names);
  const session: InstanceType<typeof NameScrambleSession> = new NameScrambleSession({
    gameId: "g",
    config,
    names: everyName.filter((n) => !only || only.includes(n.parts.join(" "))),
    everyName,
    announcer: { say: async (line) => void said.push(line) },
    screen: {
      show: (state: GameOverlayState | null) => {
        if (state?.kind !== "nameScramble") return;
        shown.push(state);
        // After the session has finished moving to this phase.
        setImmediate(() => onShow(state, (who, guess) => session.handleMessage(viewer(who), guess)));
      },
      votes: () => {},
    },
    signal: new AbortController().signal,
    startedByLogin: "admin",
    saveRound: async (record) => void saved.push(record),
    stillThere: async () => true,
    timing: { introMs: 1, graceMs: 30, gameOverMs: 1, stoppedMs: 1 },
  });
  await session.run();
  return { shown, said, saved, phases: shown.map((s) => s.phase) };
}

test("the first right answer wins the round and a point, and reveals the picture", async () => {
  const { shown, said, saved, phases } = await play({
    only: ["LE SSERAFIM Chaewon"],
    onShow: (s, guess) => {
      if (s.phase !== "guessing") return;
      assert.equal(guess("a", "chaewon"), false);
      assert.equal(guess("a", "IZ*ONE Chaewon"), false);
      assert.equal(guess("b", "le sserafim chaewon"), true);
      // Taken, so it goes no further, but too late.
      assert.equal(guess("c", "le sserafim chaewon"), true);
    },
  });
  assert.deepEqual(phases, ["intro", "guessing", "result", "gameover"]);
  const [, guessing, result, over] = shown;
  assert.equal(guessing!.scrambled!.length, 2);
  assert.ok(guessing!.answer === null && guessing!.picture === null && guessing!.winner === null);
  assert.deepEqual(result!.answer, ["LE SSERAFIM", "Chaewon"]);
  assert.match(result!.picture!.url, /lesserafim\/chaewon/);
  assert.deepEqual(result!.winner, { name: "b", points: 1 });
  assert.deepEqual(over!.leaderboard, { top: [{ place: 1, name: "b", points: 1, wins: 1 }], more: 0 });
  assert.equal(saved[0]!.winner!.guess, "le sserafim chaewon");
  assert.equal(saved[0]!.actId, "lesserafim");
  // Chat isn't given the letters or the answer early.
  const letters = guessing!.scrambled!;
  assert.ok(said.slice(0, 2).every((line) => !/chaewon/i.test(line) && !line.includes(letters[0]!)));
  assert.equal(said[2], "b wins round 1! It was LE SSERAFIM Chaewon.");
});

test("a late guess counts until the grace period ends, and then the answer is shown anyway", async () => {
  const late = await play({
    only: ["YENA"],
    onShow: (s, guess) => void (s.phase === "timesup" && guess("late", "yena")),
  });
  assert.deepEqual(late.phases, ["intro", "guessing", "timesup", "result", "gameover"]);
  assert.equal(late.shown[3]!.winner!.name, "late");

  const tooLate = await play({
    only: ["IZ*ONE Chaewon"],
    onShow: (s, guess) => void (s.phase === "result" && guess("x", "izone chaewon")),
  });
  const result = tooLate.shown.find((s) => s.phase === "result")!;
  assert.deepEqual([result.winner, result.picture], [null, null]);
  assert.deepEqual(result.answer, ["IZ*ONE", "Chaewon"]);
  assert.deepEqual(tooLate.shown.at(-1)!.leaderboard, { top: [], more: 0 });
  assert.equal(tooLate.saved[0]!.winner, null);
});

test("hard mode shows one run of letters, and points add up over rounds", async () => {
  const { shown, said } = await play({
    names: "group",
    mode: "hard",
    rounds: 4,
    onShow: (s, guess) => {
      if (s.phase !== "guessing") return;
      const who = s.round === 2 ? "b" : "a";
      for (const name of ["izone", "le sserafim", "stayc"]) guess(who, name);
    },
  });
  for (const s of shown.filter((x) => x.phase === "guessing")) {
    assert.equal(s.scrambled!.length, 1);
    assert.match(s.scrambled![0]!, /^[A-Z*]+$/);
  }
  assert.deepEqual(
    shown.at(-1)!.leaderboard!.top.map((p) => [p.name, p.points]),
    [
      ["a", 3],
      ["b", 1],
    ],
  );
  assert.match(said.at(-1)!, /The champion is a with 3 points!/);
});
