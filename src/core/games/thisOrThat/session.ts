import { logger } from "../../../logger.js";
import { mediaUrl } from "../../idols/mediaService.js";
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
import type { Entrant, Lineup, ThisOrThatRound } from "./lineup.js";
import { thisOrThatMessages as say } from "./messages.js";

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

export interface ThisOrThatDeps<S> {
  gameId: string;
  config: ThisOrThatConfig;
  // What's being voted on: idols or songs.
  lineup: Lineup<S>;
  announcer: GameAnnouncer;
  screen: GameScreen;
  signal: AbortSignal;
  startedByLogin: string;
  rng?: () => number;
  timing?: typeof THIS_OR_THAT_TIMING;
}

// One idol's or song's turn on stage.
interface Entry<S> extends Entrant<S> {
  key: string;
}

// One game of This or That, from the intro to game over. Votes are chat
// messages of exactly "1" or "2", and a viewer's last one in a round counts.
export class ThisOrThatSession<S> implements GameSession {
  readonly gameId: string;
  private readonly rng: () => number;
  private readonly timing: typeof THIS_OR_THAT_TIMING;

  private phase: ThisOrThatPhase | "waiting" = "waiting";
  private endsAt: number | null = null;
  private phaseMs = 0;
  private seq = 0;
  private round = 0;
  private entries: [Entry<S>, Entry<S>] | null = null;
  // Drawn while the previous result is up, so their files can preload.
  private upNext: Entry<S>[] = [];
  private box: VoteBox<VoteChoice> | null = null;
  private winner: Side | null = null;
  private outcome: RoundOutcome | null = null;
  private champion: Champion<Entry<S>> | null = null;
  private recap: { round: number; winner: Entry<S> | null }[] = [];
  private entryCount = 0;
  private votesTimer: NodeJS.Timeout | null = null;
  private lastSentVotes = "";
  private readonly saves: Promise<void>[] = [];

  constructor(private readonly deps: ThisOrThatDeps<S>) {
    this.gameId = deps.gameId;
    this.rng = deps.rng ?? Math.random;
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
    this.announce(say.starting(c, this.deps.lineup.theme));
    await sleep(this.timing.introMs, signal);

    for (let round = 1; round <= c.rounds; round++) {
      const entries = this.takeEntries();
      // Only with fewer than two to choose from, which starting a game checks for.
      if (!entries) break;
      this.round = round;
      this.entries = entries;
      this.winner = null;
      this.outcome = null;
      this.box = new VoteBox(VOTE_CHOICES);
      const startedAt = new Date();

      this.enter("voting", c.roundSeconds * 1000);
      this.announce(say.roundStart(round, c.rounds, c.roundSeconds, entries[0].text, entries[1].text));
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
      this.champion ? say.gameOverChampion(this.champion.entry.text, this.champion.streak) : say.gameOver(),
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
      sides: this.entries ? this.entries.map((e, i) => ({ label: e.text, votes: counts[i] ?? 0 })) : null,
      totalVotes: this.box?.total ?? 0,
      note: null,
      startedByLogin: this.deps.startedByLogin,
    };
  }

  // --- Drawing who's next -----------------------------------------------

  // Draws whoever comes on next: two for a fresh pair, or one challenger to
  // face the champion.
  private async drawNext(): Promise<void> {
    const { lineup } = this.deps;
    const drawn: Entrant<S>[] = [];
    if (this.champion) {
      const challenger = await lineup.draw(this.champion.entry);
      if (challenger) drawn.push(challenger);
    } else {
      const first = await lineup.draw(null);
      const second = first ? await lineup.draw(first) : null;
      if (first && second) drawn.push(first, second);
    }
    this.upNext = drawn.map((entrant) => ({ ...entrant, key: `e${++this.entryCount}` }));
  }

  // The next round's two sides. The champion keeps their side of the stage.
  private takeEntries(): [Entry<S>, Entry<S>] | null {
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
    const name = this.entries![winner].text;
    if (this.outcome === "TIEBREAK") return say.tiebreakWin(round, name);
    return say.win(round, name, percentages(counts)[winner]!, counts[winner]);
  }

  // --- The overlay ------------------------------------------------------

  private subtitle(): string | null {
    const parts = [this.deps.lineup.theme, this.deps.config.mode === "elimination" ? "Elimination" : null];
    return parts.filter(Boolean).join(" · ").toUpperCase() || null;
  }

  private enter(phase: ThisOrThatPhase, durationMs: number): void {
    this.phase = phase;
    this.endsAt = Date.now() + durationMs;
    this.phaseMs = durationMs;
    this.deps.screen.show(this.snapshot());
  }

  private card(entry: Entry<S>): ThisOrThatCard {
    const reigning = this.champion?.entry.key === entry.key ? this.champion : null;
    return {
      key: entry.key,
      act: entry.act,
      name: entry.name,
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
              defeated: this.champion.defeated.map((e) => e.text),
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
    const record: ThisOrThatRound<S> = {
      gameId: this.gameId,
      number: this.round,
      startedAt,
      outcome,
      sides: entries.map((e, i) => ({
        subject: e.subject,
        mediaId: e.media?.id ?? null,
        votes: counts[i]!,
        isWinner: this.winner === i,
      })),
      votes: this.box!.all(),
    };
    this.saves.push(
      this.deps.lineup.saveRound(record).catch((err: unknown) => {
        logger.error({ err, gameId: this.gameId, round: this.round }, "Failed to save a This or That round");
      }),
    );
  }
}
