import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { RefreshingAuthProvider, type AccessToken } from "@twurple/auth";
import { config } from "../config.js";
import { logger } from "../logger.js";

const botTokensPath = path.resolve("tokens/twitch.json");
// The streamer's own token, separate from the bot account's. Only the
// broadcaster can grant access to their channel point redemptions.
const broadcasterTokensPath = path.resolve("tokens/twitch-broadcaster.json");

export interface TwitchAuth {
  authProvider: RefreshingAuthProvider;
  // The bot account's own user id. Helix calls made as a moderator have to name
  // the acting user, and it's also what the bot excludes itself by.
  botUserId: string;
  // What the saved token was actually granted, which is not necessarily what
  // TWITCH_SCOPES asks for — a token minted before a scope was added keeps
  // working, just without it, until the auth helper is re-run.
  scopes: string[];
  // Null until `npm run twitch:auth -- --broadcaster` has been run. Everything
  // that needs it (channel point redemptions) stays off without it.
  broadcasterUserId: string | null;
  broadcasterScopes: string[];
}

function readToken(file: string): AccessToken {
  return JSON.parse(readFileSync(file, "utf-8")) as AccessToken;
}

export async function createTwitchAuthProvider(): Promise<TwitchAuth> {
  if (!existsSync(botTokensPath)) {
    throw new Error(
      `No Twitch tokens found at ${botTokensPath}. Run "npm run twitch:auth" first to authorize the bot account.`,
    );
  }

  const botToken = readToken(botTokensPath);

  const authProvider = new RefreshingAuthProvider({
    clientId: config.TWITCH_CLIENT_ID,
    clientSecret: config.TWITCH_CLIENT_SECRET,
  });

  // The broadcaster goes in first so that, if both files turn out to be for the
  // same account, adding the bot token second replaces it and chat keeps the
  // token it has always used. No intents: chat always goes through the bot
  // account. Twurple picks this token by user id for calls about the
  // broadcaster's own channel.
  const broadcasterToken = existsSync(broadcasterTokensPath) ? readToken(broadcasterTokensPath) : null;
  const broadcasterTokenUserId = broadcasterToken
    ? await authProvider.addUserForToken(broadcasterToken)
    : null;

  const botUserId = await authProvider.addUserForToken(botToken, ["chat"]);

  let broadcasterUserId: string | null = null;
  let broadcasterScopes: string[] = [];
  if (broadcasterToken && broadcasterTokenUserId === botUserId) {
    logger.error(
      "tokens/twitch-broadcaster.json is for the bot account itself. Re-run `npm run twitch:auth -- --broadcaster` signed in as the streamer.",
    );
  } else if (broadcasterToken && broadcasterTokenUserId) {
    broadcasterUserId = broadcasterTokenUserId;
    broadcasterScopes = broadcasterToken.scope ?? [];
  }

  // Each refreshed token goes back to the file it came from. Writing every
  // refresh to one file was fine with a single user, but with the broadcaster
  // added it would overwrite the bot's token with the streamer's.
  authProvider.onRefresh((userId, newTokenData) => {
    const file =
      userId === botUserId ? botTokensPath : userId === broadcasterUserId ? broadcasterTokensPath : null;
    if (!file) {
      logger.warn({ userId }, "Refreshed a Twitch token for an unexpected user, not saving it");
      return;
    }
    writeFileSync(file, JSON.stringify(newTokenData, null, 2));
    logger.debug({ file: path.basename(file) }, "Refreshed and saved Twitch tokens");
  });

  return { authProvider, botUserId, scopes: botToken.scope ?? [], broadcasterUserId, broadcasterScopes };
}
