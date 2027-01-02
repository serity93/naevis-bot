import { logger } from "./logger.js";
import { startDiscordBot } from "./discord/client.js";
import { startTwitchBot, type TwitchBot } from "./twitch/client.js";
import type { WatchtimeTracker } from "./twitch/watchtime.js";
import { prisma } from "./db/client.js";
import { initAiChat } from "./core/ai/chatService.js";
import { config } from "./config.js";
import { startWebServer, type WebServer } from "./web/server.js";
import { commandStore } from "./core/commands/commandStore.js";
import { games } from "./core/games/gameManager.js";

let watchtimeTracker: WatchtimeTracker | null = null;
let twitchBot: TwitchBot | null = null;
let webServer: WebServer | null = null;

async function main() {
  logger.info("Starting naevis-bot...");

  // Before anything can start a new game.
  await games.recoverInterrupted().catch((err: unknown) => {
    logger.error({ err }, "Failed to tidy up games cut off by a restart");
  });

  // Before the bots, so a command that's switched off is off from the first
  // message.
  await commandStore.load().catch((err: unknown) => {
    logger.error({ err }, "Failed to load command settings, custom commands are off");
  });

  const results = await Promise.allSettled([startDiscordBot(), startTwitchBot()]);

  const [discordResult, twitchResult] = results;
  if (discordResult.status === "rejected") {
    logger.error({ err: discordResult.reason }, "Discord bot failed to start");
  }
  if (twitchResult.status === "rejected") {
    logger.error({ err: twitchResult.reason }, "Twitch bot failed to start");
  } else {
    twitchBot = twitchResult.value;
    watchtimeTracker = twitchResult.value.watchtime;
  }
  if (results.every((r) => r.status === "rejected")) {
    logger.fatal("Both Discord and Twitch bots failed to start, exiting.");
    process.exit(1);
  }

  // After the bots, so the portal can show the Twitch client's state. Its
  // failure (a port already in use, say) stays its own: chat keeps working.
  if (config.WEB_ENABLED) {
    try {
      webServer = await startWebServer(
        twitchBot,
        discordResult.status === "fulfilled" ? discordResult.value : null,
      );
    } catch (err) {
      logger.error({ err }, "Web server failed to start");
    }
  }

  // Not awaited: probing Ollama and loading a multi-gigabyte model can take a
  // couple of minutes, and none of it should delay the bot being usable for
  // commands. A misconfigured or absent Ollama leaves AI chat off with a
  // reason in the logs, the same way watchtime degrades on its own.
  initAiChat().catch((err: unknown) => {
    logger.error({ err }, "AI chat initialisation failed");
  });
}

async function shutdown() {
  logger.info("Shutting down...");
  // Stops any further samples being scheduled. A sample already in flight is
  // left to finish or fail on its own; the worst case is one lost minute of
  // credit, which isn't worth waiting on.
  watchtimeTracker?.stop();
  twitchBot?.redemptions.stop();
  // Clears the overlay and records the game as aborted. Chat isn't told: the
  // bot is going away mid-sentence anyway.
  try {
    await games.stopAll("shutdown");
  } catch (err) {
    logger.error({ err }, "Error stopping games");
  }
  try {
    await webServer?.close();
  } catch (err) {
    logger.error({ err }, "Error closing the web server");
  }
  try {
    await prisma.$disconnect();
  } catch (err) {
    logger.error({ err }, "Error disconnecting Prisma client");
  }
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

main().catch((err) => {
  logger.fatal({ err }, "Fatal error during startup");
  process.exit(1);
});
