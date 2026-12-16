import type { ApiClient } from "@twurple/api";
import type { TwitchCommand, TwitchCommandContext } from "./types.js";
import { recordUserSeen } from "../../core/users/userService.js";
import { findLinkedAccountId, isAccountLinked, renderBiasList } from "../../core/biases/biasService.js";

// Twitch's cap on one chat message.
const MAX_MESSAGE_LENGTH = 500;
// A long list would otherwise take over chat. Past this many messages the
// last one points to Discord, where a message holds four times as much.
const MAX_MESSAGES = 3;
const MORE_SUFFIX = " … see the rest with /biaslist in Discord";
// Keeps the messages in order and clear of Twitch's burst limits.
const MESSAGE_GAP_MS = 750;

const LOGIN_PATTERN = /^\w{1,25}$/;

interface Target {
  self: boolean;
  name: string;
  accountId: string | null;
}

export function createBiasCommands(apiClient: ApiClient): TwitchCommand[] {
  // Who the list is for: the caller, or the user they tagged. A tag is
  // resolved through Helix rather than the stored names, which are display
  // names and can lag behind a rename.
  async function resolveTarget(ctx: TwitchCommandContext): Promise<Target | "NOT_FOUND"> {
    const arg = ctx.args[0]?.replace(/^@/, "");
    if (arg && arg.toLowerCase() !== ctx.userName.toLowerCase()) {
      if (!LOGIN_PATTERN.test(arg)) return "NOT_FOUND";
      const user = await apiClient.users.getUserByName(arg);
      if (!user) return "NOT_FOUND";
      if (user.id !== ctx.userId) {
        return {
          self: false,
          name: user.displayName,
          accountId: await findLinkedAccountId("TWITCH", user.id),
        };
      }
    }

    const identity = await recordUserSeen("TWITCH", ctx.userId, ctx.userName);
    const linked = await isAccountLinked(identity.accountId);
    return { self: true, name: ctx.userName, accountId: linked ? identity.accountId : null };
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
        await ctx.reply(
          `${target.name}, bias lists belong to your linked account. Run /link in Discord first, then follow its steps here.`,
        );
        return;
      }

      const messages = target.accountId
        ? await renderBiasList(target.accountId, {
            header: `${target.name}'s biases: `,
            // Room is kept for the suffix on the last message, in case it's needed.
            maxLength: MAX_MESSAGE_LENGTH - MORE_SUFFIX.length,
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

      const sending = messages.slice(0, MAX_MESSAGES);
      if (messages.length > MAX_MESSAGES) sending[MAX_MESSAGES - 1] += MORE_SUFFIX;
      for (const [i, text] of sending.entries()) {
        if (i > 0) await new Promise((resolve) => setTimeout(resolve, MESSAGE_GAP_MS));
        await ctx.reply(text);
      }
    },
  };

  return [biaslist];
}
