import type { Guild } from "discord.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import type { Person } from "../core/activity/recentChatters.js";
import { TimedCache } from "../core/timedCache.js";

// Members of a server, for the {viewer} and {follower} tokens. Anything that
// can't be read comes back empty, and the token makes do with someone else.

const MEMBERS_TTL_MS = 30 * 60_000;
const RETRY_MS = 60_000;
const PAGE_SIZE = 1000; // the most Discord gives at once
const MAX_MEMBERS = 10_000;

const memberLists = new TimedCache<Person[]>();

// Members who are online, idle or on do not disturb. Discord only tells bots
// that ask for the Presence intent; someone set to invisible looks offline.
export function onlineMembers(guild: Guild): Person[] {
  if (!config.DISCORD_PRESENCE_ENABLED) return [];
  return [...guild.presences.cache.values()].flatMap((presence) => {
    const member = guild.members.cache.get(presence.userId);
    if (!member || member.user.bot || presence.status === "offline") return [];
    return [{ id: member.id, name: member.displayName }];
  });
}

// Everyone on the server except bots. Needs Server Members Intent ticked in the
// Developer Portal, like auto role.
export function allMembers(guild: Guild): Promise<Person[]> {
  return memberLists.get(guild.id, async () => {
    try {
      const people: Person[] = [];
      let after: string | undefined;
      for (let read = 0; read < MAX_MEMBERS; read += PAGE_SIZE) {
        const page = await guild.members.list({ limit: PAGE_SIZE, after, cache: false });
        for (const member of page.values()) {
          if (!member.user.bot) people.push({ id: member.id, name: member.displayName });
        }
        after = page.lastKey();
        if (page.size < PAGE_SIZE) break;
      }
      return { value: people, ttlMs: MEMBERS_TTL_MS };
    } catch (err) {
      logger.warn({ err, guildId: guild.id }, "Could not list the server's members");
      return { value: [], ttlMs: RETRY_MS };
    }
  });
}
