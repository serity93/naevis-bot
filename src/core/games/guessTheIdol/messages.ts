import type { GuessTheIdolConfig } from "./config.js";
import type { Standing } from "./logic.js";

// Everything Guess the Idol says in chat, in one place.

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

const PLACES = ["🥇", "🥈", "🥉"];

export const guessTheIdolMessages = {
  starting: (c: GuessTheIdolConfig) =>
    `Guess the Idol${c.requireAct ? " (Hard mode)" : ""} is starting: ${plural(c.rounds, "round")}! ${
      c.requireAct
        ? `Type the idol's name and the group they're in for that picture, and nothing else, like "aespa Karina". For a soloist, just the name.`
        : "Type just the idol's name in chat."
    } ${
      c.scoring === "everyone"
        ? "Everyone who gets it scores, and the first scores most. I won't say in chat who's right, so look for your name on stream!"
        : "First right answer wins the round, and guess as often as you like!"
    }`,

  roundStart: (round: number, total: number, seconds: number, requireAct: boolean) =>
    `Round ${round}/${total}: who is this? ${requireAct ? "Group and idol! " : ""}You have ${seconds} seconds!`,

  win: (round: number, winner: string, answer: string, points: number) =>
    `${winner} wins round ${round} for ${plural(points, "point")}! It was ${answer}.`,

  // Everyone can score: who was first, and how many got it after them.
  firstOf: (round: number, first: string, answer: string, points: number, others: number) =>
    `${first} got round ${round} first for ${plural(points, "point")}! It was ${answer}.${
      others > 0 ? ` ${others} more got it too!` : ""
    }`,

  nobody: (answer: string) => `Nobody got it... It was ${answer}.`,

  gameOver: (table: readonly Standing[]) => {
    const champion = table[0];
    if (!champion) return "Game over! Nobody scored this time.";
    const podium = table
      .slice(0, 3)
      .map((s, i) => `${PLACES[i]} ${s.name} (${s.points})`)
      .join(" ");
    return `Game over! The champion is ${champion.name} with ${plural(champion.points, "point")}! ${podium}`;
  },

  stopped: () => "Guess the Idol was stopped.",
};
