import { guessKey } from "../guessTheIdol/logic.js";
import type { ScrambleMode } from "./config.js";

// A name is a list of parts: ["LE SSERAFIM", "Chaewon"], or just one for a
// group, a soloist, or an idol on their own.
export type NameParts = readonly string[];

// Everything but the spaces gets scrambled, symbols included: the * in IZ*ONE
// moves like a letter. Nobody has to type them, since guessKey() ignores them.
const SPACE = /\s/u;

// In capitals, because "Caehnow" would give away how the name starts.
function characters(text: string): string[] {
  return [...text.normalize("NFC").toUpperCase()];
}

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}

function mixed(text: string): boolean {
  return new Set(guessKey(text)).size > 1;
}

// False for a name whose letters only go one way, like "J". Moving a symbol
// alone wouldn't make it a puzzle.
export function canScramble(parts: NameParts, mode: ScrambleMode): boolean {
  return mode === "hard" ? mixed(parts.join("")) : parts.some(mixed);
}

const ATTEMPTS = 100;

// The lines to put on screen. Normal mode has one for each part, whose spaces
// stay where they were. Hard mode has one in all, with no spaces.
//
// avoid holds the guesses that are right, as guessKey()s: a short name can
// come out as itself, or as someone else with the same letters.
export function scramble(
  parts: NameParts,
  mode: ScrambleMode,
  avoid: { has(key: string): boolean } = new Set(),
  rng: () => number = Math.random,
): string[] {
  const attempt = () => {
    if (mode === "hard") {
      const all = characters(parts.join("")).filter((c) => !SPACE.test(c));
      return [shuffled(all, rng).join("")];
    }
    return parts.map((part) => {
      const all = characters(part);
      const mix = shuffled(
        all.filter((c) => !SPACE.test(c)),
        rng,
      );
      return all.map((c) => (SPACE.test(c) ? c : mix.pop()!)).join("");
    });
  };
  // The letters of each part have to change order, unless they can't: TA-RA is
  // no scramble of T-ARA.
  const whole = guessKey(parts.join(""));
  const changed = (lines: string[]) =>
    mode === "hard"
      ? guessKey(lines[0]!) !== whole
      : lines.every((line, i) => guessKey(line) !== guessKey(parts[i]!) || !mixed(parts[i]!));

  let fallback: string[] | null = null;
  for (let i = 0; i < ATTEMPTS; i++) {
    const lines = attempt();
    if (!changed(lines)) continue;
    if (!avoid.has(guessKey(lines.join("")))) return lines;
    fallback = lines;
  }
  return fallback ?? attempt();
}

// What two names have in common when their letters can be rearranged into each
// other: "Mia" and "Mai". In normal mode each part has to match by itself.
function lettersOf(parts: NameParts, mode: ScrambleMode): string {
  const sorted = (text: string) => [...guessKey(text)].sort().join("");
  return mode === "hard" ? sorted(parts.join("")) : parts.map(sorted).join("|");
}

// The right guesses for a name, each as a guessKey() with the name it spells.
export type RightAnswers = ReadonlyMap<string, string>;

// Finds the right answers for any name. Given every name there is, not only
// those in the game, so that nobody is told a real name that fits the letters
// is wrong. Parts can be typed in either order.
export function answerBook(
  names: readonly NameParts[],
  mode: ScrambleMode,
): (parts: NameParts) => RightAnswers {
  const byLetters = new Map<string, Map<string, string>>();
  const add = (parts: NameParts) => {
    const letters = lettersOf(parts, mode);
    const answers = byLetters.get(letters) ?? new Map<string, string>();
    for (const order of [parts, [...parts].reverse()]) {
      const key = guessKey(order.join(""));
      if (!answers.has(key)) answers.set(key, parts.join(" "));
    }
    byLetters.set(letters, answers);
  };
  names.forEach(add);
  return (parts) => byLetters.get(lettersOf(parts, mode)) ?? new Map();
}
