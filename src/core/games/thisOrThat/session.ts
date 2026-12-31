import { logger } from "../../../logger.js";
import { mediaUrl, pickMedia, type PickedMedia } from "../../idols/mediaService.js";
import type {
  GameOverlayState,
  GameVotesUpdate,
  ThisOrThatCard,
  ThisOrThatOverlayState,
  ThisOrThatPhase,
} from "../overlayState.js";
import { sleep } from "../timing.js";
import type { GameAnnouncer, GameSession, GameStatusView, Participant, StopReason } from "../types.js";
import { percentages, VoteBox } from "../voteBox.js";
import type { ThisOrThatConfig } from "./config.js";
import {
  advanceChampion,
  parseVote,
  resolveRound,
  VOTE_CHOICES,
  type Champion,
  type RoundOutcome,
  type Side,
  type VoteChoice,
} from "./logic.js";
import { thisOrThatMessages as say } from "./messages.js";
import { ContestantPicker, contestantLines, contestantText, type Contestant } from "./pool.js";
import { saveThisOrThatRound, type ThisOrThatRoundRecord } from "./store.js";

// How long the parts of a game that aren't configurable last.
export const THIS_OR_THAT_TIMING = {
  introMs: 4000, // the title and "Get ready!"
  // "Time's up!", with votes still taken: viewers see the stream a few seconds
  // late, so a vote they made in time arrives after the clock.
  graceMs: 3000,
  tiebreakMs: 3200, // the roulette that picks a tied round's winner
  gameOverMs: 12_000, // "Game over!" and the champion or recap
  stoppedMs: 3000, // "Game stopped" after Stop is pressed
  votesEveryMs: 300, // how often the tally is sent while it's changing
};

export const THIS_OR_THAT_TITLE = "This or That";

// Where the game is drawn. The stream overlay in practice; a seam for tests
// and for a Discord version that draws differently.
export interface GameScreen {
  show(state: GameOverlayState | null): void;
  votes(update: GameVotesUpdate): void;
}

export interface ThisOrThatDeps {
  gameId: string;
  config: ThisOrThatConfig;
  pool: Contestant[];
  announcer: GameAnnouncer;
  screen: GameScreen;
  signal: AbortSignal;
  startedByLogin: string;
  rng?: () => number;
  saveRound?: (record: ThisOrThatRoundRecord) => Promise<void>;
  pickFile?: (idolId: string, actId: string) => Promise<PickedMedia | null>;
  timing?: typeof THIS_OR_THAT_TIMING;
}

// One idol's turn on stage, with the picture they're shown with.
interface Entry {
  key: string;
  contestant: Contestant;
  media: PickedMedia | null;
}

// What to call an entry in text: its file's custom name, or its act and idol.
function entryText(entry: Entry): string {
  return contestantText(entry.contestant, entry.media?.displayName);
}

// One game of This or That, from the intro to game over. Votes are chat
// messages of exactly "1" or "2", and a viewer's last one in a round counts.
export class ThisOrThatSession implements GameSession {
  readonly gameId: string;
  private readonly picker: ContestantPicker;
  private readonly rng: () => number;
  private readonly saveRound: (record: ThisOrThatRoundRecord) => Promise<void>;
  private readonly pickFile: (idolId: string, actId: string) => Promise<PickedMedia | null>;
  private readonly timing: typeof THIS_OR_THAT_TIMING;

  private phase: ThisOrThatPhase | "waiting" = "waiting";
  private endsAt: number | null = null;
  private phaseMs = 0;
  private seq = 0;
  private round = 0;
  private entries: [Entry, Entry] | null = null;
  // Drawn while the previous result is up, so their files can preload.
  private upNext: Entry[] = [];
  private box: VoteBox<VoteChoice> | null = null;
  private winner: Side | null = null;
  private outcome: RoundOutcome | null = null;
  private champion: Champion<Entry> | null = null;
  private recap: { round: number; winner: Entry | null }[] = [];
  private entryCount = 0;
  private votesTimer: NodeJS.Timeout | null = null;
  private lastSentVotes = "";
  private readonly saves: Promise<void>[] = [];

  constructor(private readonly deps: ThisOrThatDeps) {
    this.gameId = deps.gameId;
    this.rng = deps.rng ?? Math.random;
    this.picker = new ContestantPicker(deps.pool, this.rng);
    this.saveRound = deps.saveRound ?? saveThisOrThatRound;
    this.pickFile = deps.pickFile ?? pickMedia;
    this.timing = deps.timing ?? THIS_OR_THAT_TIMING;
  }

  async run(): Promise<void> {
    try {
      await this.play();
    } finally {
      this.stopVotesTimer();
      await Promise.allSettled(this.saves);
    }
  }

