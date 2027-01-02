import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/client.js";
import type { GuessTheIdolConfig } from "../games/guessTheIdol/config.js";
import type { NameScrambleConfig } from "../games/nameScramble/config.js";
import type { SongsConfig, ThisOrThatConfig } from "../games/thisOrThat/config.js";
import type { RarityWeights } from "../idols/rarity.js";

// The roles that count as moderator, VIP and subscriber for custom commands,
// per Discord server id.
export type DiscordCommandRoles = Record<string, { moderator?: string; vip?: string; subscriber?: string }>;

// Every runtime setting and the shape of its value. A key is added here
// before it's used anywhere, so a typo is a type error rather than a setting
// that silently never loads.
export interface SettingValues {
  // The channel point reward that triggers a bias pull. Created by the bot,
  // because Twitch only lets the app that created a reward settle its
  // redemptions.
  "twitch.biasPullReward": { broadcasterId: string; rewardId: string };
  // Relative odds of each rarity on a bias pull. Unset means
  // DEFAULT_RARITY_WEIGHTS.
  "pull.rarityWeights": RarityWeights;
  // The options the last This or That game was started with, so the Games
  // page offers them again. Unset means DEFAULT_THIS_OR_THAT_CONFIG.
  "games.thisOrThat.lastConfig": ThisOrThatConfig;
  // The same for This or That with songs, or DEFAULT_SONGS_CONFIG.
  "games.thisOrThatSongs.lastConfig": SongsConfig;
  // The same for Guess the Idol, or DEFAULT_GUESS_THE_IDOL_CONFIG.
  "games.guessTheIdol.lastConfig": GuessTheIdolConfig;
  // The same for Name Scramble, or DEFAULT_NAME_SCRAMBLE_CONFIG.
  "games.nameScramble.lastConfig": NameScrambleConfig;
  // Unset means no roles are picked anywhere.
  "commands.discordRoles": DiscordCommandRoles;
}

export type SettingKey = keyof SettingValues;

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValues[K] | null> {
  const row = await prisma.setting.findUnique({ where: { key } });
  return row ? (row.value as unknown as SettingValues[K]) : null;
}

export async function setSetting<K extends SettingKey>(key: K, value: SettingValues[K]): Promise<void> {
  const json = value as unknown as Prisma.InputJsonValue;
  await prisma.setting.upsert({ where: { key }, update: { value: json }, create: { key, value: json } });
}

export async function deleteSetting(key: SettingKey): Promise<void> {
  await prisma.setting.deleteMany({ where: { key } });
}
