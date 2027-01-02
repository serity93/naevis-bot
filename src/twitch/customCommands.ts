import type { CommandLevel } from "@prisma/client";
import type { ApiClient } from "@twurple/api";
import type { ChatMessage } from "@twurple/chat";
import { logger } from "../logger.js";
import { commandStore, type CustomCommand } from "../core/commands/commandStore.js";
import { meetsLevel } from "../core/commands/customCommand.js";
import { respondTo } from "../core/commands/respond.js";
import { FOLLOWERS_SCOPE, TwitchAudience } from "./audience.js";

// Unfollowing is rare, so a yes is kept a while. A no is kept only briefly,
// because the usual next step is to follow and try again.
const FOLLOWS_TTL_MS = 10 * 60_000;
const NOT_FOLLOWING_TTL_MS = 20_000;
const PRUNE_ABOVE = 5000;

// The level shown by someone's chat badges. Following has no badge, so a
// follower reads as EVERYONE here.
function badgeLevel({ userInfo }: ChatMessage): CommandLevel {
  if (userInfo.isBroadcaster) return "STREAMER";
  // A lead moderator has a badge of their own in place of the usual one.
  if (userInfo.isMod || userInfo.badges.has("lead_moderator")) return "MODERATOR";
  if (userInfo.isVip) return "VIP";
  if (userInfo.isSubscriber) return "SUBSCRIBER";
  return "EVERYONE";
}

interface TwitchCommandCall {
  channel: string; // login name, no leading "#"
  args: string[];
  msg: ChatMessage;
  reply: (text: string) => Promise<void>;
}

export class TwitchCustomCommands {
  // Without the scope nobody can be recognised as a follower, and follower
  // commands answer only to subscribers and up.
  readonly canCheckFollowers: boolean;
  readonly audience: TwitchAudience;
  private readonly followers = new Map<string, { follows: boolean; until: number }>();

  constructor(
    private readonly apiClient: ApiClient,
    private readonly botUserId: string,
    grantedScopes: string[],
  ) {
    this.audience = new TwitchAudience(apiClient, botUserId, grantedScopes);
    this.canCheckFollowers = grantedScopes.includes(FOLLOWERS_SCOPE);
    if (!this.canCheckFollowers) {
      logger.warn(
        { scope: FOLLOWERS_SCOPE },
        'Twitch token was issued without the followers scope, so follower-only custom commands answer only to subscribers and up, and {follower} picks from recent chatters. Re-run "npm run twitch:auth" to grant it.',
      );
    }
  }

  // Someone below the command's level, or still on cooldown, gets no answer,
  // so chat isn't filled with refusals. The streamer has no cooldown, and
  // doesn't start one for others.
  async run(command: CustomCommand, { channel, args, msg, reply }: TwitchCommandCall): Promise<void> {
    if (!(await this.allowed(command.level, msg))) return;
    if (
      !msg.userInfo.isBroadcaster &&
      !commandStore.cooldowns.tryUse("twitch", command, msg.userInfo.userId)
    ) {
      return;
    }
    const response = await respondTo(command, {
      platform: "twitch",
      channelId: channel,
      userId: msg.userInfo.userId,
      userName: msg.userInfo.displayName,
      args,
      viewers: () => this.audience.viewers(channel),
      followers: () => this.audience.followers(channel),
    });
    // A Twitch message is a single line.
    if (response) await reply(response.replace(/\s*\n\s*/g, " "));
  }

  private async allowed(level: CommandLevel, msg: ChatMessage): Promise<boolean> {
    if (meetsLevel(badgeLevel(msg), level)) return true;
    return level === "FOLLOWER" && msg.channelId !== null && this.follows(msg.channelId, msg.userInfo.userId);
  }

  private async follows(channelId: string, userId: string): Promise<boolean> {
    if (!this.canCheckFollowers) return false;
    const key = `${channelId}:${userId}`;
    const now = Date.now();
    const known = this.followers.get(key);
    if (known && known.until > now) return known.follows;

    // asUser because the call defaults to the broadcaster's token; the bot
    // reads followers as a moderator.
    const follows = await this.apiClient
      .asUser(this.botUserId, (ctx) => ctx.channels.getChannelFollowers(channelId, userId))
      .then((result) => result.data.length > 0)
      .catch((err: unknown) => {
        logger.error(
          { err },
          "Could not check whether a Twitch user follows, treating them as not following",
        );
        return false;
      });

    if (this.followers.size > PRUNE_ABOVE) {
      for (const [k, entry] of this.followers) if (entry.until <= now) this.followers.delete(k);
    }
    this.followers.set(key, { follows, until: now + (follows ? FOLLOWS_TTL_MS : NOT_FOLLOWING_TTL_MS) });
    return follows;
  }
}