  private async play(): Promise<void> {
    const { config: c, signal } = this.deps;
    const elimination = c.mode === "elimination";

    await this.drawNext();
    this.enter("intro", this.timing.introMs);
    this.announce(say.starting(c));
    await sleep(this.timing.introMs, signal);

    for (let round = 1; round <= c.rounds; round++) {
      const entries = this.takeEntries();
      // Only with fewer than two idols, which starting a game checks for.
      if (!entries) break;
      this.round = round;
      this.entries = entries;
      this.winner = null;
      this.outcome = null;
      this.box = new VoteBox(VOTE_CHOICES);
      const startedAt = new Date();

      this.enter("voting", c.roundSeconds * 1000);
      this.announce(
        say.roundStart(round, c.rounds, c.roundSeconds, entryText(entries[0]), entryText(entries[1])),
      );
      this.startVotesTimer();
      await sleep(c.roundSeconds * 1000, signal);
      this.enter("timesup", this.timing.graceMs);
      await sleep(this.timing.graceMs, signal);
      this.box.close();
      this.stopVotesTimer();

      const counts = this.box.counts() as [number, number];
      const resolution = resolveRound(counts, c.mode, this.rng);
      this.outcome = resolution.outcome;
      this.winner = resolution.winner;

      if (resolution.outcome === "TIEBREAK") {
        this.enter("tiebreak", this.timing.tiebreakMs);
        this.announce(say.tiebreakStart(counts[0]));
        await sleep(this.timing.tiebreakMs, signal);
      }

      const winner = resolution.winner;
      if (elimination && winner !== null) this.champion = advanceChampion(this.champion, winner, entries);
      if (!elimination) this.recap.push({ round, winner: winner === null ? null : entries[winner] });
      this.record(startedAt, resolution.outcome, counts);
      if (round < c.rounds) await this.drawNext();

      this.enter("result", c.pauseSeconds * 1000);
      this.announce(this.resultMessage(round, counts));
      await sleep(c.pauseSeconds * 1000, signal);
    }

    this.entries = null;
    this.box = null;
    this.enter("gameover", this.timing.gameOverMs);
    this.announce(
      this.champion
        ? say.gameOverChampion(entryText(this.champion.entry), this.champion.streak)
        : say.gameOver(),
    );
    await sleep(this.timing.gameOverMs, signal);
    this.deps.screen.show(null);
  }

  async onStopped(why: StopReason): Promise<void> {
    this.stopVotesTimer();
    this.box?.close();
    if (why === "stop") {
      this.entries = null;
      this.enter("stopped", this.timing.stoppedMs);
      this.announce(say.stopped());
      await new Promise((resolve) => setTimeout(resolve, this.timing.stoppedMs));
    }
    this.deps.screen.show(null);
  }

  handleMessage(participant: Participant, text: string): boolean {
    const choice = parseVote(text);
    if (!choice) return false;
    this.box?.cast(participant, choice);
    return true;
  }

  status(): GameStatusView {
    const counts = this.box?.counts() ?? [0, 0];
    return {
      gameId: this.gameId,
      title: THIS_OR_THAT_TITLE,
      subtitle: this.subtitle(),
      phase: this.phase,
      round: this.round,
      totalRounds: this.deps.config.rounds,
      endsAt: this.endsAt,
      sides: this.entries
        ? this.entries.map((e, i) => ({ label: entryText(e), votes: counts[i] ?? 0 }))
        : null,
      totalVotes: this.box?.total ?? 0,
      note: null,
      startedByLogin: this.deps.startedByLogin,
    };
  }

  // --- Drawing idols ----------------------------------------------------

  // Draws whoever comes on next: two idols for a fresh pair, or one
  // challenger to face the champion. The champion is on screen, so they can't
  // be drawn as their own challenger.
  private async drawNext(): Promise<void> {
    const drawn: Contestant[] = [];
    if (this.champion) {
      const challenger = this.picker.next(new Set([this.champion.entry.contestant.idolId]));
      if (challenger) drawn.push(challenger);
    } else {
      const first = this.picker.next();
      const second = first ? this.picker.next(new Set([first.idolId])) : null;
      if (first && second) drawn.push(first, second);
    }
    this.upNext = await Promise.all(
      drawn.map(async (contestant) => ({
        key: `e${++this.entryCount}`,
        contestant,
        media: await this.pickFile(contestant.idolId, contestant.actId),
      })),
    );
  }

  // The next round's two sides. The champion keeps their side of the stage.
  private takeEntries(): [Entry, Entry] | null {
    const next = this.upNext;
    this.upNext = [];
    if (this.champion) {
      const challenger = next[0];
      if (!challenger) return null;
      return this.champion.side === 0 ? [this.champion.entry, challenger] : [challenger, this.champion.entry];
    }
    return next.length === 2 ? [next[0]!, next[1]!] : null;
  }

