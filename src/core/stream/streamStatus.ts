import { logger } from "../../logger.js";

// How long the stream has been live. The Twitch client hands in the lookup, so
// commands on Discord can ask as well.

const CACHE_MS = 60_000;

let lookUp: (() => Promise<Date | null>) | null = null;
let known: { startedAt: Date | null; until: number } | null = null;

// startedAt resolves to when the stream went live, or null while it's offline.
export function attachStreamStatus(startedAt: () => Promise<Date | null>): void {
  lookUp = startedAt;
  known = null;
}

// "2h 5m", "offline", or "unknown" when Twitch can't be asked.
export async function streamUptime(now = Date.now()): Promise<string> {
  if (!lookUp) return "unknown";
  if (!known || known.until <= now) {
    try {
      known = { startedAt: await lookUp(), until: now + CACHE_MS };
    } catch (err) {
      logger.error({ err }, "Could not check whether the stream is live");
      return "unknown";
    }
  }
  if (!known.startedAt) return "offline";
  const minutes = Math.max(0, Math.floor((now - known.startedAt.getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}
