import { test } from "node:test";
import assert from "node:assert/strict";
import { percentages, VoteBox } from "./voteBox.js";
import type { Participant } from "./types.js";

const viewer = (id: string, platform: Participant["platform"] = "twitch"): Participant => ({
  platform,
  externalId: id,
  displayName: `viewer${id}`,
});

test("each viewer has one vote, and can move it", () => {
  const box = new VoteBox(["1", "2"] as const);
  assert.equal(box.cast(viewer("a"), "1", new Date(1)), true);
  assert.equal(box.cast(viewer("b"), "2", new Date(2)), true);
  // The same vote again changes nothing.
  assert.equal(box.cast(viewer("a"), "1", new Date(3)), false);
  assert.deepEqual(box.counts(), [1, 1]);
  assert.equal(box.cast(viewer("a"), "2", new Date(4)), true);
  assert.deepEqual(box.counts(), [0, 2]);
  assert.equal(box.total, 2);
  assert.deepEqual(
    box.all().map((v) => [v.participant.externalId, v.choice, v.at.getTime()]),
    [
      ["a", "2", 4],
      ["b", "2", 2],
    ],
  );
});

test("the same id on two platforms is two viewers", () => {
  const box = new VoteBox(["1", "2"] as const);
  assert.equal(box.cast(viewer("42", "twitch"), "1"), true);
  assert.equal(box.cast(viewer("42", "discord"), "1"), true);
  assert.deepEqual(box.counts(), [2, 0]);
});

test("a closed box takes no more votes", () => {
  const box = new VoteBox(["1", "2"] as const);
  box.cast(viewer("a"), "1");
  box.close();
  assert.equal(box.cast(viewer("b"), "2"), false);
  assert.equal(box.cast(viewer("a"), "2"), false);
  assert.deepEqual(box.counts(), [1, 0]);
  assert.equal(box.isOpen, false);
});

test("percentages add up to 100", () => {
  assert.deepEqual(percentages([0, 0]), [0, 0]);
  assert.deepEqual(percentages([1, 0]), [100, 0]);
  assert.deepEqual(percentages([1, 1]), [50, 50]);
  assert.deepEqual(percentages([1, 2]), [33, 67]);
  assert.deepEqual(percentages([2, 1]), [67, 33]);
  assert.deepEqual(percentages([1, 1, 1]), [34, 33, 33]);
  for (const counts of [
    [7, 13],
    [999, 1],
    [3, 3, 4],
  ]) {
    assert.equal(
      percentages(counts).reduce((s, n) => s + n, 0),
      100,
    );
  }
});