  // --- Chat -------------------------------------------------------------

  private announce(text: string): void {
    this.deps.announcer.say(text).catch((err: unknown) => {
      logger.error({ err }, "Failed to announce a This or That message");
    });
  }

  private resultMessage(round: number, counts: [number, number]): string {
    const winner = this.winner;
    if (winner === null) return say.tie(round, counts[0]);
    const name = entryText(this.entries![winner]);
    if (this.outcome === "TIEBREAK") return say.tiebreakWin(round, name);
    return say.win(round, name, percentages(counts)[winner]!, counts[winner]);
  }

  // --- The overlay ------------------------------------------------------

  private subtitle(): string | null {
    return this.deps.config.mode === "elimination" ? "ELIMINATION" : null;
  }

  private enter(phase: ThisOrThatPhase, durationMs: number): void {
    this.phase = phase;
    this.endsAt = Date.now() + durationMs;
    this.phaseMs = durationMs;
    this.deps.screen.show(this.snapshot());
  }

  private card(entry: Entry): ThisOrThatCard {
    const reigning = this.champion?.entry.key === entry.key ? this.champion : null;
    return {
      key: entry.key,
      ...contestantLines(entry.contestant, entry.media?.displayName),
      mediaUrl: entry.media ? mediaUrl(entry.media.path) : null,
      mimeType: entry.media?.mimeType ?? null,
      crowned: reigning !== null,
      streak: reigning?.streak ?? 0,
    };
  }

  private snapshot(): ThisOrThatOverlayState {
    const phase = this.phase as ThisOrThatPhase;
    const counts = (this.box?.counts() ?? [0, 0]) as [number, number];
    const voting = phase === "voting" || phase === "timesup";
    const revealed = this.box !== null && !(voting && this.deps.config.hidePercentages);
    const gameOver = phase === "gameover";
    return {
      kind: "thisOrThat",
      gameId: this.gameId,
      seq: ++this.seq,
      phase,
      title: THIS_OR_THAT_TITLE,
      subtitle: this.subtitle(),
      round: this.round,
      totalRounds: this.deps.config.rounds,
      endsAt: this.endsAt ?? Date.now(),
      phaseMs: this.phaseMs,
      serverNow: Date.now(),
      hidePercentages: this.deps.config.hidePercentages,
      cards: this.entries ? [this.card(this.entries[0]), this.card(this.entries[1])] : null,
      votes: revealed ? counts : null,
      percents: revealed ? (percentages(counts) as [number, number]) : null,
      totalVotes: this.box?.total ?? 0,
      winner: phase === "tiebreak" || phase === "result" ? this.winner : null,
      outcome: phase === "tiebreak" || phase === "result" ? this.outcome : null,
      champion:
        gameOver && this.champion
          ? {
              card: this.card(this.champion.entry),
              streak: this.champion.streak,
              defeated: this.champion.defeated.map(entryText),
            }
          : null,
      recap:
        gameOver && this.deps.config.mode === "normal"
          ? this.recap.map((r) => ({ round: r.round, winner: r.winner ? this.card(r.winner) : null }))
          : null,
      preload: this.upNext.flatMap((e) => (e.media ? [mediaUrl(e.media.path)] : [])),
    };
  }

  // Sends the tally while votes are taken, but only when it has changed. A
  // changed vote moves the split without adding to the total.
  private startVotesTimer(): void {
    this.lastSentVotes = "";
    const send = () => {
      const box = this.box;
      if (!box) return;
      const counts = box.counts();
      if (counts.join() === this.lastSentVotes) return;
      this.lastSentVotes = counts.join();
      const hidden = this.deps.config.hidePercentages;
      this.deps.screen.votes({
        gameId: this.gameId,
        round: this.round,
        votes: hidden ? null : counts,
        percents: hidden ? null : percentages(counts),
        totalVotes: box.total,
      });
    };
    this.votesTimer = setInterval(send, this.timing.votesEveryMs);
  }

  private stopVotesTimer(): void {
    if (this.votesTimer) clearInterval(this.votesTimer);
    this.votesTimer = null;
  }

  // --- Records ----------------------------------------------------------

  private record(startedAt: Date, outcome: RoundOutcome, counts: [number, number]): void {
    const entries = this.entries!;
    const record: ThisOrThatRoundRecord = {
      gameId: this.gameId,
      number: this.round,
      startedAt,
      outcome,
      sides: entries.map((e, i) => ({
        contestant: e.contestant,
        mediaId: e.media?.id ?? null,
        votes: counts[i]!,
        isWinner: this.winner === i,
      })),
      votes: this.box!.all(),
    };
    this.saves.push(
      this.saveRound(record).catch((err: unknown) => {
        logger.error({ err, gameId: this.gameId, round: this.round }, "Failed to save a This or That round");
      }),
    );
  }
}
