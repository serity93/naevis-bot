import { z } from "zod";

export const GUESS_THE_IDOL_LIMITS = {
  rounds: { min: 1, max: 50 },
  roundSeconds: { min: 6, max: 180 },
  pauseSeconds: { min: 3, max: 30 },
} as const;

// How one game of Guess the Idol is played, as picked on the Games page.
export const guessTheIdolConfigSchema = z.object({
  rounds: z.number().int().min(GUESS_THE_IDOL_LIMITS.rounds.min).max(GUESS_THE_IDOL_LIMITS.rounds.max),
  // How long each round takes guesses, shared equally between the zooms.
  roundSeconds: z
    .number()
    .int()
    .min(GUESS_THE_IDOL_LIMITS.roundSeconds.min)
    .max(GUESS_THE_IDOL_LIMITS.roundSeconds.max),
  // How long the answer stays up before the next round.
  pauseSeconds: z
    .number()
    .int()
    .min(GUESS_THE_IDOL_LIMITS.pauseSeconds.min)
    .max(GUESS_THE_IDOL_LIMITS.pauseSeconds.max),
  // Still images, moving ones (gifs and clips), or both.
  media: z.enum(["any", "image", "gif"]),
  // Who can score in a round. "first": the first right answer wins and ends the
  // round. "everyone": the round runs its full time and everyone who gets it
  // scores. Games saved before there was a choice were all "first".
  scoring: z.enum(["first", "everyone"]).default("first"),
  // Hard mode: a guess has to name the act the picture is filed under as well
  // as the idol, so IZ*ONE Chaewon and LE SSERAFIM Chaewon are different
  // answers.
  requireAct: z.boolean(),
  // Limits the pictures to these acts. Empty means every act.
  actIds: z.array(z.string().min(1)).max(500),
});

export type GuessTheIdolConfig = z.infer<typeof guessTheIdolConfigSchema>;
export type GuessMediaFilter = GuessTheIdolConfig["media"];

export const DEFAULT_GUESS_THE_IDOL_CONFIG: GuessTheIdolConfig = {
  rounds: 10,
  roundSeconds: 30,
  pauseSeconds: 6,
  media: "any",
  scoring: "first",
  requireAct: false,
  actIds: [],
};
