// Turns what a viewer typed or picked ("aespa", "Karina", a slug from
// autocomplete) into the act and idol a submission is for. Shared by /submit,
// the right-click form and the review page, so they all agree.
//
// Names are compared loosely: case, spacing, punctuation and full-width forms
// don't matter, and stage names, native names, slugs and aliases all count.
// An exact match beats a partial one, so "IVE" finds IVE and not every act
// with "ive" in its name.

import { prisma } from "../../db/client.js";

export interface IndexMember {
  idolId: string;
  slug: string;
  stageName: string;
  keys: string[]; // normalised names to match against
  current: boolean;
}

export interface IndexAct {
  id: string;
  slug: string;
  name: string;
  nativeName: string | null;
  kind: "GROUP" | "SOLO";
  disbanded: boolean;
  keys: string[];
  members: IndexMember[];
}

export interface IdolIndex {
  acts: IndexAct[];
  bySlug: Map<string, IndexAct>;
}

export interface Target {
  act: IndexAct;
  member: IndexMember;
}

export type Resolution =
  | { kind: "match"; target: Target }
  // Several fit; the viewer picks one. At most MAX_CHOICES.
  | { kind: "choose"; options: Target[] }
  // A group was named but not who in it.
  | { kind: "needIdol"; act: IndexAct }
  // Too many fit to list; the viewer should be more specific.
  | { kind: "tooMany" }
  | { kind: "empty" }
  // Not in the database (yet). act is set when the act is known and only the
  // idol isn't; the names are what was typed.
  | { kind: "request"; act: IndexAct | null; actName: string | null; idolName: string | null };

// Discord's cap on options in one dropdown.
export const MAX_CHOICES = 25;

export function normalise(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");
}

function keysOf(...names: (string | null | undefined)[]): string[] {
  return [...new Set(names.filter((n): n is string => Boolean(n)).map(normalise))].filter(Boolean);
}

// 2 for an exact match on any key, 1 for a partial one, 0 for none. A single
// character only ever matches exactly, or it would match nearly everything.
function score(keys: string[], query: string): number {
  if (keys.includes(query)) return 2;
  if (query.length >= 2 && keys.some((k) => k.includes(query))) return 1;
  return 0;
}

function best<T>(items: T[], scoreOf: (item: T) => number): T[] {
  let top = 0;
  let found: T[] = [];
  for (const item of items) {
    const s = scoreOf(item);
    if (s > top) {
      top = s;
      found = [item];
    } else if (s === top && s > 0) {
      found.push(item);
    }
  }
  return found;
}

function byName(a: Target, b: Target): number {
  // Current members before former ones, then A to Z by act and name.
  if (a.member.current !== b.member.current) return a.member.current ? -1 : 1;
  return a.act.name.localeCompare(b.act.name) || a.member.stageName.localeCompare(b.member.stageName);
}

export function resolveTarget(
  index: IdolIndex,
  actText: string | null | undefined,
  idolText: string | null | undefined,
): Resolution {
  const actQuery = actText?.trim() ?? "";
  const idolQuery = idolText?.trim() ?? "";
  if (!actQuery && !idolQuery) return { kind: "empty" };
  const request = (act: IndexAct | null): Resolution => ({
    kind: "request",
    act,
    actName: act ? act.name : actQuery || null,
    idolName: idolQuery || null,
  });

  let acts: IndexAct[] | null = null;
  if (actQuery) {
    const q = normalise(actQuery);
    acts = best(index.acts, (a) => score(a.keys, q));
    if (acts.length === 0) return request(null);
  }

  if (!idolQuery) {
    // Only an act: fine for a solo act, which has one person in it.
    const candidates = acts!;
    const solos: Target[] = candidates.flatMap((act) =>
      act.kind === "SOLO" && act.members.length === 1 ? [{ act, member: act.members[0]! }] : [],
    );
    if (candidates.length === 1) {
      return solos.length === 1
        ? { kind: "match", target: solos[0]! }
        : { kind: "needIdol", act: candidates[0]! };
    }
    if (solos.length === candidates.length) return choose(solos);
    return { kind: "needIdol", act: candidates[0]! };
  }

  const q = normalise(idolQuery);
  const pool = acts ?? index.acts;
  const targets: Target[] = pool.flatMap((act) => act.members.map((member) => ({ act, member })));
  const found = best(targets, (t) =>
    // A solo act's name counts for its member: "IU" is the act as much as the person.
    Math.max(score(t.member.keys, q), t.act.kind === "SOLO" ? score(t.act.keys, q) : 0),
  );
  if (found.length === 0) return request(acts?.length === 1 ? acts[0]! : null);
  return choose(found);
}

function choose(options: Target[]): Resolution {
  if (options.length === 1) return { kind: "match", target: options[0]! };
  if (options.length > MAX_CHOICES) return { kind: "tooMany" };
  return { kind: "choose", options: [...options].sort(byName) };
}

export function targetLabel(target: Target): string {
  return target.act.kind === "SOLO" && normalise(target.act.name) === normalise(target.member.stageName)
    ? target.act.name
    : `${target.act.name} ${target.member.stageName}`;
}

// --- Autocomplete --------------------------------------------------------------

