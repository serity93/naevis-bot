import { logger } from "../../../logger.js";
import { mediaUrl } from "../../idols/mediaService.js";
import type { GuessTheIdolOverlayState, GuessTheIdolPhase } from "../overlayState.js";
import type { GameScreen } from "../thisOrThat/session.js";
import { contestantLines, contestantText } from "../thisOrThat/pool.js";
import { sleep } from "../timing.js";
import {
  participantKey,
  type GameAnnouncer,
  type GameSession,
  type GameStatusView,
  type Participant,
  type StopReason,
} from "../types.js";
import type { GuessTheIdolConfig } from "./config.js";
import { guessKey, pickFocus, standings, ZOOMS, type Focus, type Win } from "./logic.js";
import { guessTheIdolMessages as say } from "./messages.js";
import { guessesFor, PicturePicker, pictureStillThere, type Picture } from "./pool.js";
import { saveGuessRound, type GuessRoundRecord } from "./store.js";

// How long the parts of a game that aren't configurable last.
export const GUESS_THE_IDOL_TIMING = {
  introMs: 6000, // the title and how to play
  // "Time's up!", with guesses still taken: viewers see the stream a few
  // seconds late, so a guess they made in time arrives after the clock.
  graceMs: 3000,
  gameOverMs: 20_000, // the leaderboard
  stoppedMs: 3000, // "Game stopped" after Stop is pressed
};

export const GUESS_THE_IDOL_TITLE = "Guess the Idol";

// How many the leaderboard on screen has room for.
const LEADERBOARD_SHOWN = 10;

export interface GuessTheIdolDeps {
  gameId: string;
  config: GuessTheIdolConfig;
  pictures: Picture[];
  announcer: GameAnnouncer;
  screen: GameScreen;
  signal: AbortSignal;
  startedByLogin: string;
  rng?: () => number;
  saveRound?: (record: GuessRoundRecord) => Promise<void>;
  stillThere?: (mediaId: string) => Promise<boolean>;
  timing?: typeof GUESS_THE_IDOL_TIMING;
}

// The round being played.
interface Round {
  number: number;
  picture: Picture;
  focus: Focus;
  accepted: Set<string>;
  startedAt: number;
  zoom: number; // index into ZOOMS
  open: boolean;
  win: (Win & { participant: Participant; guess: string; at: Date }) | null;
  // Aborted by the winning guess, to cut the round short.
  won: AbortController;
}

// One game of Guess the Idol, from the intro to the leaderboard. A guess is a
// chat message that is exactly the answer; anything else is ordinary chat.
export class GuessTheIdolSession implements GameSession {
  readonly gameId: string;
  private readonly picker: PicturePicker;
  private readonly rng: () => number;
  private readonly saveRound: (record: GuessRoundRecord) => Promise<void>;
  private readonly stillThere: (mediaId: string) => Promise<boolean>;
  private readonly timing: typeof GUESS_THE_IDOL_TIMING;

  private phase: GuessTheIdolPhase | "waiting" = "waiting";
  private endsAt: number | null = null;
  private phaseMs = 0;
  private seq = 0;
  private round: Round | null = null;
  // Drawn while the previous answer is up, so its file can preload.
  private upNext: Picture | null = null;
  private readonly wins: Win[] = [];
  private readonly saves: Promise<void>[] = [];

  constructor(private readonly deps: GuessTheIdolDeps) {
    this.gameId = deps.gameId;
    this.rng = deps.rng ?? Math.random;
    this.picker = new PicturePicker(deps.pictures, this.rng);
    this.saveRound = deps.saveRound ?? saveGuessRound;
    this.stillThere = deps.stillThere ?? pictureStillThere;
    this.timing = deps.timing ?? GUESS_THE_IDOL_TIMING;
  }

  async run(): Promise<void> {
    try {
      await this.play();
    } finally {
      if (this.round) this.round.open = false;
      await Promise.allSettled(this.saves);
    }
  }

