import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIndex } from "../submissions/resolveIdol.js";
import {
  fixedLength,
  NoAiAnswerError,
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
  ai: async () => "a plushie",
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

test("a numbered idol is the same one everywhere", async () => {
  for (const o of await outcomes("{idol#1} {idol#1} {idol#2} {idol}")) {
    const [a, b, c, d] = o.split(" ");
    assert.equal(a, b);
    assert.equal(new Set([a, c, d]).size, 3);
  }
  // The group can be written at any of them, and can be the viewer's.
  assert.deepEqual(await outcomes("{idol#1} {idol#1:aespa}"), ["Karina Karina", "Winter Winter"]);
  assert.deepEqual(await outcomes("{idol#1:{1}} {idol#1}", { args: ["IU"] }), ["IU IU"]);
  // All nine are different people while there are enough, and may then repeat.
  assert.match(
    await fill("{idol#1}{idol#2}{idol#3}{idol#4}{idol#5}{idol#6}{idol#7}{idol#8}{idol#9}"),
    /^\w+$/,
  );
  const five = await fill("{idol#1} {idol#2} {idol#3} {idol#4} {idol#9}");
  assert.equal(new Set(five.split(" ")).size, 5);
  // And {daily} decides it for the whole message.
  const daily = await outcomes("{idol#1} {daily:{idol#1}} {idol}");
  assert.equal(new Set(daily.map((o) => o.split(" ").slice(0, 2).join())).size, 1);
});

test("other random idols, groups and people can be numbered too", async () => {
  const changes = {
    chatters: () => ["A", "B", "C"],
    viewers: async () => ["A", "B", "C"],
    followers: async () => ["A", "B", "C"],
    biases: async () => [
      { actId: "aespa", idolId: "Winter" },
      { actId: "aespa", idolId: "Karina" },
    ],
  };
  for (const name of ["group", "groupidol", "bias", "chatter", "viewer", "follower"]) {
    const seen = await outcomes(`{${name}#1}|{${name}#2}|{${name}#1}|{${name}#2}`, changes);
    assert.ok(seen.length > 1, name);
    for (const o of seen) {
      const [a, b, c, d] = o.split("|");
      assert.deepEqual([a, b], [c, d], name);
      assert.notEqual(a, b, name);
    }
  }
  // Different kinds keep their own numbers, and don't pick the same one either.
  for (const o of await outcomes("{viewer#1} {follower#1} {chatter#1}", changes)) {
    assert.equal(new Set(o.split(" ")).size, 3);
  }
  // Someone without biases gets the one fallback throughout.
  for (const o of await outcomes("{bias#1}|{bias#1:{idol}}")) {
    assert.equal(o.split("|")[0], o.split("|")[1]);
  }
});

test("numbered tokens can go inside each other, but not in a circle", async () => {
  const biases = async () => [{ actId: "aespa", idolId: "Winter" }];
  for (const o of await outcomes("{bias#1:{idol#1}}|{idol#1}|{bias#1}")) {
    assert.equal(new Set(o.split("|")).size, 1);
  }
  for (const o of await outcomes("{bias#1:{idol#1}}|{idol#1}", { biases })) assert.match(o, /^Winter\|/);
  // However deep, and wherever they're written.
  const deep = await outcomes("{bias#1} {bias#2} {bias#1:{bias#2}} {bias#2:{idol#1:{group#1}}} {idol#1}");
  assert.ok(deep.length > 1);
  for (const o of deep) assert.equal(new Set(o.split(" ")).size, 1);
  assert.equal((await outcomes("{daily:{bias#1:{idol#1}}} {idol#1}")).length, 1);

  const circles = {
    "{idol#1:{idol#1}}": "{idol#1} can't go inside itself.",
    "{bias#1:{idol#1}} {idol#1:{bias#1}}":
      "{bias#1} and {idol#1} go inside each other, so none can be picked first.",
    "{bias#1:{bias#2}} {bias#2:{bias#3}} {bias#3:a {bias#1}}":
      "{bias#1}, {bias#2} and {bias#3} go inside each other, so none can be picked first.",
  };
  for (const [template, problem] of Object.entries(circles)) {
    const { nodes, problems } = parseTemplate(template);
    assert.deepEqual(problems, [problem]);
    assert.ok(await renderTemplate(nodes, sources(), 500));
  }
});

test("a long chain of numbered tokens is quick to work out", { timeout: 2000 }, async () => {
  const chain = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `{bias#${n}:${`{bias#${n + 1}}`.repeat(20)}}`);
  assert.ok(await fill(`${chain.join("")}{ai:about {bias#1}}`));
});

test("a numbered group can be the group of an idol", async () => {
  const members = { aespa: ["Karina", "Winter"], "LE SSERAFIM": ["Chaewon"] };
  const check = async (template: string, changes = {}) => {
    for (const o of await outcomes(template, changes)) {
      const [idol, group] = o.replaceAll("\\", "").split("|");
      assert.ok(members[group as keyof typeof members].includes(idol!), o);
    }
  };
  await check("{idol:{group#1}}|{group#1}");
  await check("{idol#1:{group#1}}|{group#1}");
  const daily = await outcomes("{daily:{idol#1:{group#1}}} {idol#1}");
  assert.equal(daily.length, 1);
});

test("a group to pick an idol from is one with members", async () => {
  const idols = async () => buildIndex([act("aespa", ["Karina"]), act("NXT", []), act("IU", ["IU"])]);
  assert.deepEqual(await outcomes("{group}", { idols }), ["IU", "NXT", "aespa"]);
  const pairs = ["IU IU", "Karina aespa"];
  assert.deepEqual(await outcomes("{idol:{group#1}} {group#1}", { idols }), pairs);
  assert.deepEqual(await outcomes("{idol#1:{group#1}} {group#1}", { idols }), pairs);
});

test("an exact group name wins over one that differs in symbols", async () => {
  const idols = async () => buildIndex([act("MAMAMOO", ["Solar", "Wheein"]), act("MAMAMOO+", ["Solar"])]);
  assert.deepEqual(await outcomes("{idol:mamamoo+}", { idols }), ["Solar"]);
  assert.deepEqual(await outcomes("{idol:Mamamoo}", { idols }), ["Solar", "Wheein"]);
});

test("{ai} sees the rest of the message, without what viewers wrote", async () => {
  const asked: string[][] = [];
  const ai = async (description: string, message: string) => {
    asked.push([description, message]);
    return "a plushie";
  };
  const escape = (s: string) => s.replace(/U/g, "\\*");
  assert.equal(
    await fill("{user}: {idol#1:IU} gives {1} {ai:a gift, from {idol#1}}!", { ai, escape, args: ["Bob"] }),
    "Sean: I\\* gives Bob a plushie!",
  );
  assert.deepEqual(asked, [["a gift, from I*", "someone: I* gives something ___!"]]);
  asked.length = 0;
  await fill("{ai:one} then {1:{ai:two}}", { ai });
  assert.deepEqual(asked, [
    ["one", "___ then something"],
    ["two", "a plushie then ___"],
  ]);
  // Only the one that's used is written.
  asked.length = 0;
  await fill("{pick:{ai:one},{ai:two}}", { ai });
  assert.equal(asked.length, 1);
});

test("{ai} uses its backup when there's no answer", async () => {
  const ai = async () => null;
  assert.equal(await fill("gets {ai:a gift|a hug, {user}}", { ai }), "gets a hug, Sean");
  assert.equal(await fill("gets{ai:a gift|}", { ai }), "gets");
  await assert.rejects(fill("gets {ai:a gift}", { ai }), NoAiAnswerError);
});

test("what {ai} writes stays text, without links or commands", async () => {
  assert.equal(await fill("{ai:x}", { ai: async () => "/ban {user} at evil.com" }), "ban {user} at [link]");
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
    "{user#1}": /Only random idols/,
    "{number#1:1,2}": /Only random idols/,
    "{viewer#x}": /from 1 to 9, like {viewer#1}/,
    "{bias#1:{ai:a}}": /can't go inside a numbered/,
    "{idol#0}": /from 1 to 9/,
    "{idol#}": /from 1 to 9/,
    "{ai}": /needs a description/,
    "{ai: |a hug}": /needs a description/,
    "{ai:a|b|c}": /only one backup/,
    "{ai:a gift for {user}}": /{user} can't go in/,
    "{ai:a gift for {pick:{1},x}}": /\{1\} can't go in/,
    "{ai:{ai:a}}": /can't go inside/,
    "{daily:{ai:a}}": /can't go inside {daily}/,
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

test("explains what's wrong between tokens", () => {
  assert.match(parseTemplate("{idol#1:aespa} {idol#1:IU}").problems.join(), /two different groups/);
  assert.deepEqual(parseTemplate("{idol#1:aespa} {idol#1:aespa} {idol#2:IU}").problems, []);
  assert.match(parseTemplate("{ai:a}{ai:b}{ai:c}{ai:d}").problems.join(), /at most 3/);
  // A fallback counts wherever it's written.
  assert.match(parseTemplate("{bias#1:{1}} {ai:a gift for {bias#1}}").problems.join(), /\{1\} can't go in/);
  assert.match(parseTemplate("{bias#1:a} {bias#1:b}").problems.join(), /two different fallbacks/);
  assert.match(
    parseTemplate("{bias#1:{viewer}} {daily:{bias#1}}").problems.join(),
    /can't go inside {daily}/,
  );
  // Only an idol's name comes out of this, so the AI may see it.
  assert.deepEqual(parseTemplate("{ai:a gift from {idol:{1}}}").problems, []);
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
