import type { Entrant, Lineup, ThisOrThatRound } from "./lineup.js";
import { SongPicker, type Song } from "./songPool.js";
import { saveSongRound } from "./store.js";

interface SongLineupOptions {
  rng?: () => number;
  saveRound?: (round: ThisOrThatRound<Song>) => Promise<void>;
}

// Songs, each shown with a random picture of the act.
export class SongLineup implements Lineup<Song> {
  readonly theme = "Songs";
  readonly saveRound: (round: ThisOrThatRound<Song>) => Promise<void>;
  private readonly picker: SongPicker;
  private readonly rng: () => number;

  constructor(songs: readonly Song[], options: SongLineupOptions = {}) {
    this.rng = options.rng ?? Math.random;
    this.picker = new SongPicker(songs, this.rng);
    this.saveRound = options.saveRound ?? saveSongRound;
  }

  async draw(opponent: Entrant<Song> | null): Promise<Entrant<Song> | null> {
    const subject = this.picker.next(opponent?.subject);
    if (!subject) return null;
    const { act, title } = subject;
    // Not the picture already on screen, unless it's the only one.
    const others = act.pictures.filter((p) => p.id !== opponent?.media?.id);
    const pictures = others.length > 0 ? others : act.pictures;
    return {
      subject,
      act: act.name,
      name: title,
      text: `${act.name} - ${title}`,
      media: pictures[Math.floor(this.rng() * pictures.length)] ?? null,
    };
  }
}