  private async play(): Promise<void> {
    const { config: c, signal } = this.deps;

    await this.drawNext();
    this.enter("intro", this.timing.introMs);
    this.announce(say.starting(c));
    await sleep(this.timing.introMs, signal);

    for (let number = 1; number <= c.rounds; number++) {
      const picture = this.upNext;
      // Only when every file has been deleted since the game started.
      if (!picture) break;
      this.upNext = null;
      const round = this.openRound(number, picture);
      this.announce(say.roundStart(number, c.rounds, c.roundSeconds, c.requireAct));
      await this.takeGuesses(round);
      round.open = false;

      if (round.win) this.wins.push(round.win);
      this.record(round);
      if (number < c.rounds) await this.drawNext();

      this.enter("result", c.pauseSeconds * 1000);
      const answer = contestantText(picture.contestant);
      this.announce(
        round.win ? say.win(number, round.win.name, answer, round.win.points) : say.nobody(answer),
      );
      await sleep(c.pauseSeconds * 1000, signal);
    }

    this.round = null;
    this.enter("gameover", this.timing.gameOverMs);
    this.announce(say.gameOver(standings(this.wins)));
    await sleep(this.timing.gameOverMs, signal);
    this.deps.screen.show(null);
  }

  // Runs a round's clock: each zoom for an equal share of the time, then the
  // grace period. Returns early on the winning guess.
  private async takeGuesses(round: Round): Promise<void> {
    const totalMs = this.deps.config.roundSeconds * 1000;
    for (let zoom = 0; zoom < ZOOMS.length; zoom++) {
      round.zoom = zoom;
      this.enter("guessing", totalMs, round.startedAt + totalMs);
      await this.untilWon(round, round.startedAt + (totalMs * (zoom + 1)) / ZOOMS.length);
      if (round.win) return;
    }
    this.enter("timesup", this.timing.graceMs);
    await this.untilWon(round, Date.now() + this.timing.graceMs);
  }

  // Waits for a time, or until the round is won. Rejects if the game stops.
  private async untilWon(round: Round, at: number): Promise<void> {
    const { signal } = this.deps;
    try {
      await sleep(at - Date.now(), AbortSignal.any([signal, round.won.signal]));
    } catch (err) {
      if (signal.aborted) throw signal.reason;
      if (!round.won.signal.aborted) throw err;
    }
  }

  async onStopped(why: StopReason): Promise<void> {
    this.round = null;
    if (why === "stop") {
      this.enter("stopped", this.timing.stoppedMs);
      this.announce(say.stopped());
      await new Promise((resolve) => setTimeout(resolve, this.timing.stoppedMs));
    }
    this.deps.screen.show(null);
  }

  handleMessage(participant: Participant, text: string): boolean {
    const round = this.round;
    if (!round || !round.accepted.has(guessKey(text))) return false;
    // The right answer is taken even when it's too late to win, so it doesn't
    // reach commands or AI chat. The streamer sees the picture before chat
    // does, so theirs never wins.
    if (round.open && !round.win && !participant.isStreamer) {
      const at = new Date();
      round.win = {
        key: participantKey(participant),
        name: participant.displayName,
        points: ZOOMS[round.zoom]!.points,
        ms: at.getTime() - round.startedAt,
        participant,
        guess: text.trim(),
        at,
      };
      round.won.abort();
    }
    return true;
  }

  status(): GameStatusView {
    return {
      gameId: this.gameId,
      title: GUESS_THE_IDOL_TITLE,
      subtitle: this.subtitle(),
      phase: this.phase,
      round: this.round?.number ?? 0,
      totalRounds: this.deps.config.rounds,
      endsAt: this.endsAt,
      sides: null,
      totalVotes: 0,
      note: this.note(),
      startedByLogin: this.deps.startedByLogin,
    };
  }