export interface Suggestion {
  name: string; // what Discord shows, at most 100 characters
  value: string; // what the command receives: a slug, or the typed text
}

const clip = (text: string, max = 100) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function notListed(typed: string): Suggestion {
  return { name: clip(`➕ Not listed: ${typed}`), value: clip(typed) };
}

export function suggestActs(index: IdolIndex, typed: string): Suggestion[] {
  const q = normalise(typed);
  const ranked = index.acts
    .map((act) => ({ act, s: q ? score(act.keys, q) : 1 }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || a.act.name.localeCompare(b.act.name));
  const exact = ranked.some((r) => r.s === 2);
  const room = q && !exact ? MAX_CHOICES - 1 : MAX_CHOICES;
  const suggestions = ranked.slice(0, room).map(({ act }) => ({
    name: clip(
      [
        act.name,
        act.nativeName && act.nativeName !== act.name ? `(${act.nativeName})` : null,
        "·",
        act.kind === "SOLO" ? "Solo" : "Group",
      ]
        .filter(Boolean)
        .join(" "),
    ),
    value: act.slug,
  }));
  if (q && !exact) suggestions.push(notListed(typed.trim()));
  return suggestions;
}

// Members of the act already chosen, or of whatever the typed act resolves to.
export function suggestMembers(index: IdolIndex, actValue: string, typed: string): Suggestion[] {
  const q = normalise(typed);
  const act =
    index.bySlug.get(actValue) ??
    (actValue ? best(index.acts, (a) => score(a.keys, normalise(actValue))) : []).at(0) ??
    null;
  if (!act) return q ? [notListed(typed.trim())] : [];
  const ranked = act.members
    .map((member) => ({ member, s: q ? score(member.keys, q) : 1 }))
    .filter((r) => r.s > 0)
    .sort(
      (a, b) =>
        b.s - a.s ||
        Number(b.member.current) - Number(a.member.current) ||
        a.member.stageName.localeCompare(b.member.stageName),
    );
  const exact = ranked.some((r) => r.s === 2);
  const room = q && !exact ? MAX_CHOICES - 1 : MAX_CHOICES;
  const suggestions = ranked.slice(0, room).map(({ member }) => ({
    name: clip(member.current || act.disbanded ? member.stageName : `${member.stageName} (former member)`),
    value: member.slug,
  }));
  if (q && !exact) suggestions.push(notListed(typed.trim()));
  return suggestions;
}

// --- Loading -------------------------------------------------------------------

// Autocomplete asks on every keystroke, so the index is kept briefly rather
// than read each time. A minute is short enough that a new idol shows up
// soon after it's added in the portal.
const INDEX_TTL_MS = 60_000;
let cached: { at: number; index: IdolIndex } | null = null;

export function buildIndex(
  acts: {
    id: string;
    slug: string;
    name: string;
    nativeName: string | null;
    kind: "GROUP" | "SOLO";
    disbandDate: Date | null;
    aliases: { alias: string }[];
    memberships: {
      leaveDate: Date | null;
      idol: {
        id: string;
        slug: string;
        stageName: string;
        nativeStageName: string | null;
        aliases: { alias: string }[];
      };
    }[];
  }[],
): IdolIndex {
  const indexed = acts.map((act): IndexAct => {
    // A rejoining member has two memberships; they're one person here, current
    // if either stint is.
    const members = new Map<string, IndexMember>();
    for (const m of act.memberships) {
      const existing = members.get(m.idol.id);
      if (existing) {
        existing.current ||= m.leaveDate === null;
        continue;
      }
      members.set(m.idol.id, {
        idolId: m.idol.id,
        slug: m.idol.slug,
        stageName: m.idol.stageName,
        keys: keysOf(
          m.idol.slug,
          m.idol.stageName,
          m.idol.nativeStageName,
          ...m.idol.aliases.map((a) => a.alias),
        ),
        current: m.leaveDate === null,
      });
    }
    return {
      id: act.id,
      slug: act.slug,
      name: act.name,
      nativeName: act.nativeName,
      kind: act.kind,
      disbanded: act.disbandDate !== null,
      keys: keysOf(act.slug, act.name, act.nativeName, ...act.aliases.map((a) => a.alias)),
      members: [...members.values()],
    };
  });
  return { acts: indexed, bySlug: new Map(indexed.map((a) => [a.slug, a])) };
}

export async function loadIdolIndex(options: { fresh?: boolean } = {}): Promise<IdolIndex> {
  const now = Date.now();
  if (!options.fresh && cached && now - cached.at < INDEX_TTL_MS) return cached.index;
  const acts = await prisma.act.findMany({
    select: {
      id: true,
      slug: true,
      name: true,
      nativeName: true,
      kind: true,
      disbandDate: true,
      aliases: { select: { alias: true } },
      memberships: {
        select: {
          leaveDate: true,
          idol: {
            select: {
              id: true,
              slug: true,
              stageName: true,
              nativeStageName: true,
              aliases: { select: { alias: true } },
            },
          },
        },
      },
    },
    orderBy: { name: "asc" },
  });
  const index = buildIndex(acts);
  cached = { at: now, index };
  return index;
}
