import type { ThisOrThatMode } from "./config.js";

// The two sides, as indexes. Viewers see them as 1 and 2.
export type Side = 0 | 1;
export const SIDES: readonly Side[] = [0, 1];
export const VOTE_CHOICES = ["1", "2"] as const;
export type VoteChoice = (typeof VOTE_CHOICES)[number];

// Characters chat apps add to get round Twitch's rule against sending the
// same message twice in a row (Chatterino and 7TV append U+E0000, others use
// zero-width or blank characters), plus other invisible ones. Stripped before
// a message is read as a vote.
const INVISIBLE = /[\u{E0000}-\u{E007F}\u034F\u180E\u200B-\u200F\u2060-\u2064\uFEFF\u2800]/gu;

// The vote a chat message casts, or null when it isn't one. "1" and "2"
// count, and so do the variations viewers type when Twitch blocks them from
// repeating their last message: the digit repeated ("11", "222") and a
// trailing "!" or "." ("1!"). Anything else, like "12" or "2 minutes left",
// isn't a vote, so ordinary chat never counts as one.
export function parseVote(text: string): VoteChoice | null {
  const match = /^([12])\1*[!.]*$/.exec(text.replace(INVISIBLE, "").trim());
  return match ? (match[1] as VoteChoice) : null;
}

export function otherSide(side: Side): Side {
  return side === 0 ? 1 : 0;
}

export type RoundOutcome = "WIN" | "TIEBREAK" | "TIE";

export interface RoundResolution {
  outcome: RoundOutcome;
  // null only for a TIE.
  winner: Side | null;
}

// Who won a round. More votes wins. A tie, including nobody voting, stands in
// normal mode; in elimination someone has to stay on, so it's settled by a
// random pick.
export function resolveRound(
  votes: readonly [number, number],
  mode: ThisOrThatMode,
  rng: () => number = Math.random,
): RoundResolution {
  const [a, b] = votes;
  if (a !== b) return { outcome: "WIN", winner: a > b ? 0 : 1 };
  if (mode === "normal") return { outcome: "TIE", winner: null };
  return { outcome: "TIEBREAK", winner: rng() < 0.5 ? 0 : 1 };
}

// The idol holding the stage in elimination mode.
export interface Champion<T> {
  side: Side;
  entry: T;
  // Rounds won in a row since taking the stage.
  streak: number;
  // Who they beat, in order.
  defeated: T[];
}

// After a round with a winner: the champion carries on with one more win, or
// the challenger takes over with their first. The champion is always on the
// winning side, since only the loser is replaced.
export function advanceChampion<T>(
  champion: Champion<T> | null,
  winner: Side,
  entries: readonly [T, T],
): Champion<T> {
  const loser = entries[otherSide(winner)];
  if (champion && champion.side === winner) {
    return { ...champion, streak: champion.streak + 1, defeated: [...champion.defeated, loser] };
  }
  return { side: winner, entry: entries[winner], streak: 1, defeated: [loser] };
}

// How many rounds can be played before an idol has to appear twice: two new
// idols a round in normal mode, one new challenger a round in elimination.
export function roundsWithoutRepeats(distinctIdols: number, mode: ThisOrThatMode): number {
  if (distinctIdols < 2) return 0;
  return mode === "normal" ? Math.floor(distinctIdols / 2) : distinctIdols - 1;
}
