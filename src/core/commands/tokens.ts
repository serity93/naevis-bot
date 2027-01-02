import { createHash } from "node:crypto";
import { BLANK } from "../ai/fillBlank.js";
import { stripInvisible } from "../games/chatText.js";
import type { BiasPick } from "../biases/format.js";
import { formatPull } from "../idols/pullService.js";
import {
  resolveTarget,
  type IdolIndex,
  type IndexAct,
  type IndexMember,
} from "../submissions/resolveIdol.js";

// Tokens in a custom command's response: "{user}", or "{number:1,6}" with
// parameters. They're replaced each time the command is used. Parameters can
// hold tokens themselves, as in "{1:{user}}".

// The tokens as the command editor lists them. insert is what a click adds.
export const TOKEN_GROUPS: readonly {
  title: string;
  tokens: readonly { insert: string; description: string }[];
}[] = [
  {
    title: "People",
    tokens: [
      { insert: "{user}", description: "Who used the command." },
      { insert: "{chatter}", description: "Someone else who chatted here in the last 30 minutes." },
      {
        insert: "{viewer}",
        description: "Someone else watching the stream, lurkers included. On Discord, a member who's online.",
      },
      { insert: "{follower}", description: "A random follower. On Discord, a random server member." },
    ],
  },
  {
    title: "What they typed",
    tokens: [
      {
        insert: "{1}",
        description:
          "What they typed after the command. Add {2}, {3} and so on for separate words; the highest number takes all the rest.",
      },
      { insert: "{1:everyone}", description: "The same, with something to use when they typed nothing." },
    ],
  },
  {
    title: "Idols and groups",
    tokens: [
      { insert: "{idol}", description: "A random idol." },
      {
        insert: "{idol:aespa}",
        description: "A random current member of one group. {idol:{1}} lets the viewer name the group.",
      },
      {
        insert: "{bias}",
        description: "A random idol from the user's own bias list. {bias:{idol}} falls back to any idol.",
      },
      { insert: "{group}", description: "A random group or sub-unit." },
      { insert: "{groupidol}", description: "A random group and one of its idols, like aespa Karina." },
    ],
  },
  {
    title: "Random",
    tokens: [
      { insert: "{number}", description: "A random whole number from 0 to 100." },
      { insert: "{number:1,6}", description: "A random whole number between two others, both included." },
      {
        insert: "{pick:pizza, ramen, tteokbokki}",
        description: "A random item from the list. {pick:{1}} picks from a list the viewer types.",
      },
      {
        insert: "{daily:{idol}}",
        description: "Whatever is inside, but the same all day for each person.",
      },
    ],
  },
  {
    title: "AI",
    tokens: [
      {
        insert: "{ai:a silly gift}",
        description:
          "A few words the AI writes to fit your description and the rest of the message, new every time. It can't be given names or text from viewers.",
      },
      {
        insert: "{ai:a silly gift|a hug}",
        description: "The same, with a backup after the | for when the AI is off, busy or too slow.",
      },
    ],
  },
  {
    title: "Stats",
    tokens: [
      { insert: "{count}", description: "How many times the command has been used, this time included." },
      { insert: "{points}", description: "The user's points." },
      { insert: "{uptime}", description: 'How long the stream has been live, or "offline".' },
    ],
  },
];

interface TokenNode {
  name: string;
  params: TemplateNode[][];
  pick?: number; // the 1 in {idol#1}, the same one everywhere
}
export type TemplateNode = string | TokenNode;

export interface Template {
  nodes: TemplateNode[];
  problems: string[];
}

// How each token takes its parameters: not at all, as one piece of text, as a
// list separated by commas, or as text with a backup after a "|".
type ParamStyle = "none" | "text" | "list" | "backup";
const SEPARATORS: Partial<Record<ParamStyle, string>> = { list: ",", backup: "|" };
const PARAMS: Record<string, ParamStyle> = {
  user: "none",
  idol: "text",
  group: "none",
  groupidol: "none",
  number: "list",
  pick: "list",
  bias: "text",
  daily: "text",
  ai: "backup",
  chatter: "none",
  viewer: "none",
  follower: "none",
  count: "none",
  points: "none",
  uptime: "none",
};

