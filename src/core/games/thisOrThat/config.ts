import { z } from "zod";

export const THIS_OR_THAT_LIMITS = {
  rounds: { min: 1, max: 50 },
  roundSeconds: { min: 5, max: 120 },
  pauseSeconds: { min: 3, max: 30 },
} as const;

// How one game of This or That is played, as picked on the Games page.
export const thisOrThatConfigSchema = z.object({
  // normal: two new idols every round. elimination: the winner stays on and
  // the loser is replaced, until one champion is left.
  mode: z.enum(["normal", "elimination"]),
  rounds: z.number().int().min(THIS_OR_THAT_LIMITS.rounds.min).max(THIS_OR_THAT_LIMITS.rounds.max),
  // How long each round takes votes.
  roundSeconds: z
    .number()
    .int()
    .min(THIS_OR_THAT_LIMITS.roundSeconds.min)
    .max(THIS_OR_THAT_LIMITS.roundSeconds.max),
  // How long the result stays up before the next round.
  pauseSeconds: z
    .number()
    .int()
    .min(THIS_OR_THAT_LIMITS.pauseSeconds.min)
    .max(THIS_OR_THAT_LIMITS.pauseSeconds.max),
  // Shows only how many have voted until the round ends, so nobody just
  // follows the side that's ahead.
  hidePercentages: z.boolean(),
  // Limits the idols to these acts. Empty means every act.
  actIds: z.array(z.string().min(1)).max(500),
});

export type ThisOrThatConfig = z.infer<typeof thisOrThatConfigSchema>;
export type ThisOrThatMode = ThisOrThatConfig["mode"];

// The same game with songs in place of idols.
export const songsConfigSchema = thisOrThatConfigSchema.extend({
  // required: only acts with an image or clip of any member, so every card has
  // a picture. optional: every act, some with just text. none: just text.
  pictures: z.enum(["required", "optional", "none"]),
});

export type SongsConfig = z.infer<typeof songsConfigSchema>;

export const DEFAULT_THIS_OR_THAT_CONFIG: ThisOrThatConfig = {
  mode: "normal",
  rounds: 10,
  roundSeconds: 10,
  pauseSeconds: 5,
  hidePercentages: false,
  actIds: [],
};

export const DEFAULT_SONGS_CONFIG: SongsConfig = { ...DEFAULT_THIS_OR_THAT_CONFIG, pictures: "required" };
