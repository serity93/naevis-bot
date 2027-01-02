import type { Standing } from "../guessTheIdol/logic.js";
import { guessTheIdolMessages } from "../guessTheIdol/messages.js";
import type { NameScrambleConfig, ScrambleNames } from "./config.js";

// Everything Name Scramble says in chat, in one place. The scrambled letters
// aren't in it: chat gets a message seconds before the stream shows the round,
// so it would be won before most viewers saw it.

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

const WHAT: Record<ScrambleNames, string> = {
  group: "group name",
  idol: "idol name",
  both: "group and idol",
};

export const nameScrambleMessages = {
  starting: (c: NameScrambleConfig) =>
    `Name Scramble${c.mode === "hard" ? " (Hard mode)" : ""} is starting: ${plural(c.rounds, "round")}! Unscramble the ${
      WHAT[c.names]
    } on stream and type just the answer in chat${
      c.names === "both" ? `, like "aespa Karina". For a soloist, just the name` : ""
    }. First right answer wins the round, and guess as often as you like!`,

  roundStart: (round: number, total: number, seconds: number, names: ScrambleNames) =>
    `Round ${round}/${total}: unscramble the ${WHAT[names]}! You have ${seconds} seconds!`,

  // also: another name with the same letters, when that's what they typed.
  win: (round: number, winner: string, answer: string, also: string | null) =>
    `${winner} wins round ${round}! It was ${answer}${also ? `, and ${also} fits too` : ""}.`,

  nobody: (answer: string) => `Nobody got it... It was ${answer}.`,

  gameOver: (table: readonly Standing[]) => guessTheIdolMessages.gameOver(table),

  stopped: () => "Name Scramble was stopped.",
};
