import type { CommandLevel } from "@prisma/client";
import { fixedLength, parseTemplate } from "./tokens.js";
import type { Platform } from "./types.js";

// The rules for custom commands, the ones added at runtime: how a message is
// read as a command, what may be saved, who may use one and how often.

// Who may use a command, lowest first. Each level includes the ones after it,
// so a VIP can use a subscriber command without being subscribed.
export const COMMAND_LEVELS: readonly { key: CommandLevel; label: string }[] = [
  { key: "EVERYONE", label: "Everyone" },
  { key: "FOLLOWER", label: "Follower" },
  { key: "SUBSCRIBER", label: "Subscriber" },
  { key: "VIP", label: "VIP" },
  { key: "MODERATOR", label: "Moderator" },
  { key: "STREAMER", label: "Streamer" },
];

export function isCommandLevel(value: unknown): value is CommandLevel {
  return COMMAND_LEVELS.some((l) => l.key === value);
}

export function levelLabel(level: CommandLevel): string {
  return COMMAND_LEVELS.find((l) => l.key === level)!.label;
}

export function meetsLevel(held: CommandLevel, needed: CommandLevel): boolean {
  const rank = (level: CommandLevel) => COMMAND_LEVELS.findIndex((l) => l.key === level);
  return rank(held) >= rank(needed);
}

export const CUSTOM_COMMAND_LIMITS = {
  nameLength: 50,
  aliases: 20,
  // One Twitch message. Discord allows more, but the response is the same on
  // both.
  responseLength: 500,
  // As written, tokens included: a long {pick:…} list still makes a short reply.
  templateLength: 2000,
  uses: 1_000_000_000,
  cooldownSeconds: 24 * 60 * 60,
} as const;

export interface CustomCommandFields {
  enabled: boolean;
  name: string;
  aliases: string[];
  response: string;
  level: CommandLevel;
  userCooldownSeconds: number;
  globalCooldownSeconds: number;
}

export const DEFAULT_CUSTOM_COMMAND: CustomCommandFields = {
  enabled: true,
  name: "",
  aliases: [],
  response: "",
  level: "EVERYONE",
  userCooldownSeconds: 15,
  globalCooldownSeconds: 5,
};

// Names are compared in lowercase. NFC because the same Hangul name can be
// typed as whole syllables or as separate letters, depending on the device.
export function normalizeCommandName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

// "!Hug @someone" as { name: "hug", args: ["@someone"] }, or null when the
// message isn't a command.
export function parseCommandText(text: string, prefix: string): { name: string; args: string[] } | null {
  if (!text.startsWith(prefix)) return null;
  const [rawName, ...args] = text.slice(prefix.length).trim().split(/\s+/);
  return rawName ? { name: normalizeCommandName(rawName), args } : null;
}

// What a form or a chat command hands over, still as typed.
export interface CustomCommandInput {
  enabled: boolean;
  name: string;
  aliases: string; // separated by commas and/or spaces
  response: string;
  level: string;
  userCooldownSeconds: string;
  globalCooldownSeconds: string;
}

export type ParsedCustomCommand =
  { ok: true; fields: CustomCommandFields } | { ok: false; problems: string[] };

// reserved holds the names of built-in chat commands, which always win in
// chat, so a custom command with one could never run.
export function parseCustomCommand(
  input: CustomCommandInput,
  prefix: string,
  reserved: ReadonlySet<string>,
): ParsedCustomCommand {
  const problems: string[] = [];
  const limits = CUSTOM_COMMAND_LIMITS;

  // People type "!hug" as often as "hug".
  const clean = (raw: string) => {
    let name = raw.trim();
    while (name.startsWith(prefix)) name = name.slice(prefix.length);
    return normalizeCommandName(name);
  };

  const name = clean(input.name);
  if (!name) problems.push("Give the command a name.");
  else if (/[\s,]/.test(name)) problems.push("A command name can't have spaces or commas.");

  const aliases = [...new Set(input.aliases.split(/[\s,]+/).map(clean))].filter((a) => a && a !== name);
  if (aliases.length > limits.aliases) problems.push(`A command can have at most ${limits.aliases} aliases.`);

  for (const n of [name, ...aliases]) {
    if (n.length > limits.nameLength) {
      problems.push(`${prefix}${n} is too long: names can be at most ${limits.nameLength} characters.`);
    }
    if (reserved.has(n)) problems.push(`${prefix}${n} is a built-in command.`);
  }

  // Browsers send a textarea's line breaks as \r\n, which would count double.
  const response = input.response.replace(/\r\n?/g, "\n").trim();
  if (!response) problems.push("Write a response.");
  else if (response.length > limits.templateLength) {
    problems.push(`The response can be at most ${limits.templateLength} characters, tokens included.`);
  } else {
    const template = parseTemplate(response);
    problems.push(...template.problems);
    if (fixedLength(template.nodes) > limits.responseLength) {
      problems.push(
        `The response can be at most ${limits.responseLength} characters besides its tokens, one Twitch message.`,
      );
    }
  }

  const level = input.level;
  if (!isCommandLevel(level)) problems.push("Pick who can use the command.");

  const cooldown = (raw: string, label: string) => {
    const text = raw.trim();
    const seconds = Number(text);
    if (!/^\d+$/.test(text) || seconds > limits.cooldownSeconds) {
      problems.push(`${label} must be a whole number of seconds from 0 to ${limits.cooldownSeconds}.`);
    }
    return seconds;
  };
  const userCooldownSeconds = cooldown(input.userCooldownSeconds, "The per-user cooldown");
  const globalCooldownSeconds = cooldown(input.globalCooldownSeconds, "The global cooldown");

  if (problems.length > 0 || !isCommandLevel(level)) return { ok: false, problems };
  return {
    ok: true,
    fields: {
      enabled: input.enabled,
      name,
      aliases,
      response,
      level,
      userCooldownSeconds,
      globalCooldownSeconds,
    },
  };
}

interface CooldownCommand {
  id: string;
  userCooldownSeconds: number;
  globalCooldownSeconds: number;
}

const PRUNE_ABOVE = 5000;

// When each command was last used, held in memory: a restart clears them.
// Twitch and Discord count separately, so a busy stream doesn't lock a command
// on Discord. Times of use are stored rather than times of expiry, so an edited
// cooldown applies straight away.
export class Cooldowns {
  private readonly lastUse = new Map<string, number>();

  // Whether the command may run now. If so, this counts as a use.
  tryUse(platform: Platform, command: CooldownCommand, userId: string, now = Date.now()): boolean {
    const globalKey = `${platform}:${command.id}`;
    const userKey = `${globalKey}:${userId}`;
    const waiting = (key: string, seconds: number) => {
      const last = this.lastUse.get(key);
      return last !== undefined && now - last < seconds * 1000;
    };
    if (waiting(globalKey, command.globalCooldownSeconds)) return false;
    if (waiting(userKey, command.userCooldownSeconds)) return false;

    if (this.lastUse.size > PRUNE_ABOVE) this.prune(now);
    if (command.globalCooldownSeconds > 0) this.lastUse.set(globalKey, now);
    if (command.userCooldownSeconds > 0) this.lastUse.set(userKey, now);
    return true;
  }

  private prune(now: number): void {
    for (const [key, last] of this.lastUse) {
      if (now - last >= CUSTOM_COMMAND_LIMITS.cooldownSeconds * 1000) this.lastUse.delete(key);
    }
  }
}
