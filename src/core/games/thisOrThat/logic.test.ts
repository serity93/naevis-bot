import { test } from "node:test";
import assert from "node:assert/strict";
import { advanceChampion, parseVote, resolveRound, roundsWithoutRepeats, type Champion } from "./logic.js";

test("more votes wins in either mode", () => {
  assert.deepEqual(resolveRound([3, 1], "normal"), { outcome: "WIN", winner: 0 });
  assert.deepEqual(resolveRound([3, 5], "elimination"), { outcome: "WIN", winner: 1 });
  assert.deepEqual(resolveRound([0, 1], "normal"), { outcome: "WIN", winner: 1 });
});

test("a tie stands in normal mode, nobody voting included", () => {
  assert.deepEqual(resolveRound([4, 4], "normal"), { outcome: "TIE", winner: null });
  assert.deepEqual(resolveRound([0, 0], "normal"), { outcome: "TIE", winner: null });
});

test("a tie in elimination is settled at random", () => {
  assert.deepEqual(
    resolveRound([2, 2], "elimination", () => 0.1),
    { outcome: "TIEBREAK", winner: 0 },
  );
  assert.deepEqual(
    resolveRound([0, 0], "elimination", () => 0.9),
    { outcome: "TIEBREAK", winner: 1 },
  );
});

test("the first winner becomes champion", () => {
  const champ = advanceChampion<string>(null, 1, ["a", "b"]);
  assert.deepEqual(champ, { side: 1, entry: "b", streak: 1, defeated: ["a"] });
});

test("a champion who wins again builds a streak", () => {
  let champ: Champion<string> = advanceChampion<string>(null, 0, ["a", "b"]);
  champ = advanceChampion(champ, 0, ["a", "c"]);
  champ = advanceChampion(champ, 0, ["a", "d"]);
  assert.deepEqual(champ, { side: 0, entry: "a", streak: 3, defeated: ["b", "c", "d"] });
});

test("a challenger who wins takes over with a fresh streak", () => {
  let champ: Champion<string> = advanceChampion<string>(null, 0, ["a", "b"]);
  champ = advanceChampion(champ, 0, ["a", "c"]);
  champ = advanceChampion(champ, 1, ["a", "d"]);
  assert.deepEqual(champ, { side: 1, entry: "d", streak: 1, defeated: ["a"] });
});

test("rounds without repeats", () => {
  assert.equal(roundsWithoutRepeats(1, "normal"), 0);
  assert.equal(roundsWithoutRepeats(1, "elimination"), 0);
  assert.equal(roundsWithoutRepeats(7, "normal"), 3);
  assert.equal(roundsWithoutRepeats(7, "elimination"), 6);
});

test("a vote is 1 or 2", () => {
  assert.equal(parseVote("1"), "1");
  assert.equal(parseVote("2"), "2");
  assert.equal(parseVote("  2 "), "2");
});

test("variations that get round Twitch's duplicate message rule still count", () => {
  assert.equal(parseVote("11"), "1");
  assert.equal(parseVote("2222"), "2");
  assert.equal(parseVote("1!"), "1");
  assert.equal(parseVote("22!!"), "2");
  assert.equal(parseVote("2."), "2");
});

test("invisible characters chat apps add are ignored", () => {
  assert.equal(parseVote("1 \u{E0000}"), "1"); // Chatterino and 7TV
  assert.equal(parseVote("2\u200B"), "2");
  assert.equal(parseVote("\u034F1"), "1");
  assert.equal(parseVote("2 \u2800"), "2");
});

test("ordinary chat isn't a vote", () => {
  for (const text of ["12", "21", "3", "1 1", "2 minutes left", "one", "!1", "1?", "", "\u{E0000}"]) {
    assert.equal(parseVote(text), null, JSON.stringify(text));
  }
});
