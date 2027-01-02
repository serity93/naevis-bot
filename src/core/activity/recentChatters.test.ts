import assert from "node:assert/strict";
import { test } from "node:test";
import { noteChatter, recentChatters } from "./recentChatters.js";

const names = (channel: string, now: number) => recentChatters(channel, now).map((p) => p.name);
const minutes = (n: number) => n * 60_000;

test("lists who chatted in the channel in the last half hour", () => {
  noteChatter("twitch:a", "1", "One", minutes(0));
  noteChatter("twitch:a", "2", "Two", minutes(20));
  noteChatter("twitch:a", "3", "Three", minutes(21));
  noteChatter("twitch:b", "4", "Four", minutes(21));
  assert.deepEqual(names("twitch:a", minutes(25)), ["One", "Two", "Three"]);
  assert.deepEqual(names("twitch:a", minutes(31)), ["Two", "Three"]);
  noteChatter("twitch:a", "1", "Renamed", minutes(32));
  assert.deepEqual(names("twitch:a", minutes(33)), ["Two", "Three", "Renamed"]);
  assert.deepEqual(recentChatters("twitch:none"), []);
});