  // A line for the portal. It never gives the answer away early, since the
  // streamer may have the page open on stream.
  private note(): string | null {
    const round = this.round;
    if (!round) return null;
    if (this.phase === "guessing") return `Zoom ${round.zoom + 1} of ${ZOOMS.length}.`;
    if (this.phase !== "result") return null;
    const answer = contestantText(round.picture.contestant);
    return round.win ? `${round.win.name} guessed ${answer}.` : `Nobody guessed ${answer}.`;
  }

  // --- Rounds -------------------------------------------------------------

  private async drawNext(): Promise<void> {
    this.upNext = null;
    // A deleted file would be a blank round, so it's passed over.
    for (let tries = 0; tries < 50; tries++) {
      const picture = this.picker.next();
      if (!picture) return;
      if (await this.stillThere(picture.mediaId)) {
        this.upNext = picture;
        return;
      }
    }
  }

  private openRound(number: number, picture: Picture): Round {
    this.round = {
      number,
      picture,
      focus: pickFocus(this.rng),
      accepted: guessesFor(picture, this.deps.config.requireAct),
      startedAt: Date.now(),
      zoom: 0,
      open: true,
      win: null,
      won: new AbortController(),
    };
    return this.round;
  }

  private record(round: Round): void {
    const { win } = round;
    this.saves.push(
      this.saveRound({
        gameId: this.gameId,
        number: round.number,
        startedAt: new Date(round.startedAt),
        contestant: round.picture.contestant,
        mediaId: round.picture.mediaId,
        win: win && {
          participant: win.participant,
          guess: win.guess,
          at: win.at,
          points: win.points,
          ms: win.ms,
        },
      }).catch((err: unknown) => {
        logger.error(
          { err, gameId: this.gameId, round: round.number },
          "Failed to save a Guess the Idol round",
        );
      }),
    );
  }

  private announce(text: string): void {
    this.deps.announcer.say(text).catch((err: unknown) => {
      logger.error({ err }, "Failed to announce a Guess the Idol message");
    });
  }

  // --- The overlay ----------------------------------------------------------

  private subtitle(): string | null {
    return this.deps.config.requireAct ? "HARD MODE" : null;
  }

  private enter(phase: GuessTheIdolPhase, durationMs: number, endsAt = Date.now() + durationMs): void {
    this.phase = phase;
    this.endsAt = endsAt;
    this.phaseMs = durationMs;
    this.deps.screen.show(this.snapshot(phase));
  }

  private snapshot(phase: GuessTheIdolPhase): GuessTheIdolOverlayState {
    const round = this.round;
    const revealed = phase === "result";
    const table = phase === "gameover" ? standings(this.wins) : null;
    // The answer is shown whole, whichever zoom it was guessed at.
    const zoom = round && phase === "guessing" ? round.zoom : ZOOMS.length - 1;
    return {
      kind: "guessTheIdol",
      gameId: this.gameId,
      seq: ++this.seq,
      phase,
      title: GUESS_THE_IDOL_TITLE,
      subtitle: this.subtitle(),
      requireAct: this.deps.config.requireAct,
      round: round?.number ?? 0,
      totalRounds: this.deps.config.rounds,
      endsAt: this.endsAt ?? Date.now(),
      phaseMs: this.phaseMs,
      serverNow: Date.now(),
      zoom,
      zooms: ZOOMS.length,
      points: ZOOMS[zoom]!.points,
      picture: round && {
        url: mediaUrl(round.picture.path),
        mimeType: round.picture.mimeType,
        scale: ZOOMS[zoom]!.scale,
        focus: round.focus,
      },
      // Real names even for a file with a custom one: they're the answer.
      answer: round && revealed ? contestantLines(round.picture.contestant) : null,
      winner: round?.win && revealed ? { name: round.win.name, points: round.win.points } : null,
      leaderboard: table && {
        top: table
          .slice(0, LEADERBOARD_SHOWN)
          .map(({ place, name, points, wins }) => ({ place, name, points, wins })),
        more: Math.max(0, table.length - LEADERBOARD_SHOWN),
      },
      preload: this.upNext ? [mediaUrl(this.upNext.path)] : [],
    };
  }
}