// Picked from people who come and go.
const PEOPLE = ["chatter", "viewer", "follower"];

// Random ones that can be used again, by giving them a number: {idol#1}.
const NUMBERED = ["idol", "group", "groupidol", "bias", ...PEOPLE];
const numbered = (token: TokenNode) => `${token.name}#${token.pick}`;

const isTyped = (name: string) => /^\d+$/.test(name);
const MAX_AI_TOKENS = 3; // each takes a moment to write
const INTEGER = /^-?\d{1,15}$/;
const DEFAULT_RANGE = [0, 100] as const;

// The text of a parameter without tokens in it, or null if it has some.
function plainText(nodes: TemplateNode[]): string | null {
  return nodes.every((n) => typeof n === "string") ? nodes.join("").trim() : null;
}

// Every token, however deep. Tokens with the same number share their parameters,
// which are gone through once.
function allTokens(nodes: TemplateNode[]): TokenNode[] {
  const found: TokenNode[] = [];
  const seen = new Set<TemplateNode[]>();
  const visit = (part: TemplateNode[]) => {
    if (seen.has(part)) return;
    seen.add(part);
    for (const node of part) {
      if (typeof node === "string") continue;
      found.push(node);
      node.params.forEach(visit);
    }
  };
  visit(nodes);
  return found;
}

// The first token whose value viewers can write themselves, as typed text or a
// name. Given to the AI, it could tell it what to say. A group typed for
// {idol:{1}} is fine, since only an idol's name comes out.
function viewerWritten(nodes: TemplateNode[], seen = new Set<TemplateNode[]>()): TokenNode | null {
  if (seen.has(nodes)) return null;
  seen.add(nodes);
  for (const node of nodes) {
    if (typeof node === "string" || node.name === "idol") continue;
    if (isTyped(node.name) || node.name === "user" || PEOPLE.includes(node.name)) return node;
    for (const param of node.params) {
      const inside = viewerWritten(param, seen);
      if (inside) return inside;
    }
  }
  return null;
}

