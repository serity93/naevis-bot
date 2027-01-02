import type { ApiClient } from "@twurple/api";
import { config } from "../config.js";
import { logger } from "../logger.js";
import type { Person } from "../core/activity/recentChatters.js";
import { TimedCache } from "../core/timedCache.js";
import { CHATTERS_SCOPE } from "./watchtime.js";

export const FOLLOWERS_SCOPE = "moderator:read:followers";

const VIEWERS_TTL_MS = 60_000;
// Twitch hands followers out 100 at a time, so a long list is slow to read.
const FOLLOWERS_TTL_MS = 30 * 60_000;
const MAX_FOLLOWERS = 10_000;
const RETRY_MS = 60_000;

// Who's watching and who follows, for the {viewer} and {follower} tokens. Both
// are read as a moderator of the channel. Anything that can't be read comes back
// empty, and the token makes do with someone else.
export class TwitchAudience {
  private readonly lists = new TimedCache<Person[]>();

  constructor(
    private readonly apiClient: ApiClient,
    private readonly botUserId: string,
    private readonly scopes: readonly string[],
  ) {}

  // Everyone connected to the channel's chat, whether or not they're talking,
  // without the other bots.
  viewers(channel: string): Promise<Person[]> {
    return this.list("viewers", channel, CHATTERS_SCOPE, VIEWERS_TTL_MS, async (broadcasterId) => {
      const chatters = await this.apiClient.asUser(this.botUserId, (ctx) =>
        ctx.chat.getChattersPaginated(broadcasterId).getAll(),
      );
      return chatters
        .filter((c) => !config.TWITCH_WATCHTIME_IGNORED_USERS.includes(c.userName.toLowerCase()))
        .map((c) => ({ id: c.userId, name: c.userDisplayName }));
    });
  }

  // The channel's followers, or the latest 10,000 if there are more.
  followers(channel: string): Promise<Person[]> {
    return this.list("followers", channel, FOLLOWERS_SCOPE, FOLLOWERS_TTL_MS, (broadcasterId) =>
      this.apiClient.asUser(this.botUserId, async (ctx) => {
        const people: Person[] = [];
        for await (const f of ctx.channels.getChannelFollowersPaginated(broadcasterId)) {
          people.push({ id: f.userId, name: f.userDisplayName });
          if (people.length >= MAX_FOLLOWERS) break;
        }
        return people;
      }),
    );
  }

  private async list(
    kind: string,
    channel: string,
    scope: string,
    ttlMs: number,
    read: (broadcasterId: string) => Promise<Person[]>,
  ): Promise<Person[]> {
    if (!this.scopes.includes(scope)) return [];
    const login = channel.toLowerCase();
    const people = await this.lists.get(`${kind}:${login}`, async () => {
      try {
        const broadcaster = await this.apiClient.users.getUserByName(login);
        return { value: broadcaster ? await read(broadcaster.id) : [], ttlMs };
      } catch (err) {
        logger.warn({ err, channel: login }, `Could not read the channel's ${kind}`);
        return { value: [], ttlMs: RETRY_MS };
      }
    });
    return people.filter((p) => p.id !== this.botUserId);
  }
}
