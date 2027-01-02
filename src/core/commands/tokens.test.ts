import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIndex } from "../submissions/resolveIdol.js";
import {
  fixedLength,
  parseTemplate,
  renderTemplate,
  TOKEN_GROUPS,
  unknownGroups,
  type TokenSources,
} from "./tokens.js";

const act = (name: string, members: string[], changes: { kind?: "SOLO"; former?: string[] } = {}) => ({
  id: name,
  slug: name.toLowerCase().replace(/\W+/g, "-"),
  name,
  nativeName: null,
  kind: changes.kind ?? ("GROUP" as const),
  disbandDate: null,
  aliases: [],
  memberships: [...members, ...(changes.former ?? [])].map((m) => ({
    leaveDate: changes.former?.includes(m) ? new Date() : null,
    idol: { id: m, slug: m.toLowerCase(), stageName: m, nativeStageName: null, aliases: [] },
  })),
});
const index = buildIndex([
  act("aespa", ["Karina", "Winter"]),
  act("LE SSERAFIM", ["Chaewon"], { former: ["Garam"] }),
  act("IU", ["IU"], { kind: "SOLO" }),
]);

const sources = (changes: Partial<TokenSources> = {}): TokenSources => ({
  user: "Sean",
  args: [],
  random: Math.random,
  idols: async () => index,
  biases: async () => [],
  chatters: () => [],
  viewers: async () => [],
  followers: async () => [],
  count: async () => 7,
  points: async () => 120,
  uptime: async () => "2h 5m",
  dailySeed: async () => "day:sean:cmd",
  ...changes,
});
const words = (text: string) => text.split(" ").filter(Boolean);

function fill(template: string, changes: Partial<TokenSources> = {}, maxLength = 500) {
  const { nodes, problems } = parseTemplate(template);
  assert.deepEqual(problems, []);
  return renderTemplate(nodes, sources(changes), maxLength);
}
const typed = (template: string, text: string) => fill(template, { args: words(text) });

// Every value a template gives over many tries.
async function outcomes(template: string, changes: Partial<TokenSources> = {}) {
  const seen = new Set<string>();
  for (let i = 0; i < 300; i++) seen.add(await fill(template, changes));
  return [...seen].sort();
}

test("fills in the simple tokens", async () => {
  assert.equal(
    await fill("{user}: {count} uses, {POINTS} points, live {uptime}"),
    "Sean: 7 uses, 120 points, live 2h 5m",
  );
});

test("the highest number takes the rest of what was typed", async () => {
  assert.equal(await typed("hi {1}", "a big hug"), "hi a big hug");
  assert.equal(await typed("{1} gets {2}", "Winter a big hug"), "Winter gets a big hug");
  assert.equal(await typed("{2}, {1}, {2}", "a b c"), "b c, a, b c");
});

test("falls back when nothing was typed", async () => {
  assert.equal(await typed("hugs {1:everyone}", ""), "hugs everyone");
  assert.equal(await typed("hugs {1:{user}, twice}", ""), "hugs Sean, twice");
  assert.equal(await typed("hugs {1}{2:!}", "Winter"), "hugs Winter!");
  assert.equal(await typed("{1}", ""), "");
});

test("what viewers type stays text, without links or commands", async () => {
  assert.equal(await typed("says {1}", "{user} {number}"), "says {user} {number}");
  assert.equal(
    await typed("says {1}", "see https://x.co/a discord.gg/abc now"),
    "says see [link] [link] now",
  );
  assert.equal(await typed("says {1}", "ok...sure 3.5 \u{E0000}"), "says ok...sure 3.5");
  assert.equal(await typed("{1}", "!ban someone"), "ban someone");
  assert.equal(await typed("{pick:{1}}", "/ban someone"), "ban someone");
  assert.equal(await typed("{user} says {1}", "!hi"), "Sean says !hi");
});

test("random idols and groups", async () => {
  assert.deepEqual(await outcomes("{idol}"), ["Chaewon", "Garam", "IU", "Karina", "Winter"]);
  assert.deepEqual(await outcomes("{group}"), ["LE SSERAFIM", "aespa"]);
  assert.deepEqual(await outcomes("{groupidol}"), [
    "LE SSERAFIM Chaewon",
    "LE SSERAFIM Garam",
    "SOLOIST IU",
    "aespa Karina",
    "aespa Winter",
  ]);
  assert.deepEqual(await outcomes("{idol:aespa}"), ["Karina", "Winter"]);
  // Only current members.
  assert.deepEqual(await outcomes("{idol:le sserafim}"), ["Chaewon"]);
  assert.deepEqual(await outcomes("{idol:{1}}", { args: ["AESPA"] }), ["Karina", "Winter"]);
  assert.equal((await outcomes("{idol:{1}}", { args: ["nobody"] })).length, 5);
});

test("the same random token twice gives two different idols while it can", async () => {
  assert.deepEqual(await outcomes("{idol:aespa} {idol:aespa}"), ["Karina Winter", "Winter Karina"]);
  assert.match(await fill("{idol:aespa} {idol:aespa} {idol:aespa}"), /^\w+ \w+ \w+$/);
});

