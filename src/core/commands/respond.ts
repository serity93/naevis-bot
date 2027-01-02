import { logger } from "../../logger.js";
import { fillBlank } from "../ai/fillBlank.js";
import { ERROR_REPLY } from "../ai/persona.js";
import { recentChatters, type Person } from "../activity/recentChatters.js";
import { findLinkedAccountId, getBiasPicks } from "../biases/biasService.js";
import { toDbPlatform } from "../platform.js";
import { getPointsFor } from "../points/pointsService.js";
import { streamUptime } from "../stream/streamStatus.js";
import { loadIdolIndex } from "../submissions/resolveIdol.js";
import { commandStore, type CustomCommand } from "./commandStore.js";
import { CUSTOM_COMMAND_LIMITS } from "./customCommand.js";
import { NoAiAnswerError, parseTemplate, renderTemplate, unknownGroups } from "./tokens.js";
import type { Platform } from "./types.js";

// One use of a custom command.
export interface CommandCall {
  platform: Platform;
  channelId: string; // as in CommandContext
  userId: string;
  userName: string;
  args: readonly string[];
  // Who's watching the stream, or online on the Discord server.
  viewers(): Promise<Person[]> | Person[];
  // Who follows the channel, or is on the Discord server.
  followers(): Promise<Person[]> | Person[];
  escape?(name: string): string;
}

// The key a channel's recent chatters are kept under.
export function chatterChannel(platform: Platform, channelId: string): string {
  return `${platform}:${channelId}`;
}

// What parseCustomCommand can't check about a response, because it needs the
// idol data: groups in it that don't exist.
export async function findGroupProblems(response: string): Promise<string[]> {
  const unknown = unknownGroups(parseTemplate(response).nodes, await loadIdolIndex({ fresh: true }));
  return unknown.map((name) => `There's no group called "${name}" to pick an idol from.`);
}

// What a custom command answers, with its tokens filled in. Counts as a use.
// Empty when there's nothing to say, such as a lone {1} with nothing typed.
export async function respondTo(command: CustomCommand, call: CommandCall): Promise<string> {
  // Counted even without {count}, so the number is right if it's added later.
  // A failure only matters to a response that shows it.
  const uses = commandStore.countUse(command.id);
  uses.catch((err: unknown) => {
    logger.error({ err, command: command.name }, "Failed to count a custom command's use");
  });
  try {
    return await fillResponse(command.response, command.id, call, () => uses);
  } catch (err) {
    // Said as in AI chat, rather than sending a message with a hole in it.
    if (err instanceof NoAiAnswerError) return ERROR_REPLY;
    throw err;
  }
}

// Fills in a response without counting it, which is all the editor's preview
// needs.
export async function fillResponse(
  response: string,
  commandId: string,
  call: CommandCall,
  count: () => Promise<number>,
): Promise<string> {
  const platform = toDbPlatform(call.platform);
  const linkedAccount = () => findLinkedAccountId(platform, call.userId);
  const others = (people: Person[]) => people.filter((p) => p.id !== call.userId).map((p) => p.name);
  const chatters = () => others(recentChatters(chatterChannel(call.platform, call.channelId)));
  // When a list can't be read, or has nobody else on it, a recent chatter will do.
  const orChatters = async (people: Promise<Person[]> | Person[]) => {
    const names = others(await people);
    return names.length > 0 ? names : chatters();
  };
  return renderTemplate(
    parseTemplate(response).nodes,
    {
      user: call.userName,
      args: call.args,
      random: Math.random,
      idols: loadIdolIndex,
      biases: async () => {
        const accountId = await linkedAccount();
        return accountId ? getBiasPicks(accountId) : [];
      },
      chatters,
      viewers: () => orChatters(call.viewers()),
      followers: () => orChatters(call.followers()),
      ai: fillBlank,
      count,
      points: () => getPointsFor(platform, call.userId),
      uptime: streamUptime,
      // Someone with linked accounts gets the same on Discord and Twitch.
      dailySeed: async () => {
        const person = (await linkedAccount()) ?? `${call.platform}:${call.userId}`;
        return `${new Date().toDateString()}:${person}:${commandId}`;
      },
      escape: call.escape,
    },
    CUSTOM_COMMAND_LIMITS.responseLength,
  );
}
