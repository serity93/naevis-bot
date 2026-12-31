import { pickMedia, type PickedMedia } from "../../idols/mediaService.js";
import type { Entrant, Lineup, ThisOrThatRound } from "./lineup.js";
import { ContestantPicker, contestantLines, contestantText, type Contestant } from "./pool.js";
import { saveThisOrThatRound } from "./store.js";

interface IdolLineupOptions {
  rng?: () => number;
  pickFile?: (idolId: string, actId: string) => Promise<PickedMedia | null>;
  saveRound?: (round: ThisOrThatRound<Contestant>) => Promise<void>;
}

// Idols, each with a random image or clip of theirs, whose custom name if it
// has one stands in for the idol's.
export class IdolLineup implements Lineup<Contestant> {
  readonly theme = null;
  readonly saveRound: (round: ThisOrThatRound<Contestant>) => Promise<void>;
  private readonly picker: ContestantPicker;
  private readonly pickFile: (idolId: string, actId: string) => Promise<PickedMedia | null>;

  constructor(pool: readonly Contestant[], options: IdolLineupOptions = {}) {
    this.picker = new ContestantPicker(pool, options.rng);
    this.pickFile = options.pickFile ?? pickMedia;
    this.saveRound = options.saveRound ?? saveThisOrThatRound;
  }

  async draw(opponent: Entrant<Contestant> | null): Promise<Entrant<Contestant> | null> {
    const subject = this.picker.next(new Set(opponent ? [opponent.subject.idolId] : []));
    if (!subject) return null;
    const media = await this.pickFile(subject.idolId, subject.actId);
    return {
      subject,
      ...contestantLines(subject, media?.displayName),
      text: contestantText(subject, media?.displayName),
      media,
    };
  }
}
