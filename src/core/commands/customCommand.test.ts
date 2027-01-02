import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Cooldowns,
  meetsLevel,
  parseCommandText,
  parseCustomCommand,
  type CustomCommandInput,
} from "./customCommand.js";

const input = (changes: Partial<CustomCommandInput> = {}): CustomCommandInput => ({
  enabled: true,
  name: "socials",
  aliases: "",
  response: "Find me online",
  level: "EVERYONE",
  userCooldownSeconds: "15",
  globalCooldownSeconds: "5",
  ...changes,
});
const parse = (changes: Partial<CustomCommandInput> = {}) =>
  parseCustomCommand(input(changes), "!", new Set(["ping"]));

function fields(changes: Partial<CustomCommandInput>) {
  const result = parse(changes);
  assert.ok(result.ok, JSON.stringify(result));
  return result.fields;
}

function problems(changes: Partial<CustomCommandInput>) {
  const result = parse(changes);
  assert.ok(!result.ok);
  return result.problems;
}

test("reads a command and its arguments from a message", () => {
  assert.deepEqual(parseCommandText("!Hug  @someone now", "!"), { name: "hug", args: ["@someone", "now"] });
  assert.equal(parseCommandText("hello !hug", "!"), null);
  assert.equal(parseCommandText("!", "!"), null);
});

test("matches a Hangul name however it was typed", () => {
  assert.equal(parseCommandText(`!${"안녕".normalize("NFD")}`, "!")?.name, fields({ name: "안녕" }).name);
});

test("tidies names and aliases", () => {
  const saved = fields({ name: " !Socials ", aliases: "!Links, twitter  links,,socials" });
  assert.equal(saved.name, "socials");
  assert.deepEqual(saved.aliases, ["links", "twitter"]);
});

test("refuses missing, spaced, overlong and built-in names", () => {
  assert.equal(problems({ name: " ! " }).length, 1);
  assert.equal(problems({ name: "my socials" }).length, 1);
  assert.equal(problems({ name: "x".repeat(51) }).length, 1);
  assert.match(problems({ name: "PING" })[0]!, /built-in/);
  assert.match(problems({ aliases: "ping" })[0]!, /built-in/);
});

test("counts a line break in the response once", () => {
  const response = `${"a".repeat(249)}\r\n${"b".repeat(250)}`;
  assert.equal(fields({ response }).response.length, 500);
  assert.equal(problems({ response: `${response}c` }).length, 1);
  assert.equal(problems({ response: " \r\n " }).length, 1);
});

test("refuses bad levels and cooldowns", () => {
  assert.equal(problems({ level: "ADMIN" }).length, 1);
  for (const bad of ["", "-1", "1.5", "1e3", "86401"]) {
    assert.equal(problems({ userCooldownSeconds: bad }).length, 1, bad);
  }
  assert.equal(fields({ globalCooldownSeconds: "0" }).globalCooldownSeconds, 0);
});

test("a level includes everyone above it", () => {
  assert.ok(meetsLevel("VIP", "SUBSCRIBER"));
  assert.ok(meetsLevel("STREAMER", "MODERATOR"));
  assert.ok(meetsLevel("EVERYONE", "EVERYONE"));
  assert.ok(!meetsLevel("SUBSCRIBER", "VIP"));
});

test("holds to the global and per-user cooldowns", () => {
  const cooldowns = new Cooldowns();
  const command = { id: "c", userCooldownSeconds: 15, globalCooldownSeconds: 5 };
  const use = (user: string, seconds: number) => cooldowns.tryUse("twitch", command, user, seconds * 1000);
  assert.ok(use("a", 100));
  assert.ok(!use("b", 104));
  assert.ok(use("b", 105));
  assert.ok(!use("a", 112));
  // The refused tries didn't count as uses.
  assert.ok(use("a", 115));
});

test("counts cooldowns per platform, and applies an edit straight away", () => {
  const cooldowns = new Cooldowns();
  const command = { id: "c", userCooldownSeconds: 60, globalCooldownSeconds: 0 };
  assert.ok(cooldowns.tryUse("twitch", command, "a", 0));
  assert.ok(cooldowns.tryUse("discord", command, "a", 1000));
  assert.ok(!cooldowns.tryUse("twitch", command, "a", 2000));
  assert.ok(cooldowns.tryUse("twitch", { ...command, userCooldownSeconds: 1 }, "a", 2000));
});
