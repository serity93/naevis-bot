import { z } from "zod";

export const NAME_SCRAMBLE_LIMITS = {
  rounds: { min: 1, max: 50 },
  roundSeconds: { min: 5, max: 180 },
  pauseSeconds: { min: 3, max: 30 },
} as const;

// How one game of Name Scramble is played, as picked on the Games page.
export const nameScrambleConfigSchema = z.object({
  // What gets scrambled: a group's name, an idol's, or the two together. With
  // both, a soloist is just their own name.
  names: z.enum(["group", "idol", "both"]),
  // "normal": the group and idol are scrambled separately, and spaces stay
  // where they are. "hard": everything goes into one run with no spaces. Either
  // way, symbols are scrambled like letters.
  mode: z.enum(["normal", "hard"]),
  rounds: z.number().int().min(NAME_SCRAMBLE_LIMITS.rounds.min).max(NAME_SCRAMBLE_LIMITS.rounds.max),
  // How long each round takes guesses, unless someone gets it first.
  roundSeconds: z
    .number()
    .int()
    .min(NAME_SCRAMBLE_LIMITS.roundSeconds.min)
    .max(NAME_SCRAMBLE_LIMITS.roundSeconds.max),
  // How long the answer stays up before the next round.
  pauseSeconds: z
    .number()
    .int()
    .min(NAME_SCRAMBLE_LIMITS.pauseSeconds.min)
    .max(NAME_SCRAMBLE_LIMITS.pauseSeconds.max),
  // Whether a name needs a picture to reveal with the answer. "optional" lets
  // every name in the database come up.
  pictures: z.enum(["required", "optional"]),
  // Limits the names to these acts and their members. Empty means every act.
  actIds: z.array(z.string().min(1)).max(500),
});

export type NameScrambleConfig = z.infer<typeof nameScrambleConfigSchema>;
export type ScrambleNames = NameScrambleConfig["names"];
export type ScrambleMode = NameScrambleConfig["mode"];

export const DEFAULT_NAME_SCRAMBLE_CONFIG: NameScrambleConfig = {
  names: "both",
  mode: "normal",
  rounds: 10,
  roundSeconds: 30,
  pauseSeconds: 6,
  pictures: "required",
  actIds: [],
};
