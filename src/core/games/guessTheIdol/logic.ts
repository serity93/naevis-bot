import { stripInvisible } from "../chatText.js";
import type { GuessMediaFilter, GuessTheIdolConfig } from "./config.js";

// --- Zooms ------------------------------------------------------------------

// Each round shows its picture three times: closest in, half way out, whole.
// A right answer is worth more the less of the picture was showing. When
// everyone can score, the first to get it earns one more than the rest. Points
// go by zoom rather than by place, so copying a name off the screen after the
// picture has zoomed out never pays like working it out did.
export const ZOOMS = [
  { scale: 4, first: 3, everyone: { first: 5, rest: 4 } },
  { scale: 2, first: 2, everyone: { first: 3, rest: 2 } },
  { scale: 1, first: 1, everyone: { first: 2, rest: 1 } },
] as const;

// What a right answer is worth at a zoom. isFirst: nobody has got it yet.
export function pointsAt(zoom: number, scoring: GuessTheIdolConfig["scoring"], isFirst: boolean): number {
  const { first, everyone } = ZOOMS[zoom]!;
  if (scoring === "first") return first;
  return isFirst ? everyone.first : everyone.rest;
}

// The point the zooms close in on, as fractions of the picture's width and
// height.
export interface Focus {
  x: number;
  y: number;
}

// A random point kept towards the middle, and a little above it, since that's
// where the idol usually is. Anywhere at all would open on bare background far
// more often.
export function pickFocus(rng: () => number = Math.random): Focus {
  // The mean of two draws, so the middle is likelier than the ends.
  const middling = () => (rng() + rng()) / 2;
  return { x: 0.25 + 0.5 * middling(), y: 0.2 + 0.5 * middling() };
}

// --- Pictures ----------------------------------------------------------------

// Moving files are gifs and video clips. Everything else counts as an image,
// WebP included, since its type doesn't say whether it moves.
export function isMoving(mimeType: string): boolean {
  return mimeType === "image/gif" || mimeType.startsWith("video/");
}

export function matchesMedia(mimeType: string, filter: GuessMediaFilter): boolean {
  return filter === "any" || (filter === "gif") === isMoving(mimeType);
}

// --- Guesses -----------------------------------------------------------------

// What two spellings of a name have in common: case, accents, spaces,
// punctuation and symbols don't matter, so "rose" is Rosé and "gidle" is
// (G)I-DLE.
export function guessKey(text: string): string {
  return stripInvisible(text)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");
}

function keysOf(names: readonly (string | null | undefined)[]): string[] {
  return [...new Set(names.filter((n): n is string => Boolean(n)).map(guessKey))].filter(Boolean);
}

export interface AnswerNames {
  // Everything the idol goes by.
  idol: readonly (string | null | undefined)[];
  // The act the picture is filed under.
  act: { kind: "GROUP" | "SOLO"; names: readonly (string | null | undefined)[] };
  // The names of every group the idol has been in, that one included.
  groups: readonly (string | null | undefined)[];
}

// Every guess that's right for a picture, as guessKey()s.
//
// Normally the idol's name is enough, and naming any group of theirs with it
// does no harm. With requireAct it has to come with the act this picture is
// filed under, before or after; another of their groups is wrong. A solo act
// has no group to name, so there the name alone is the full answer, and
// naming a group is wrong.
export function acceptedGuesses(names: AnswerNames, requireAct: boolean): Set<string> {
  const solo = names.act.kind === "SOLO";
  const idol = keysOf(solo ? [...names.idol, ...names.act.names] : names.idol);
  const groups = keysOf(requireAct ? (solo ? [] : names.act.names) : names.groups);
  const accepted = new Set<string>(requireAct && !solo ? [] : idol);
  for (const group of groups) {
    for (const name of idol) {
      accepted.add(group + name);
      accepted.add(name + group);
    }
  }
  return accepted;
}

// --- Scores ------------------------------------------------------------------

// One right answer that scored.
export interface Win {
  // Who, as something unique to them.
  key: string;
  name: string;
  points: number;
  // How long into the round it came.
  ms: number;
}

export interface Standing {
  place: number;
  key: string;
  name: string;
  points: number;
  wins: number;
  ms: number;
}

// Everyone who scored, best first. Level on points, whoever took less time over
// their right answers in all is ahead.
export function standings(wins: readonly Win[]): Standing[] {
  const byKey = new Map<string, Omit<Standing, "place">>();
  for (const w of wins) {
    const s = byKey.get(w.key) ?? { key: w.key, name: w.name, points: 0, wins: 0, ms: 0 };
    s.name = w.name;
    s.points += w.points;
    s.wins++;
    s.ms += w.ms;
    byKey.set(w.key, s);
  }
  return [...byKey.values()]
    .sort((a, b) => b.points - a.points || a.ms - b.ms)
    .map((s, i) => ({ place: i + 1, ...s }));
}
