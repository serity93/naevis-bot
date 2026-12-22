import { ApiClient } from "@twurple/api";
import { ChatClient } from "@twurple/chat";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { recordMessageActivity } from "../core/activity/activityService.js";
import { createTwitchAuthProvider } from "./authProvider.js";
import { startWatchtimeTracking, type WatchtimeTracker } from "./watchtime.js";
import { basicCommands } from "./commands/basic.js";
import { linkCommands } from "./commands/link.js";
import { createBiasCommands } from "./commands/bias.js";
import type { TwitchCommand } from "./commands/types.js";
import { maybeHandleTwitchAiChat } from "./aiChat.js";
import { RedemptionController } from "./redemptions.js";
import { games } from "../core/games/gameManager.js";
import { STREAM_VENUE } from "../core/games/types.js";

export interface TwitchBot {
  chatClient: ChatClient;
  watchtime: WatchtimeTracker | null;
  redemptions: RedemptionController;
}

export async function startTwitchBot(): Promise<TwitchBot> {
  const { authProvider, botUserId, scopes, broadcasterUserId, broadcasterScopes } =
    await createTwitchAuthProvider();

  // Hoisted above the message handler because AI chat needs the bot's own
  // login to notice when it is being addressed, !biaslist resolves tagged
  // users through it, and watchtime needs the same client further down.
  const apiClient = new ApiClient({ authProvider });

  const commands: TwitchCommand[] = [...basicCommands, ...linkCommands, ...createBiasCommands(apiClient)];
  const commandMap = new Map(commands.map((c) => [c.name, c]));

  // Resolved once here rather than added to config, so it can't drift from
  // the token actually in use. Failing to resolve it turns off AI chat on
  // Twitch only — commands don't care who the bot is called.
  const botLogin = await apiClient.users
    .getUserById(botUserId)
    .then((u) => u?.name.toLowerCase() ?? null)
    .catch((err: unknown) => {
      logger.error({ err }, "Could not resolve the bot's Twitch login, AI chat is off for Twitch");
      return null;
    });

  const chatClient = new ChatClient({ authProvider, channels: config.TWITCH_CHANNELS });
  // Set once redemptions start, below. Until then, games treat the first
  // joined channel as the stream's.
  let redemptions: RedemptionController | null = null;
  const streamChannel = () => (redemptions?.streamChannel() ?? config.TWITCH_CHANNELS[0]!).toLowerCase();

  chatClient.onConnect(() => {
    logger.info({ channels: config.TWITCH_CHANNELS }, "Twitch chat client connected");
  });

  chatClient.onMessage(async (channel, user, text, msg) => {
    recordMessageActivity("TWITCH", msg.userInfo.userId, msg.userInfo.displayName).catch((err) => {
      logger.error({ err }, "Failed to record Twitch message activity");
    });

    // A vote or a right guess in a game on stream is taken by the game and goes no further.
    if (
      channel.replace(/^#/, "").toLowerCase() === streamChannel() &&
      games.handleChat(
        STREAM_VENUE,
        {
          platform: "twitch",
          externalId: msg.userInfo.userId,
          displayName: msg.userInfo.displayName,
          isStreamer: msg.userInfo.isBroadcaster,
        },
        text,
      )
    ) {
      return;
    }

    // Ahead of the prefix check on purpose: conversational messages don't
    // start with the command prefix, so anything placed after that early
    // return would never see them.
    if (botLogin) {
      maybeHandleTwitchAiChat({ chatClient, botLogin, botUserId, channel, text, msg }).catch(
        (err: unknown) => {
          logger.error({ err }, "Failed to handle Twitch AI chat");
        },
      );
    }

    if (!text.startsWith(config.TWITCH_COMMAND_PREFIX)) return;
    const [rawName, ...args] = text.slice(config.TWITCH_COMMAND_PREFIX.length).trim().split(/\s+/);
    const name = rawName?.toLowerCase();
    if (!name) return;

    const command = commandMap.get(name);
    if (!command) return;

    const reply = async (replyText: string) => {
      await chatClient.say(channel, replyText, { replyTo: msg.id });
    };

    try {
      await command.run({
        channel: channel.replace(/^#/, ""),
        userId: msg.userInfo.userId,
        userName: msg.userInfo.displayName,
        args,
        reply,
      });
    } catch (err) {
      logger.error({ err, command: name }, "Error executing Twitch command");
      await reply("Something went wrong running that command.");
    }
  });

  await chatClient.connect();

  // Watchtime is a bonus on top of chat, so its failures stay its own: a bad
  // token scope or an unreachable Helix shouldn't take the bot down with it.
  const watchtime = await startWatchtimeTracking(apiClient, botUserId, scopes).catch((err: unknown) => {
    logger.error({ err }, "Failed to start Twitch watchtime tracking");
    return null;
  });

  // Same fail-soft treatment: a missing broadcaster token, or a channel that
  // isn't Affiliate yet, turns the bias pull reward off, not the bot.
  const controller = new RedemptionController(apiClient, chatClient, broadcasterUserId, broadcasterScopes);
  await controller.start().catch((err: unknown) => {
    logger.error({ err }, "Failed to start channel point redemptions");
  });
  redemptions = controller;

  // Games on stream talk in the stream's chat.
  games.attachAnnouncer(STREAM_VENUE, {
    say: async (text) => {
      try {
        await chatClient.say(streamChannel(), text);
      } catch (err) {
        logger.error({ err }, "Failed to send a game message in Twitch chat");
      }
    },
  });

  return { chatClient, watchtime, redemptions: controller };
}
