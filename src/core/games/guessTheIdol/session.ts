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
import { guessKey, pickFocus, pointsAt, standings, ZOOMS, type Focus, type Win } from "./logic.js";
import { guessTheIdolMessages as say } from "./messages.js";
import { guessesFor, PicturePicker, pictureStillThere, type Picture } from "./pool.js";
import { saveGuessRound, type GuessRoundRecord, type RightGuess } from "./store.js";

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
// And the box of who's got it, when everyone can score.
const GUESSED_SHOWN = 10;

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
  // Everyone who's scored, first to get it first. At most one of them unless
  // everyone can score.
  right: (Win & RightGuess)[];
  // Aborted by a winning guess that ends the round early.
  won: AbortController;
}

// One game of Guess the Idol, from the intro to the leaderboard. A guess is a
// chat message that is exactly the answer; anything else is ordinary chat.
//
// When everyone can score, a right guess doesn't end the round. The player's
// name goes up on the overlay straight away, which is the only sign they got
// it: chat hears nothing until the round is over.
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

      this.wins.push(...round.right);
      this.record(round);
      if (number < c.rounds) await this.drawNext();

      this.enter("result", c.pauseSeconds * 1000);
      const answer = contestantText(picture.contestant);
      this.announce(this.resultText(round, answer));
      await sleep(c.pauseSeconds * 1000, signal);
    }

    this.round = null;
    this.enter("gameover", this.timing.gameOverMs);
    this.announce(say.gameOver(standings(this.wins)));
    await sleep(this.timing.gameOverMs, signal);
    this.deps.screen.show(null);
  }

  // Runs a round's clock: each zoom for an equal share of the time, then the
  // grace period. Returns early on a guess that ends the round.
  private async takeGuesses(round: Round): Promise<void> {
    const totalMs = this.deps.config.roundSeconds * 1000;
    for (let zoom = 0; zoom < ZOOMS.length; zoom++) {
      round.zoom = zoom;
      this.enter("guessing", totalMs, round.startedAt + totalMs);
      await this.untilWon(round, round.startedAt + (totalMs * (zoom + 1)) / ZOOMS.length);
      if (round.won.signal.aborted) return;
    }
    this.enter("timesup", this.timing.graceMs);
    await this.untilWon(round, Date.now() + this.timing.graceMs);
  }

  // Waits for a time, or until a guess ends the round. Rejects if the game stops.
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
    // The right answer is taken even when it doesn't score, so it doesn't reach
    // commands or AI chat.
    const key = participantKey(participant);
    const isFirst = round.right.length === 0;
    if (!round.open || !(isFirst || this.everyone) || round.right.some((r) => r.key === key)) return true;
    const at = new Date();
    round.right.push({
      key,
      name: participant.displayName,
      points: pointsAt(round.zoom, this.deps.config.scoring, isFirst),
      ms: at.getTime() - round.startedAt,
      participant,
      guess: text.trim(),
      at,
    });
    if (!this.everyone) round.won.abort();
    // The same screen again, with their name on it.
    else if (this.phase === "guessing" || this.phase === "timesup") {
      this.deps.screen.show(this.snapshot(this.phase));
    }
    return true;
  }

  private get everyone(): boolean {
    return this.deps.config.scoring === "everyone";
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
    const got = this.everyone ? ` ${round.right.length} got it.` : "";
    if (this.phase === "guessing") return `Zoom ${round.zoom + 1} of ${ZOOMS.length}.${got}`;
    if (this.phase === "timesup") return got.trim() || null;
    if (this.phase !== "result") return null;
    const answer = contestantText(round.picture.contestant);
    const first = round.right[0];
    if (!first) return `Nobody guessed ${answer}.`;
    return this.everyone
      ? `${first.name} guessed ${answer} first.${got}`
      : `${first.name} guessed ${answer}.`;
  }

  private resultText(round: Round, answer: string): string {
    const first = round.right[0];
    if (!first) return say.nobody(answer);
    return this.everyone
      ? say.firstOf(round.number, first.name, answer, first.points, round.right.length - 1)
      : say.win(round.number, first.name, answer, first.points);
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
      right: [],
      won: new AbortController(),
    };
    return this.round;
  }

  private record(round: Round): void {
    this.saves.push(
      this.saveRound({
        gameId: this.gameId,
        number: round.number,
        startedAt: new Date(round.startedAt),
        contestant: round.picture.contestant,
        mediaId: round.picture.mediaId,
        right: round.right.map(({ participant, guess, at, points, ms }) => ({
          participant,
          guess,
          at,
          points,
          ms,
        })),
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
    const modes = [this.everyone && "EVERYONE SCORES", this.deps.config.requireAct && "HARD MODE"];
    return modes.filter(Boolean).join(" · ") || null;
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
    const first = round?.right[0];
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
      points: pointsAt(zoom, this.deps.config.scoring, !first),
      picture: round && {
        url: mediaUrl(round.picture.path),
        mimeType: round.picture.mimeType,
        scale: ZOOMS[zoom]!.scale,
        focus: round.focus,
      },
      // Real names even for a file with a custom one: they're the answer.
      answer: round && revealed ? contestantLines(round.picture.contestant) : null,
      winner: first && revealed ? { name: first.name, points: first.points } : null,
      everyone: this.everyone,
      guessed: round && this.everyone ? guessedBox(round.right) : null,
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

// The box of who's got it: the first to, then the newest, so everyone sees
// their own name go up however many there are.
function guessedBox(right: Round["right"]): GuessTheIdolOverlayState["guessed"] {
  const [first, ...rest] = right.map(({ name, points }) => ({ name, points }));
  const newest = rest.reverse().slice(0, GUESSED_SHOWN - 1);
  return { count: right.length, players: first ? [first, ...newest] : [] };
}