// Reads a response. Anything wrong is listed in problems and left in place as
// plain text, so a response can always be shown.
export function parseTemplate(text: string): Template {
  const problems = new Set<string>();
  let pos = 0;

  // Reads up to the end, or inside a token, up to the brace that closes it or
  // the separator that ends the parameter.
  function read(inToken: boolean, separator?: string): TemplateNode[] {
    const nodes: TemplateNode[] = [];
    let literal = "";
    let openBraces = 0; // ordinary ones, which aren't a token's
    while (pos < text.length) {
      const ch = text[pos]!;
      if (inToken && openBraces === 0 && (ch === "}" || ch === separator)) break;
      if (ch === "{") {
        const node = readToken();
        if (node !== null) {
          if (typeof node === "string") literal += node;
          else {
            if (literal) nodes.push(literal);
            literal = "";
            nodes.push(node);
          }
          continue;
        }
        openBraces++;
      } else if (ch === "}" && openBraces > 0) openBraces--;
      literal += ch;
      pos++;
    }
    if (literal) nodes.push(literal);
    return nodes;
  }

  // The token starting here, its own text when it's faulty, or null when the
  // brace isn't the start of one.
  function readToken(): TemplateNode | null {
    const start = pos;
    const opening = /\{\s*([a-z]+|\d+)\s*(?:#\s*([a-z\d]*)\s*)?([:}]?)/iy;
    opening.lastIndex = pos;
    const match = opening.exec(text);
    if (!match) return null;
    const name = match[1]!.toLowerCase();
    const known = isTyped(name) || Object.hasOwn(PARAMS, name);
    const [, , pick, after] = match;
    if (!after && !known) return null;

    const style = isTyped(name) ? "text" : (PARAMS[name] ?? "text");
    const params: TemplateNode[][] = [];
    let closed = after === "}";
    pos = opening.lastIndex;
    if (after === ":") {
      do {
        params.push(read(true, SEPARATORS[style]));
        closed = text[pos] === "}";
        pos++;
      } while (!closed && pos < text.length);
      pos = Math.min(pos, text.length);
    }
    const raw = text.slice(start, pos);
    const problem = closed
      ? known
        ? (checkPick(name, pick, params) ?? checkToken(name, params, style))
        : `{${name}} isn't a token.`
      : `{${name} is missing its closing }.`;
    if (!problem) return pick === undefined ? { name, params } : { name, params, pick: Number(pick) };
    problems.add(problem);
    return raw;
  }

  const nodes = read(false);
  for (const problem of linkNumbered(allTokens(nodes))) problems.add(problem);
  return { nodes, problems: [...problems] };
}

function checkPick(name: string, pick: string | undefined, params: TemplateNode[][]): string | null {
  if (pick === undefined) return null;
  if (!NUMBERED.includes(name)) {
    return `{${name}} can't have a # number. Only random idols, groups and people can, like {idol#1}.`;
  }
  if (!/^[1-9]$/.test(pick)) return `{${name}#} takes a number from 1 to 9, like {${name}#1}.`;
  // Numbered tokens are settled before the rest of the message, and {ai} after.
  const usesAi = params.flatMap(allTokens).some((t) => t.name === "ai");
  return usesAi ? "{ai} can't go inside a numbered token." : null;
}

// Numbered tokens that need each other, as in {idol#1:{bias#1}} with
// {bias#1:{idol#1}}, so that none of them can be settled first.
function findCircle(given: Map<string, TemplateNode[][]>): string[] | null {
  const done = new Set<string>();
  const follow = (key: string, path: string[]): string[] | null => {
    if (path.includes(key)) return path.slice(path.indexOf(key));
    if (done.has(key)) return null;
    for (const inside of (given.get(key) ?? []).flatMap(allTokens)) {
      const circle = inside.pick ? follow(numbered(inside), [...path, key]) : null;
      if (circle) return circle;
    }
    done.add(key);
    return null;
  };
  for (const key of given.keys()) {
    const circle = follow(key, []);
    if (circle) return circle;
  }
  return null;
}

// A parameter given to one {idol#1} goes for all of them. Returns what's wrong
// between tokens that are each fine alone.
function linkNumbered(tokens: TokenNode[]): string[] {
  const problems = new Set<string>();
  const given = new Map<string, TemplateNode[][]>();
  for (const token of tokens) {
    if (!token.pick || token.params.length === 0) continue;
    const key = numbered(token);
    const other = given.get(key);
    if (other && JSON.stringify(other) !== JSON.stringify(token.params)) {
      problems.add(`{${key}} is given two different ${token.name === "idol" ? "groups" : "fallbacks"}.`);
    }
    given.set(key, token.params);
  }
  for (let circle = findCircle(given); circle; circle = findCircle(given)) {
    const names = circle.map((key) => `{${key}}`);
    problems.add(
      names.length === 1
        ? `${names[0]} can't go inside itself.`
        : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} go inside each other, so none can be picked first.`,
    );
    for (const key of circle) given.delete(key);
  }
  for (const token of tokens) {
    if (token.pick) token.params = given.get(numbered(token)) ?? [];
  }
  if (tokens.filter((t) => t.name === "ai").length > MAX_AI_TOKENS) {
    problems.add(`A response can have at most ${MAX_AI_TOKENS} {ai} tokens.`);
  }
  // Again, now that a {bias#1} may have a fallback written elsewhere.
  for (const token of tokens) {
    const problem =
      token.name === "ai"
        ? checkAiPrompt(token.params[0]!)
        : token.name === "daily"
          ? checkDaily(token.params[0]!)
          : null;
    if (problem) problems.add(problem);
  }
  return [...problems];
}

function checkDaily(content: TemplateNode[]): string | null {
  const person = allTokens(content).find((t) => PEOPLE.includes(t.name));
  return person
    ? `{${person.name}} can't go inside {daily}, because who's around changes through the day.`
    : null;
}

function checkAiPrompt(prompt: TemplateNode[]): string | null {
  const unsafe = viewerWritten(prompt);
  return (
    unsafe &&
    `{${unsafe.name}} can't go in what {ai} is asked for, because viewers could use it to make the bot say anything.`
  );
}

function checkToken(name: string, params: TemplateNode[][], style: ParamStyle): string | null {
  const blank = params.some((p) => plainText(p) === "");
  const inside = params.flatMap(allTokens);
  if (["ai", "daily", "idol", "number"].includes(name) && inside.some((t) => t.name === "ai")) {
    return name === "daily"
      ? "{ai} can't go inside {daily}, because it writes something new every time."
      : `{ai} can't go inside {${name}}.`;
  }
  if (isTyped(name)) {
    return Number(name) >= 1 && Number(name) <= 9 ? null : "Typed words are numbered from {1} to {9}.";
  }
  if (style === "none" && params.length > 0) return `{${name}} doesn't take anything after it.`;
  if (name === "number" && params.length > 0) {
    const bounds = params.map(plainText);
    if (bounds.length !== 2 || bounds.some((b) => b !== null && !INTEGER.test(b))) {
      return "{number} takes two whole numbers, like {number:1,6}.";
    }
    const [low, high] = bounds;
    if (low && high && Number(low) > Number(high)) return "{number} needs the lower number first.";
  }
  if (name === "pick") {
    if (params.length === 0) return "{pick} needs a list, like {pick:pizza, ramen}.";
    if (blank) return "{pick} has an empty item in its list.";
  }
  if (name === "idol") {
    if (blank) return "{idol:} needs a group, like {idol:aespa}.";
  }
  if (name === "ai") {
    const [prompt, ...backups] = params;
    if (!prompt || plainText(prompt) === "") return "{ai} needs a description, like {ai:a silly gift}.";
    if (backups.length > 1) return "{ai} takes only one backup after a |.";
    return checkAiPrompt(prompt);
  }
  if (name === "daily") {
    if (params.length === 0 || blank) return "{daily} needs something inside, like {daily:{idol}}.";
    return checkDaily(params[0]!);
  }
  return null;
}

// How much of a response is always there, whatever its tokens turn into.
export function fixedLength(nodes: TemplateNode[]): number {
  return nodes.reduce((sum, n) => sum + (typeof n === "string" ? n.length : 0), 0);
}

export function usesToken(nodes: TemplateNode[], name: string): boolean {
  return allTokens(nodes).some((t) => t.name === name);
}

// Groups written into "{idol:…}" that match nothing. Viewers' own are looked up
// as they're typed, so those aren't checked.
export function unknownGroups(nodes: TemplateNode[], index: IdolIndex): string[] {
  const names = allTokens(nodes)
    .filter((t) => t.name === "idol" && t.params[0])
    .map((t) => plainText(t.params[0]!))
    .filter((name): name is string => name !== null && findMembers(index, name) === null);
  return [...new Set(names)];
}

// A group's current members, or everyone who was in it if none are. Null when
// no act goes by that name.
function findMembers(index: IdolIndex, name: string): IndexMember[] | null {
  // The lookup below ignores symbols, which would make MAMAMOO+ MAMAMOO.
  let act = index.acts.find((a) => a.kind === "GROUP" && a.name.toLowerCase() === name.toLowerCase());
  if (!act) {
    const found = resolveTarget(index, name, null);
    if (found.kind === "match") return [found.target.member];
    if (found.kind === "choose") return found.options.map((o) => o.member);
    if (found.kind !== "needIdol") return null;
    act = found.act;
  }
  if (act.members.length === 0) return null;
  const current = act.members.filter((m) => m.current);
  return current.length > 0 ? current : act.members;
}

// Where the values come from. Functions, so nothing is looked up for a token
// that isn't there.
export interface TokenSources {
  user: string;
  args: readonly string[]; // the words typed after the command
  random(): number; // from 0 up to 1
  idols(): Promise<IdolIndex>;
  biases(): Promise<BiasPick[]>;
  // Names of other people: who chatted recently, who's watching, who follows.
  chatters(): string[];
  viewers(): Promise<string[]>;
  followers(): Promise<string[]>;
  count(): Promise<number>;
  points(): Promise<number>;
  uptime(): Promise<string>;
  // A few words that fit the description, for the BLANK in the message. Null
  // when there are none to be had.
  ai(description: string, message: string): Promise<string | null>;
  // The same for one person, in one command, all day.
  dailySeed(): Promise<string>;
  // Applied to names, so that one like "IZ*ONE" can't turn into formatting.
  escape?(name: string): string;
}

// Thrown when the AI gave nothing and the response has no backup for it.
export class NoAiAnswerError extends Error {}

const LINK = /(?:https?:\/\/|www\.)\S+|(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:[:/?#]\S*)?/giu;

// A stream of numbers from 0 up to 1 that's always the same for one seed.
function seededRandom(seed: string): () => number {
  let n = 0;
  return () => createHash("sha256").update(`${seed}:${n++}`).digest().readUInt32BE(0) / 2 ** 32;
}

interface Scope {
  random(): number;
  // What has come up already, so "{idol} and {idol}" is two different idols.
  used: Set<string>;
}

// Fills in a response. What viewers type goes in as plain text: tokens in it
// aren't replaced and links are taken out, since the bot may be a moderator
// whose messages skip Twitch's own filters. The result is cut to maxLength, and
// is empty when there's nothing to say.
export async function renderTemplate(
  nodes: TemplateNode[],
  sources: TokenSources,
  maxLength: number,
): Promise<string> {
  const escape = sources.escape ?? ((s: string) => s);
  const tokens = allTokens(nodes);
  const dailies = tokens.filter((t) => t.name === "daily");
  // Groups that an idol is picked from, as in {idol:{group#1}}. Some groups have
  // no members listed, so they won't do here.
  const needMembers = new Set(
    tokens
      .filter((t) => t.name === "idol")
      .flatMap((t) => t.params.flatMap(allTokens))
      .map((t) => (t.pick ? numbered(t) : t)),
  );
  const lastTyped = Math.max(0, ...tokens.filter((t) => isTyped(t.name)).map((t) => Number(t.name)));
  // Some chat apps add an invisible "word" so the same message can be sent twice.
  const args = sources.args.filter((w) => stripInvisible(w) !== "").map((w) => w.replace(LINK, "[link]"));
  const typedPieces = new Set<string>();
  const normal: Scope = { random: sources.random, used: new Set() };
  const dailyUsed = new Set<string>();
  const picked = new Map<string, Promise<string>>(); // what each {idol#1} and such is
  // Numbered tokens that {daily} uses anywhere, so they stay the same all day.
  const inDaily = new Set(dailies.flatMap((d) => d.params.flatMap(allTokens)).map(numbered));
  let blankMessage = ""; // the message around the {ai} being filled in

  function choose<T>(pool: readonly T[], key: (item: T) => string, scope: Scope): T | undefined {
    const fresh = pool.filter((item) => !scope.used.has(key(item)));
    // In a fixed order, so {daily} finds the same one behind the same number.
    const from = [...(fresh.length > 0 ? fresh : pool)].sort((a, b) => (key(a) < key(b) ? -1 : 1));
    const item = from[Math.floor(scope.random() * from.length)];
    if (item !== undefined) scope.used.add(key(item));
    return item;
  }

  async function fill(parts: TemplateNode[], scope: Scope): Promise<string> {
    let out = "";
    // In order rather than all at once, so what's been used is known.
    for (const part of parts) out += typeof part === "string" ? part : await value(part, scope);
    return out;
  }
  const param = async (token: TokenNode, i: number, scope: Scope) =>
    token.params[i] ? (await fill(token.params[i], scope)).trim() : "";

  function chooseIdol(pool: readonly IndexMember[], scope: Scope): string {
    const people = [...new Map(pool.map((m) => [m.idolId, m])).values()];
    const idol = choose(people, (m) => `idol:${m.idolId}`, scope);
    return idol ? escape(idol.stageName) : "no one";
  }

  // Always a name as plain text, never a mention, so nobody is pinged.
  function choosePerson(names: readonly string[], scope: Scope): string {
    return escape(choose(names, (name) => `person:${name}`, scope) ?? sources.user);
  }

  // What a numbered token is, rolled the first time it's needed. Others inside it
  // are settled on the way, which ends because there are no circles.
  function settle(token: TokenNode): Promise<string> {
    const key = numbered(token);
    let value = picked.get(key);
    if (!value) {
      value = (async () => {
        const scope = inDaily.has(key)
          ? { random: seededRandom(`${await sources.dailySeed()}:${key}`), used: dailyUsed }
          : normal;
        // No more than could be shown, or fallbacks that each repeat another
        // would grow without end.
        return (await roll(token, scope)).slice(0, maxLength + 1);
      })();
      picked.set(key, value);
    }
    return value;
  }

  // Settles the numbered tokens before anything else, always in the same order,
  // so it doesn't matter where {daily} comes.
  async function pickNumbered(): Promise<void> {
    const byKey = new Map(tokens.filter((t) => t.pick).map((t) => [numbered(t), t]));
    const order = (t: TokenNode) => `${PARAMS[t.name] === "none" ? 0 : 1}${numbered(t)}`;
    for (const token of [...byKey.values()].sort((a, b) => (order(a) < order(b) ? -1 : 1))) {
      await settle(token);
    }
  }

  // The whole response. {ai} comes last, because it's shown the rest.
  async function fillResponse(): Promise<string> {
    const waiting = nodes.map((n) => usesToken([n], "ai"));
    const filled: string[] = [];
    for (const [i, node] of nodes.entries()) filled[i] = waiting[i] ? "" : await fill([node], normal);

    for (const [i, node] of nodes.entries()) {
      if (!waiting[i]) continue;
      blankMessage = unescaped(
        nodes
          .map((other, j) => {
            if (j === i) return BLANK;
            const written = viewerWritten([other]);
            if (written) return isTyped(written.name) ? "something" : "someone";
            return waiting[j] ? "something" : filled[j];
          })
          .join(""),
      );
      filled[i] = await fill([node], normal);
      waiting[i] = false;
    }
    return filled.join("");
  }

  async function value(token: TokenNode, scope: Scope): Promise<string> {
    return token.pick ? settle(token) : roll(token, scope);
  }

  async function roll(token: TokenNode, scope: Scope): Promise<string> {
    if (isTyped(token.name)) {
      const n = Number(token.name);
      const typed = n === lastTyped ? args.slice(n - 1).join(" ") : (args[n - 1] ?? "");
      if (!typed) return param(token, 0, scope);
      typedPieces.add(typed);
      return typed;
    }

    switch (token.name) {
      case "user":
        return escape(sources.user);
      case "idol": {
        const index = await sources.idols();
        const group = unescaped(await param(token, 0, scope));
        // A viewer's group that isn't known means any idol will do.
        const members = group ? findMembers(index, group) : null;
        return chooseIdol(members ?? index.acts.flatMap((a) => a.members), scope);
      }
      case "group": {
        const needsMembers = needMembers.has(token.pick ? numbered(token) : token);
        const groups = (await sources.idols()).acts.filter(
          (a) => a.kind === "GROUP" && (!needsMembers || a.members.length > 0),
        );
        const act = choose(groups, (a) => `group:${a.id}`, scope);
        return act ? escape(act.name) : "no one";
      }
      case "groupidol": {
        const pairs = (await sources.idols()).acts.flatMap((act) =>
          act.members.map((member) => ({ act, member })),
        );
        const pair = choose(pairs, (p) => `idol:${p.member.idolId}`, scope);
        return pair ? escape(pairLabel(pair.act, pair.member)) : "no one";
      }
      case "number": {
        const [low, high] = await Promise.all(
          DEFAULT_RANGE.map(async (fallback, i) => {
            const text = await param(token, i, scope);
            return INTEGER.test(text) ? Number(text) : fallback;
          }),
        );
        // Only out of order when a bound came from a token.
        const [min, max] = [Math.min(low!, high!), Math.max(low!, high!)];
        return String(min + Math.floor(scope.random() * (max - min + 1)));
      }
      case "pick": {
        if (token.params.length > 1) {
          return param(token, Math.floor(scope.random() * token.params.length), scope);
        }
        // A single item may turn out to be a list, as with {pick:{1}}.
        const items = (await param(token, 0, scope)).split(",").map((s) => s.trim());
        const filled = items.filter(Boolean);
        const item = filled[Math.floor(scope.random() * filled.length)] ?? "";
        if (item) typedPieces.add(item);
        return item;
      }
      case "bias": {
        const [picks, index] = await Promise.all([sources.biases(), sources.idols()]);
        const byId = new Map(index.acts.flatMap((a) => a.members).map((m) => [m.idolId, m]));
        const pool = picks.map((p) => byId.get(p.idolId)).filter((m) => m !== undefined);
        if (pool.length > 0) return chooseIdol(pool, scope);
        return (await param(token, 0, scope)) || "no one yet";
      }
      case "daily": {
        const seed = `${await sources.dailySeed()}:${dailies.indexOf(token)}`;
        // Kept apart from the other tokens, whose picks differ every time.
        return param(token, 0, { random: seededRandom(seed), used: dailyUsed });
      }
      case "ai": {
        const answer = await sources.ai(unescaped(await param(token, 0, scope)), blankMessage);
        if (!answer) {
          if (token.params[1]) return param(token, 1, scope);
          throw new NoAiAnswerError("The AI gave no answer");
        }
        const text = escape(answer.replace(LINK, "[link]"));
        // No more trusted to start a message than what a viewer typed.
        typedPieces.add(text);
        return text;
      }
      case "chatter":
        return choosePerson(sources.chatters(), scope);
      case "viewer":
        return choosePerson(await sources.viewers(), scope);
      case "follower":
        return choosePerson(await sources.followers(), scope);
      case "count":
        return String(await sources.count());
      case "points":
        return String(await sources.points());
      case "uptime":
        return sources.uptime();
      default:
        return "";
    }
  }

  await pickNumbered();
  let result = (await fillResponse()).trim();
  // A message that starts with what someone typed, or the AI wrote, could otherwise be a command
  // to Twitch or another bot, sent with this bot's moderator powers.
  if ([...typedPieces].some((typed) => result.startsWith(typed))) {
    result = result.replace(/^[\s!/.]+/, "");
  }
  const characters = [...result];
  if (result.length <= maxLength) return result;
  while (characters.join("").length > maxLength - 1) characters.pop();
  return `${characters.join("").trimEnd()}…`;
}

// Without the backslashes that escape a name's formatting.
function unescaped(text: string): string {
  return text.replace(/\\([^\p{L}\p{N}\s])/gu, "$1").trim();
}

function pairLabel(act: IndexAct, member: IndexMember): string {
  return formatPull({
    idolId: member.idolId,
    actId: act.id,
    idolStageName: member.stageName,
    actName: act.name,
    actKind: act.kind,
  });
}
