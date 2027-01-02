// Who has chatted lately in each channel, for the {chatter} token. Held in
// memory only.

export interface Person {
  id: string; // on their platform
  name: string; // as shown there
}

const RECENT_MS = 30 * 60_000;
const MAX_PER_CHANNEL = 1000;

const channels = new Map<string, Map<string, { name: string; at: number }>>();

// channel has to be unique across platforms, e.g. "twitch:<login>".
export function noteChatter(channel: string, userId: string, name: string, now = Date.now()): void {
  let chatters = channels.get(channel);
  if (!chatters) channels.set(channel, (chatters = new Map()));
  // Taken out first, so the map stays in order of who spoke last.
  chatters.delete(userId);
  chatters.set(userId, { name, at: now });
  if (chatters.size > MAX_PER_CHANNEL) chatters.delete(chatters.keys().next().value!);
}

// Everyone who chatted there in the last half hour.
export function recentChatters(channel: string, now = Date.now()): Person[] {
  return [...(channels.get(channel) ?? [])]
    .filter(([, c]) => now - c.at < RECENT_MS)
    .map(([id, c]) => ({ id, name: c.name }));
}
