import type { CommandLevel } from "@prisma/client";
import type { GuildMember, Message } from "discord.js";
import { config } from "../config.js";
import { commandStore, type CustomCommand } from "../core/commands/commandStore.js";
import { meetsLevel, parseCommandText } from "../core/commands/customCommand.js";

// Slash commands have to be registered with Discord ahead of time, so custom
// commands are called in a message instead, with the same prefix as on Twitch.

// How Twitch's levels read on Discord. Moderators, VIPs and subscribers are
// whoever has the role picked on the Commands page, whatever their permissions.
// Discord has nothing like following, so everyone on the server counts as a
// follower.
function memberLevel(member: GuildMember): CommandLevel {
  if (member.guild.ownerId === member.id) return "STREAMER";
  const roles = commandStore.discordRoles()[member.guild.id];
  if (roles?.moderator && member.roles.cache.has(roles.moderator)) return "MODERATOR";
  if (roles?.vip && member.roles.cache.has(roles.vip)) return "VIP";
  if (roles?.subscriber && member.roles.cache.has(roles.subscriber)) return "SUBSCRIBER";
  return "FOLLOWER";
}

// The custom command a message calls, if any.
export function findCustomCommand(message: Message): CustomCommand | null {
  if (!message.inGuild()) return null;
  const parsed = parseCommandText(message.content, config.TWITCH_COMMAND_PREFIX);
  return parsed && commandStore.findCustom(parsed.name);
}

// As on Twitch, someone below the command's level or still on cooldown gets no
// answer. The streamer has no cooldown, and doesn't start one for others.
export async function runCustomCommand(message: Message, command: CustomCommand): Promise<void> {
  if (!message.inGuild()) return;
  const member = message.member ?? (await message.guild.members.fetch(message.author.id));
  const level = memberLevel(member);
  if (!meetsLevel(level, command.level)) return;
  if (level !== "STREAMER" && !commandStore.cooldowns.tryUse("discord", command, message.author.id)) return;
  await message.reply({
    content: command.response,
    // An @everyone or role in the response shows as text without pinging.
    allowedMentions: { parse: [], repliedUser: true },
  });
}