test("an exact group name wins over one that differs in symbols", async () => {
  const idols = async () => buildIndex([act("MAMAMOO", ["Solar", "Wheein"]), act("MAMAMOO+", ["Solar"])]);
  assert.deepEqual(await outcomes("{idol:mamamoo+}", { idols }), ["Solar"]);
  assert.deepEqual(await outcomes("{idol:Mamamoo}", { idols }), ["Solar", "Wheein"]);
});

test("random numbers include both ends", async () => {
  assert.deepEqual(await outcomes("{number:-1, 1}"), ["-1", "0", "1"]);
  assert.equal(await fill("{number}", { random: () => 0 }), "0");
  assert.equal(await fill("{number}", { random: () => 0.9999 }), "100");
  assert.deepEqual(await outcomes("{number:1,{1}}", { args: ["2"] }), ["1", "2"]);
  assert.deepEqual(await outcomes("{number:5,{1}}", { args: ["4"] }), ["4", "5"]);
});

test("picks from a list, including one typed by the viewer", async () => {
  assert.deepEqual(await outcomes("{pick: pizza, hot dog ,{user}}"), ["Sean", "hot dog", "pizza"]);
  assert.deepEqual(await outcomes("{pick:{1}}", { args: words("red, dark blue") }), ["dark blue", "red"]);
});

test("biases come from the user's own list, or the fallback", async () => {
  const biases = async () => [{ actId: "aespa", idolId: "Winter" }];
  assert.equal(await fill("{bias}", { biases }), "Winter");
  assert.equal(await fill("{bias}"), "no one yet");
  assert.equal(await fill("{bias:{user}}"), "Sean");
});

test("daily stays the same for one person, whatever else is rolled", async () => {
  assert.equal((await outcomes("{daily:{idol} {number}}")).length, 1);
  const seen = await outcomes("{idol}|{daily:{idol}}");
  assert.equal(new Set(seen.map((s) => s.split("|")[1])).size, 1);
  const people = new Set<string>();
  for (let i = 0; i < 50; i++) people.add(await fill("{daily:{idol}}", { dailySeed: async () => `p${i}` }));
  assert.equal(people.size, 5);
});

test("chatters are other people, or the user when there's nobody else", async () => {
  assert.deepEqual(await outcomes("{chatter} {chatter}", { chatters: () => ["A", "B"] }), ["A B", "B A"]);
  for (const token of ["{chatter}", "{viewer}", "{follower}"]) assert.equal(await fill(token), "Sean");
});

test("viewers and followers, each a different person while there are enough", async () => {
  const people = { viewers: async () => ["A", "B"], followers: async () => ["B", "C"] };
  assert.deepEqual(await outcomes("{viewer}", people), ["A", "B"]);
  assert.deepEqual(await outcomes("{follower}", people), ["B", "C"]);
  assert.deepEqual(await outcomes("{viewer} {follower}", people), ["A B", "A C", "B C"]);
});

test("escapes names but not the response itself", async () => {
  const escape = (s: string) => `<${s}>`;
  assert.equal(await fill("*hi* {user} {chatter} {idol:IU}", { escape }), "*hi* <Sean> <Sean> <IU>");
});

test("cuts a long reply without splitting an emoji", async () => {
  const cut = await fill("{1}", { args: ["😀".repeat(20)] }, 10);
  assert.equal(cut, `${"😀".repeat(4)}…`);
});

test("explains what's wrong with a token", () => {
  const wrong = {
    "{usr}": /isn't a token/,
    "{0}": /numbered/,
    "{10}": /numbered/,
    "{user:x}": /doesn't take/,
    "{number:1}": /two whole numbers/,
    "{number:a,b}": /two whole numbers/,
    "{number:6,1}": /lower number first/,
    "{pick}": /needs a list/,
    "{pick:a,,b}": /empty item/,
    "{idol:}": /needs a group/,
    "{daily}": /needs something/,
    "{daily:{chatter}}": /can't go inside/,
    "{daily:{1:{viewer}}}": /{viewer} can't go inside/,
    "{pick:a, b": /closing/,
    "hi {user and": /closing/,
  };
  for (const [template, expected] of Object.entries(wrong)) {
    const { nodes, problems } = parseTemplate(template);
    assert.equal(problems.length, 1, template);
    assert.match(problems[0]!, expected);
    // And it's kept as it was typed.
    assert.deepEqual(nodes.join(""), template);
  }
});

test("leaves ordinary braces alone", async () => {
  assert.equal(await fill(":{ {} { } }: {pick:{}, {}}"), ":{ {} { } }: {}");
});

test("finds groups that don't exist", () => {
  const unknown = (t: string) => unknownGroups(parseTemplate(t).nodes, index);
  assert.deepEqual(unknown("{idol:aepsa} {1:{idol:aespa}} {idol:{1}} {idol}"), ["aepsa"]);
  assert.deepEqual(unknown("{1:{idol:nope}}"), ["nope"]);
});

test("counts only the text outside tokens as fixed", () => {
  assert.equal(fixedLength(parseTemplate("ab{pick:long, longer}c").nodes), 3);
});

test("every token in the editor's list works", async () => {
  for (const { insert } of TOKEN_GROUPS.flatMap((g) => g.tokens))
    assert.ok(await fill(insert, { args: ["x"] }), insert);
});
