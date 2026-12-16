import type { ApiClient, HelixUser } from "@twurple/api";
import type { TwitchCommand, TwitchCommandContext } from "./types.js";
import { recordUserSeen } from "../../core/users/userService.js";
import {
  findLinkedAccountId,
  isAccountLinked,
  renderBiasList,
  renderSharedBiasList,
} from "../../core/biases/biasService.js";

// Twitch's cap on one chat message.
const MAX_MESSAGE_LENGTH = 500;
// A long list would otherwise take over chat. Past this many messages the
// last one points to Discord, where a message holds four times as much.
const MAX_MESSAGES = 3;
const moreSuffix = (command: string) => ` … see the rest with /${command} in Discord`;
// Keeps the messages in order and clear of Twitch's burst limits.
const MESSAGE_GAP_MS = 750;

const LOGIN_PATTERN = /^\w{1,25}$/;

const linkFirst = (name: string) =>
  `${name}, bias lists belong to your linked account. Run /link in Discord first, then follow its steps here.`;

interface Target {
  self: boolean;
  name: string;
  accountId: string | null;
}

// Sends up to MAX_MESSAGES of a list, pointing to the Discord command for the
// rest. The messages must leave room for that pointer.
async function sendCapped(ctx: TwitchCommandContext, messages: string[], command: string): Promise<void> {
  const sending = messages.slice(0, MAX_MESSAGES);
  if (messages.length > MAX_MESSAGES) sending[MAX_MESSAGES - 1] += moreSuffix(command);
  for (const [i, text] of sending.entries()) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, MESSAGE_GAP_MS));
    await ctx.reply(text);
  }
}

export function createBiasCommands(apiClient: ApiClient): TwitchCommand[] {
  // A tagged user, looked up through Helix rather than the stored names,
  // which are display names and can lag behind a rename.
  async function lookupUser(arg: string): Promise<HelixUser | null> {
    if (!LOGIN_PATTERN.test(arg)) return null;
    return apiClient.users.getUserByName(arg);
  }

  // The caller's linked account, or null when they haven't linked.
  async function callerAccountId(ctx: TwitchCommandContext): Promise<string | null> {
    const identity = await recordUserSeen("TWITCH", ctx.userId, ctx.userName);
    return (await isAccountLinked(identity.accountId)) ? identity.accountId : null;
  }

  // Who the list is for: the caller, or the user they tagged.
  async function resolveTarget(ctx: TwitchCommandContext): Promise<Target | "NOT_FOUND"> {
    const arg = ctx.args[0]?.replace(/^@/, "");
    if (arg && arg.toLowerCase() !== ctx.userName.toLowerCase()) {
      const user = await lookupUser(arg);
      if (!user) return "NOT_FOUND";
      if (user.id !== ctx.userId) {
        return {
          self: false,
          name: user.displayName,
          accountId: await findLinkedAccountId("TWITCH", user.id),
        };
      }
    }

    return { self: true, name: ctx.userName, accountId: await callerAccountId(ctx) };
  }

  const biaslist: TwitchCommand = {
    name: "biaslist",
    description: "Show your bias list, or someone else's with @name.",
    async run(ctx) {
      const target = await resolveTarget(ctx);
      if (target === "NOT_FOUND") {
        await ctx.reply(`I couldn't find a Twitch user named ${ctx.args[0]}.`);
        return;
      }
      if (target.self && !target.accountId) {
        await ctx.reply(linkFirst(target.name));
        return;
      }

      const messages = target.accountId
        ? await renderBiasList(target.accountId, {
            header: `${target.name}'s biases: `,
            // Room is kept for the suffix on the last message, in case it's needed.
            maxLength: MAX_MESSAGE_LENGTH - moreSuffix("biaslist").length,
          })
        : null;
      if (!messages) {
        await ctx.reply(
          target.self
            ? `${target.name}, you have not picked any biases yet! Pick some with /bias in Discord.`
            : `${target.name} has not picked any biases yet!`,
        );
        return;
      }

      await sendCapped(ctx, messages, "biaslist");
    },
  };

  const sharedbiases: TwitchCommand = {
    name: "sharedbiases",
    description: "Show the biases you share with @name.",
    async run(ctx) {
      const arg = ctx.args[0]?.replace(/^@/, "");
      if (!arg) {
        await ctx.reply("Usage: !sharedbiases @name");
        return;
      }
      const tagged = await lookupUser(arg);
      if (!tagged) {
        await ctx.reply(`I couldn't find a Twitch user named ${ctx.args[0]}.`);
        return;
      }
      if (tagged.id === ctx.userId) {
        await ctx.reply(`${ctx.userName}, tag someone else to compare biases with!`);
        return;
      }

      const accountId = await callerAccountId(ctx);
      if (!accountId) {
        await ctx.reply(linkFirst(ctx.userName));
        return;
      }

      const name = ctx.userName;
      const taggedName = tagged.displayName;
      const result = await renderSharedBiasList(accountId, await findLinkedAccountId("TWITCH", tagged.id), {
        header: `${name} and ${taggedName} share these biases: `,
        footer: " :D",
        // Room is kept for the suffix on the last message, in case it's needed.
        maxLength: MAX_MESSAGE_LENGTH - moreSuffix("sharedbiases").length,
      });

      switch (result.status) {
        case "SELF_EMPTY":
          await ctx.reply(`${name}, you have not picked any biases yet! Pick some with /bias in Discord.`);
          return;
        case "OTHER_EMPTY":
          await ctx.reply(`${taggedName} has not registered any biases yet!`);
          return;
        case "NONE_SHARED":
          await ctx.reply(`${name} and ${taggedName} have no shared biases. :(`);
          return;
        case "SHARED":
          await sendCapped(ctx, result.messages, "sharedbiases");
          return;
      }
    },
  };

  return [biaslist, sharedbiases];
}
