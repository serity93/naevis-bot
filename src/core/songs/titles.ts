// Tidies song titles as a catalogue lists them, where one song can be there
// many times over: the original, its instrumental, a remix, the Japanese
// version, and again with its featured artist in the title.

const BRACKETED = /[([][^()[\]]*[)\]]/g;
// What follows a dash: "NEMONEMO - Japanese Ver. -", "BATTER UP -JP Version".
// Needs a space before the dash, so "Alcohol-Free" is left whole.
const DASH_SUFFIX = /\s[-–—].*$/;
const VERSION =
  /\b(ver|version|remix|remixes|mix|edit|inst|instrumental|backing track|karaoke|live|acoustic|sped up|slow|slowed|remaster|remastered|demo|the first take|a ?cappella)\b/i;
const CREDIT = /^[([]\s*(feat|ft|featuring|with|duet with|prod|produced|from)\b/i;
const TRAILING_CREDIT = /\s(feat|ft)\.\s.*$/i;
const TRAILING_VERSION = /\s(inst|instrumental|remix)\.?$/i;
const NOT_A_SONG = /^(intro|outro|interlude|skit)\b/i;

const MAX_TITLE = 60;

// The title as it's shown, without which version it is, who else is on it or
// who produced it. Only the title is ever shown, never the recording, so a
// song Deezer mostly has live or in Japanese still counts as the song. Only
// what's in brackets, after a dash or at the very end goes, so a song called
// "Live" keeps its name, and anything else in brackets stays: it's often the
// title in English.
function displayTitle(title: string): string {
  const bare = title
    .replace(BRACKETED, (aside) => (CREDIT.test(aside) || VERSION.test(aside) ? "" : aside))
    .replace(DASH_SUFFIX, (aside) => (VERSION.test(aside) ? "" : aside))
    .replace(TRAILING_CREDIT, "")
    .replace(TRAILING_VERSION, "")
    .replace(/\s+/g, " ")
    .trim();
  const letters = [...(bare || title.trim())];
  if (letters.length <= MAX_TITLE) return letters.join("");
  const cut = letters.slice(0, MAX_TITLE - 1).join("");
  return `${cut.trimEnd()}…`;
}

// What makes two titles the same song: the title without its brackets, case,
// spaces or punctuation.
export function songKey(title: string): string {
  const fold = (s: string) =>
    s
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  return fold(title.replace(BRACKETED, "")) || fold(title) || title.trim();
}

// The distinct songs in a list of titles, in the same order.
export function distinctSongs(titles: readonly string[]): string[] {
  const songs = new Map<string, string>();
  for (const title of titles) {
    if (title.trim() === "" || NOT_A_SONG.test(title)) continue;
    const shown = displayTitle(title);
    const key = songKey(shown);
    if (!songs.has(key)) songs.set(key, shown);
  }
  return [...songs.values()];
}
