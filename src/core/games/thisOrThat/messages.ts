import type { ThisOrThatConfig } from "./config.js";

// Everything This or That says in chat, in one place.

// "a 10 second round", but "an 8 second round" and "an 18 second round".
function article(n: number): string {
  return /^(8|11$|18$)/.test(String(n)) ? "an" : "a";
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export const thisOrThatMessages = {
  starting: (c: ThisOrThatConfig, theme: string | null) =>
    `This or That${theme ? `: ${theme}` : ""}${c.mode === "elimination" ? " (Elimination)" : ""} is starting: ${plural(c.rounds, "round")}! Type 1 or 2 in chat to vote, and vote again to change your mind. If Twitch won't let you send the same vote twice, type 11 or 22 instead.`,

  roundStart: (round: number, total: number, seconds: number, one: string, two: string) =>
    `Round ${round}/${total}: ${article(seconds)} ${seconds} second round has started! Type 1 for ${one} or 2 for ${two}!`,

  win: (round: number, name: string, percent: number, votes: number) =>
    `${name} wins round ${round} with ${percent}% (${plural(votes, "vote")})!`,

  tiebreakStart: (votesEach: number) =>
    votesEach === 0
      ? "Nobody voted, so a winner is being picked at random..."
      : `It's a tie at ${plural(votesEach, "vote")} each! Picking a winner at random...`,

  tiebreakWin: (round: number, name: string) => `${name} wins round ${round} on the tiebreak!`,

  tie: (round: number, votesEach: number) =>
    votesEach === 0
      ? `Nobody voted in round ${round}, so it's a tie!`
      : `Round ${round} is a tie at ${plural(votesEach, "vote")} each!`,

  gameOverChampion: (name: string, streak: number) =>
    streak > 1
      ? `Game over! The champion is ${name}, with ${streak} wins in a row!`
      : `Game over! The champion is ${name}!`,

  gameOver: () => "Game over! Thanks for voting!",

  stopped: () => "This or That was stopped.",
};
