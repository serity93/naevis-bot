import { Client, GatewayIntentBits, Events, MessageFlags, Partials, type Interaction } from "discord.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { recordMessageActivity } from "../core/activity/activityService.js";
import { discordCommandMap, discordMessageCommandMap } from "./registry.js";
import { maybeHandleAiChat } from "./aiChat.js";
import { findCustomCommand, runCustomCommand } from "./customCommands.js";
import { chatterChannel } from "../core/commands/respond.js";
import { noteChatter } from "../core/activity/recentChatters.js";
import { commandStore } from "../core/commands/commandStore.js";
import { CUSTOM_ID_PREFIX, handleReactionRoleInteraction } from "./reactionRoles/panel.js";
import { handleReactionChange } from "./reactionRoles/reactions.js";
import { BIAS_CUSTOM_ID_PREFIX, handleBiasInteraction } from "./biases/panel.js";
import { SUBMIT_CUSTOM_ID_PREFIX, handleSubmissionInteraction } from "./submissions/flow.js";
import { handleMemberAdd, handleMemberUpdate, warmAutoRoleGuilds } from "./autoRole.js";

export function createDiscordClient() {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      // Privileged, and must also be enabled in the Developer Portal.
      // Without it Discord blanks message content everywhere except
      // messages that mention the bot, DMs, and the bot's own messages — so
      // replying to the bot with the ping toggled off (one click in the
      // reply box) would arrive empty and go unanswered, which reads as a
      // random bug rather than a missing permission.
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
      // Privileged too. Join and member-update events — what auto role runs
      // on — aren't sent at all without it.
      ...(config.DISCORD_AUTO_ROLE_ENABLED ? [GatewayIntentBits.GuildMembers] : []),
      // Privileged as well: who's online, for the {viewer} token.
      ...(config.DISCORD_PRESENCE_ENABLED ? [GatewayIntentBits.GuildPresences] : []),
    ],
    // Reactions on messages the bot hasn't cached — every reaction-role
    // message, after a restart — are dropped entirely without these. With
    // them the event arrives carrying just ids, and the handler fetches the
    // rest only once it knows the message is one of ours.
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
  });

  client.once(Events.ClientReady, (c) => {
    logger.info({ user: c.user.tag }, "Discord bot logged in");
    if (config.DISCORD_AUTO_ROLE_ENABLED) {
      warmAutoRoleGuilds(c).catch((err: unknown) => {
        logger.error({ err }, "Failed to load members for auto role");
      });
    }
  });

  // Without the GuildMembers intent these never fire, so they're safe to
  // register unconditionally.
  client.on(Events.GuildMemberAdd, (member) => {
    handleMemberAdd(member).catch((err: unknown) => {
      logger.error({ err }, "Failed to handle auto role on join");
    });
  });

  client.on(Events.GuildMemberUpdate, (old, member) => {
    handleMemberUpdate(old, member).catch((err: unknown) => {
      logger.error({ err }, "Failed to handle auto role on member update");
    });
  });

  client.on(Events.MessageCreate, (message) => {
    if (message.author.bot) return;
    recordMessageActivity("DISCORD", message.author.id, message.author.username).catch((err) => {
      logger.error({ err }, "Failed to record Discord message activity");
    });

    noteChatter(
      chatterChannel("discord", message.channelId),
      message.author.id,
      message.member?.displayName ?? message.author.displayName,
    );

    // Ahead of AI chat, which would otherwise also answer a command sent as a
    // reply to one of the bot's messages.
    const custom = findCustomCommand(message);
    if (custom) {
      runCustomCommand(message, custom).catch((err: unknown) => {
        logger.error({ err, command: custom.command.name }, "Error running a custom command on Discord");
      });
      return;
    }

    // Points and AI chat are independent: a failed generation must not cost
    // someone their message points, and vice versa. Both are fire-and-forget
    // for the same reason — this handler runs on the gateway's event loop, and
    // a ten-second generation awaited here would stall every event behind it.
    const botUserId = client.user?.id;
    if (botUserId) {
      maybeHandleAiChat(message, botUserId).catch((err: unknown) => {
        logger.error({ err }, "Failed to handle Discord AI chat");
      });
    }
  });

  // Fire-and-forget for the same reason as AI chat: each one makes several
  // REST calls, and awaiting them here would stall every event behind them.
  client.on(Events.MessageReactionAdd, (reaction, user) => {
    handleReactionChange("add", reaction, user).catch((err: unknown) => {
      logger.error({ err }, "Failed to handle reaction-role add");
    });
  });

  client.on(Events.MessageReactionRemove, (reaction, user) => {
    handleReactionChange("remove", reaction, user).catch((err: unknown) => {
      logger.error({ err }, "Failed to handle reaction-role remove");
    });
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    // A command switched off on the Commands page stays in Discord's menus, so
    // it says so rather than failing silently.
    if (
      (interaction.isCommand() || interaction.isAutocomplete()) &&
      !commandStore.isBuiltInEnabled("discord", interaction.commandName)
    ) {
      const answer = interaction.isAutocomplete()
        ? interaction.respond([])
        : interaction.reply({
            content: "That command is turned off right now.",
            flags: MessageFlags.Ephemeral,
          });
      await answer.catch((err: unknown) => {
        logger.error({ err, command: interaction.commandName }, "Failed to answer a switched-off command");
      });
      return;
    }

    if (interaction.isAutocomplete()) {
      // A failed autocomplete just shows no suggestions; there's nothing to
      // reply to, so logging is all there is to do.
      const command = discordCommandMap.get(interaction.commandName);
      await command?.autocomplete?.(interaction).catch((err: unknown) => {
        logger.error({ err, command: interaction.commandName }, "Error in Discord autocomplete");
      });
      return;
    }

    if (
      (interaction.isMessageComponent() || interaction.isModalSubmit()) &&
      interaction.customId.startsWith(CUSTOM_ID_PREFIX)
    ) {
      try {
        await handleReactionRoleInteraction(interaction);
      } catch (err) {
        logger.error({ err, customId: interaction.customId }, "Error handling reaction-role interaction");
        await replyWithError(interaction, "Something went wrong handling that.");
      }
      return;
    }

    if (interaction.isMessageComponent() && interaction.customId.startsWith(BIAS_CUSTOM_ID_PREFIX)) {
      try {
        await handleBiasInteraction(interaction);
      } catch (err) {
        logger.error({ err, customId: interaction.customId }, "Error handling bias editor interaction");
        await replyWithError(interaction, "Something went wrong handling that.");
      }
      return;
    }

    if (
      (interaction.isMessageComponent() || interaction.isModalSubmit()) &&
      interaction.customId.startsWith(SUBMIT_CUSTOM_ID_PREFIX)
    ) {
      try {
        await handleSubmissionInteraction(interaction);
      } catch (err) {
        logger.error({ err, customId: interaction.customId }, "Error handling submission interaction");
        await replyWithError(interaction, "Something went wrong handling that.");
      }
      return;
    }

    if (interaction.isMessageContextMenuCommand()) {
      const command = discordMessageCommandMap.get(interaction.commandName);
      if (!command) return;
      try {
        await command.execute(interaction);
      } catch (err) {
        logger.error({ err, command: interaction.commandName }, "Error executing Discord message command");
        await replyWithError(interaction, "Something went wrong running that.");
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;
    const command = discordCommandMap.get(interaction.commandName);
    if (!command) return;

    try {
      await command.execute(interaction);
    } catch (err) {
      logger.error({ err, command: interaction.commandName }, "Error executing Discord command");
      await replyWithError(interaction, "Something went wrong running that command.");
    }
  });

  return client;
}

async function replyWithError(interaction: Interaction, content: string) {
  if (!interaction.isRepliable()) return;
  const payload = { content, flags: [MessageFlags.Ephemeral] as const };
  if (interaction.replied || interaction.deferred) {
    await interaction.followUp(payload);
  } else {
    await interaction.reply(payload);
  }
}

export async function startDiscordBot() {
  const client = createDiscordClient();
  await client.login(config.DISCORD_TOKEN);
  return client;
}
