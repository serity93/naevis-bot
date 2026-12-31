import { test } from "node:test";
import assert from "node:assert/strict";
import { guessTheIdolConfigSchema } from "./config.js";
import {
  acceptedGuesses,
  guessKey,
  matchesMedia,
  pickFocus,
  pointsAt,
  standings,
  type AnswerNames,
} from "./logic.js";

const chaewon = ["Chaewon", "채원", "김채원", "Kim Chaewon"];
const izone = ["IZ*ONE", "아이즈원", "IZONE"];
const lesserafim = ["LE SSERAFIM", "르세라핌"];
const answer = (act: AnswerNames["act"]): AnswerNames => ({
  idol: chaewon,
  act,
  groups: [...izone, ...lesserafim],
});
const izoneChaewon = answer({ kind: "GROUP", names: izone });
const lesserafimChaewon = answer({ kind: "GROUP", names: lesserafim });
const soojin: AnswerNames = {
  idol: ["Soojin", "수진"],
  act: { kind: "SOLO", names: ["SOOJIN"] },
  groups: ["i-dle", "(G)I-DLE"],
};

const right = (names: AnswerNames, requireAct: boolean, guess: string) =>
  acceptedGuesses(names, requireAct).has(guessKey(guess));

test("a name counts however it's typed", () => {
  for (const guess of ["chaewon", "CHAEWON!", " chae won ", "채원", "Kim Chae-won", "chaewon\u{E0000}"]) {
    assert.ok(right(izoneChaewon, false, guess), guess);
  }
  assert.equal(guessKey("ROSÉ"), guessKey("rose"));
});

test("only the name itself is a guess", () => {
  for (const guess of ["is it chaewon", "chaewon sakura", "chaewo", "", "!!"]) {
    assert.ok(!right(izoneChaewon, false, guess), guess);
  }
});

test("without the group required, naming any group of theirs is fine", () => {
  assert.ok(right(izoneChaewon, false, "LE SSERAFIM Chaewon"));
  assert.ok(right(izoneChaewon, false, "chaewon izone"));
  assert.ok(!right(izoneChaewon, false, "aespa chaewon"));
  assert.ok(!right(izoneChaewon, false, "izone"));
});

test("with the group required, only the picture's own act counts", () => {
  assert.ok(right(izoneChaewon, true, "IZ*ONE Chaewon"));
  assert.ok(right(izoneChaewon, true, "chaewon izone"));
  assert.ok(right(izoneChaewon, true, "아이즈원 채원"));
  assert.ok(!right(izoneChaewon, true, "LE SSERAFIM Chaewon"));
  assert.ok(right(lesserafimChaewon, true, "le sserafim chaewon"));
  assert.ok(!right(lesserafimChaewon, true, "izone chaewon"));
  assert.ok(!right(lesserafimChaewon, true, "chaewon"));
});

test("with the group required, a solo picture takes the name alone", () => {
  assert.ok(right(soojin, true, "soojin"));
  assert.ok(!right(soojin, true, "i-dle soojin"));
  assert.ok(right(soojin, false, "gidle soojin"));
});

test("the media filter splits still from moving", () => {
  assert.ok(matchesMedia("image/png", "image") && !matchesMedia("image/png", "gif"));
  assert.ok(matchesMedia("image/gif", "gif") && !matchesMedia("image/gif", "image"));
  assert.ok(matchesMedia("video/mp4", "gif") && matchesMedia("video/mp4", "any"));
});

test("the closest zoom never runs off the picture", () => {
  for (const extreme of [() => 0, () => 0.999999]) {
    const { x, y } = pickFocus(extreme);
    for (const v of [x, y]) assert.ok(v >= 0.125 && v <= 0.875);
  }
});

test("points go by zoom, with one more for the first when everyone can score", () => {
  const table = (scoring: "first" | "everyone", isFirst: boolean) =>
    [0, 1, 2].map((zoom) => pointsAt(zoom, scoring, isFirst));
  assert.deepEqual(table("first", true), [3, 2, 1]);
  assert.deepEqual(table("everyone", true), [5, 3, 2]);
  assert.deepEqual(table("everyone", false), [4, 2, 1]);
});

test("settings saved before there was a scoring choice still load", () => {
  const old = { rounds: 5, roundSeconds: 30, pauseSeconds: 6, media: "any", requireAct: true, actIds: [] };
  assert.equal(guessTheIdolConfigSchema.parse(old).scoring, "first");
});

test("standings go by points, then by time taken", () => {
  const win = (key: string, points: number, ms: number) => ({ key, name: key.toUpperCase(), points, ms });
  const table = standings([win("a", 1, 9000), win("b", 3, 4000), win("c", 3, 2000), win("a", 1, 9000)]);
  assert.deepEqual(
    table.map((s) => [s.place, s.name, s.points, s.wins]),
    [
      [1, "C", 3, 1],
      [2, "B", 3, 1],
      [3, "A", 2, 2],
    ],
  );
  assert.deepEqual(standings([]), []);
});
