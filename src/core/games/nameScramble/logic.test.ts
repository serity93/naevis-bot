import { test } from "node:test";
import assert from "node:assert/strict";
import { guessKey } from "../guessTheIdol/logic.js";
import { answerBook, canScramble, scramble } from "./logic.js";

const sorted = (text: string) => [...guessKey(text)].sort().join("");
// Many draws, since a slip only shows up on some.
const draws = (...args: Parameters<typeof scramble>) => Array.from({ length: 300 }, () => scramble(...args));

test("normal mode scrambles each part by itself and keeps its spaces in place", () => {
  for (const [group, idol] of draws(["LE SSERAFIM", "Chaewon"], "normal")) {
    assert.match(group!, /^[A-Z]{2} [A-Z]{8}$/);
    assert.match(idol!, /^[A-Z]{7}$/);
    assert.equal(sorted(group!), sorted("LE SSERAFIM"));
    assert.equal(sorted(idol!), sorted("Chaewon"));
    assert.notEqual(guessKey(group!), "lesserafim");
    assert.notEqual(guessKey(idol!), "chaewon");
  }
});

test("symbols and numbers are scrambled like letters", () => {
  const characters = (text: string) => [...text.toUpperCase().replace(/\s/g, "")].sort().join("");
  for (const name of [
    "IZ*ONE",
    "fromis_9",
    "f(x)",
    "I.O.I",
    "+(KR)ystal Eyes",
    "Red Velvet - IRENE & SEULGI",
  ]) {
    for (const mode of ["normal", "hard"] as const) {
      for (const [line] of draws([name], mode)) {
        assert.equal(characters(line!), characters(name));
        assert.notEqual(guessKey(line!), guessKey(name));
        const shape = (text: string) => text.split(" ").map((word) => word.length);
        assert.deepEqual(shape(line!), mode === "hard" ? [characters(name).length] : shape(name));
      }
    }
  }
  // The symbol turns up everywhere, not only where it started.
  const spots = new Set(draws(["IZ*ONE"], "normal").map(([line]) => line!.indexOf("*")));
  assert.deepEqual([...spots].sort(), [0, 1, 2, 3, 4, 5]);
  // Moving the symbol alone would leave the letters in order.
  for (const [line] of draws(["T-ara"], "normal")) assert.notEqual(guessKey(line!), "tara");
  // It doesn't have to be typed.
  assert.ok(answerBook([["IZ*ONE"]], "normal")(["IZ*ONE"]).has(guessKey("izone")));
});

test("hard mode mixes everything into one run", () => {
  let crossed = false;
  for (const lines of draws(["IZ*ONE", "Chaewon"], "hard")) {
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /^[A-Z*]{13}$/);
    assert.equal(sorted(lines[0]!), sorted("IZ*ONE Chaewon"));
    crossed ||= sorted(lines[0]!.slice(0, 6)) !== sorted("IZ*ONE");
  }
  assert.ok(crossed);
});

test("a scramble never spells a right answer", () => {
  const answers = answerBook([["Mia"], ["Mai"]], "normal")(["Mia"]);
  const seen = new Set(draws(["Mia"], "normal", answers).flat());
  assert.deepEqual([...seen].sort(), ["AIM", "AMI", "IAM", "IMA"]);
  // Only one other way round.
  assert.deepEqual(new Set(draws(["IU"], "normal").flat()), new Set(["UI"]));
});

test("a part with one arrangement is left alone, and a whole name of it can't play", () => {
  for (const [group, idol] of draws(["STAYC", "J"], "normal")) {
    assert.notEqual(group, "STAYC");
    assert.equal(idol, "J");
  }
  assert.ok(canScramble(["STAYC", "J"], "normal"));
  assert.ok(!canScramble(["J"], "normal"));
  assert.ok(!canScramble(["J"], "hard"));
});

test("both parts are needed, in either order, however they're typed", () => {
  const answers = answerBook([["LE SSERAFIM", "Chaewon"]], "normal")(["LE SSERAFIM", "Chaewon"]);
  for (const guess of ["le sserafim chaewon", "Chaewon LE SSERAFIM!", "lesserafimchaewon\u{E0000}"]) {
    assert.ok(answers.has(guessKey(guess)), guess);
  }
  for (const guess of ["chaewon", "le sserafim", "is it le sserafim chaewon", ""]) {
    assert.ok(!answers.has(guessKey(guess)), guess);
  }
  const rose = answerBook([["ROSÉ"]], "normal")(["ROSÉ"]);
  assert.ok(rose.has(guessKey("rose")));
});

test("any real name that fits the letters is right", () => {
  const names = [["Mia"], ["Mai"], ["Yuna"]];
  const answers = answerBook(names, "normal")(["Mai"]);
  assert.equal(answers.get("mia"), "Mia");
  assert.equal(answers.get("mai"), "Mai");
  assert.ok(!answers.has("yuna"));
  // Letters that only match across the parts fit in hard mode alone.
  const across = [
    ["AB", "CD"],
    ["AC", "BD"],
  ];
  assert.ok(!answerBook(across, "normal")(["AB", "CD"]).has("acbd"));
  assert.ok(answerBook(across, "hard")(["AB", "CD"]).has("acbd"));
});
