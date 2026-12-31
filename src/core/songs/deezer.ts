import { z } from "zod";
import { distinctSongs } from "./titles.js";

// Song titles from Deezer's public API, which needs no key. They're looked up
// when a game needs them and kept in memory for a while, never stored.
//
// Titles only. Deezer also has previews and covers, but its terms don't allow
// playing recordings outside its own player or combining them with visuals.
// https://developers.deezer.com/termsofuse

const REQUEST_TIMEOUT_MS = 5000;
const CACHE_MS = 6 * 60 * 60 * 1000;
// How many of an act's most played tracks to look through.
const TRACKS = 50;

// Errors, such as going over the rate limit, come back as a 200 with an
// "error" in place of "data", which fails this too.
const topTracksSchema = z.object({
  data: z.array(z.object({ title: z.string(), artist: z.object({ id: z.number() }) })),
});

const cache = new Map<number, { titles: string[]; until: number }>();

// An artist's most played songs, most played first. Rejects when Deezer can't
// be reached or refuses.
export async function topSongs(artistId: number, signal?: AbortSignal): Promise<string[]> {
  const cached = cache.get(artistId);
  if (cached && cached.until > Date.now()) return cached.titles;

  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const res = await fetch(`https://api.deezer.com/artist/${artistId}/top?limit=${TRACKS}`, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) throw new Error(`Deezer answered ${res.status} for artist ${artistId}`);
  const parsed = topTracksSchema.safeParse(await res.json());
  if (!parsed.success) throw new Error(`Deezer gave no tracks for artist ${artistId}`);

  // The list includes other artists' songs they're featured on.
  const titles = distinctSongs(parsed.data.data.filter((t) => t.artist.id === artistId).map((t) => t.title));
  cache.set(artistId, { titles, until: Date.now() + CACHE_MS });
  return titles;
}
