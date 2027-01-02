import { logger } from "../../../logger.js";
import { mediaUrl } from "../../idols/mediaService.js";
import { guessKey, standings, type Win } from "../guessTheIdol/logic.js";
import type { RightGuess } from "../guessTheIdol/store.js";
import type { NameScrambleOverlayState, NameScramblePhase } from "../overlayState.js";
import type { GameScreen } from "../thisOrThat/session.js";
import { sleep } from "../timing.js";
import {
  participantKey,
  type GameAnnouncer,
  type GameSession,
  type GameStatusView,
  type Participant,
  type StopReason,
} from "../types.js";
import type { NameScrambleConfig } from "./config.js";
import { answerBook, scramble, type RightAnswers } from "./logic.js";
import { nameScrambleMessages as say } from "./messages.js";
import { NamePicker, pickPicture, type ScrambleName, type ScramblePicture } from "./pool.js";
import { saveScrambleRound, type ScrambleRoundRecord } from "./store.js";

// How long the parts of a game that aren't configurable last.
export const NAME_SCRAMBLE_TIMING = {
  introMs: 6000, // the title and how to play
  // "Time's up!", with guesses still taken: viewers see the stream a few
  // seconds late, so a guess they made in time arrives after the clock.
  graceMs: 3000,
  gameOverMs: 20_000, // the leaderboard
  stoppedMs: 3000, // "Game stopped" after Stop is pressed
};

export const NAME_SCRAMBLE_TITLE = "Name Scramble";

const POINTS = 1;
// How many the leaderboard on screen has room for.
const LEADERBOARD_SHOWN = 10;

export interface NameScrambleDeps {
  gameId: string;
  config: NameScrambleConfig;
  // The names that can come up, and every name there is, which decides what
  // else a scramble could spell.
  names: readonly ScrambleName[];
  everyName: readonly ScrambleName[];
  announcer: GameAnnouncer;
  screen: GameScreen;
  signal: AbortSignal;
  startedByLogin: string;
  rng?: () => number;
  saveRound?: (record: ScrambleRoundRecord) => Promise<void>;
  stillThere?: (mediaId: string) => Promise<boolean>;
  timing?: typeof NAME_SCRAMBLE_TIMING;
}

interface Drawn {
  name: ScrambleName;
  picture: ScramblePicture | null;
}

// The round being played.
interface Round extends Drawn {
  number: number;
  answers: RightAnswers;
  scrambled: string[];
  startedAt: number;
  open: boolean;
  winner: (Win & RightGuess) | null;
  // Aborted by the winning guess, which ends the round early.
  won: AbortController;
}

// One game of Name Scramble, from the intro to the leaderboard. A guess is a
// chat message that is exactly the answer; anything else is ordinary chat. The
// first right one wins the round, for a point.
export class NameScrambleSession implements GameSession {
  readonly gameId: string;
  private readonly picker: NamePicker;
  private readonly answersTo: ReturnType<typeof answerBook>;
  private readonly rng: () => number;
  private readonly saveRound: (record: ScrambleRoundRecord) => Promise<void>;
  private readonly timing: typeof NAME_SCRAMBLE_TIMING;

  private phase: NameScramblePhase | "waiting" = "waiting";
  private endsAt: number | null = null;
  private phaseMs = 0;
  private seq = 0;
  private round: Round | null = null;
  // Drawn while the previous answer is up, so its picture can preload.
  private upNext: Drawn | null = null;
  private readonly wins: Win[] = [];
  private readonly saves: Promise<void>[] = [];

  constructor(private readonly deps: NameScrambleDeps) {
    this.gameId = deps.gameId;
    this.rng = deps.rng ?? Math.random;
    this.picker = new NamePicker(deps.names, this.rng);
    this.answersTo = answerBook(
      deps.everyName.map((n) => n.parts),
      deps.config.mode,
    );
    this.saveRound = deps.saveRound ?? saveScrambleRound;
    this.timing = deps.timing ?? NAME_SCRAMBLE_TIMING;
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

    this.upNext = await this.draw();
    this.enter("intro", this.timing.introMs);
    this.announce(say.starting(c));
    await sleep(this.timing.introMs, signal);

    for (let number = 1; number <= c.rounds && this.upNext; number++) {
      const round = this.openRound(number, this.upNext);
      this.upNext = null;
      this.enter("guessing", c.roundSeconds * 1000);
      this.announce(say.roundStart(number, c.rounds, c.roundSeconds, c.names));
      await this.untilWon(round, c.roundSeconds * 1000);
      if (!round.winner) {
        this.enter("timesup", this.timing.graceMs);
        await this.untilWon(round, this.timing.graceMs);
      }
      round.open = false;

      if (round.winner) this.wins.push(round.winner);
      this.record(round);
      if (number < c.rounds) this.upNext = await this.draw();

      this.enter("result", c.pauseSeconds * 1000);
      this.announce(this.resultText(round));
      await sleep(c.pauseSeconds * 1000, signal);
    }

    this.round = null;
    this.enter("gameover", this.timing.gameOverMs);
    this.announce(say.gameOver(standings(this.wins)));
    await sleep(this.timing.gameOverMs, signal);
    this.deps.screen.show(null);
  }

  // Waits, or until a guess wins the round. Rejects if the game stops.
  private async untilWon(round: Round, ms: number): Promise<void> {
    const { signal } = this.deps;
    try {
      await sleep(ms, AbortSignal.any([signal, round.won.signal]));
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
    if (!round || !round.answers.has(guessKey(text))) return false;
    // The right answer is taken even when it's too late to win, so it doesn't
    // reach commands or AI chat.
    if (!round.open || round.winner) return true;
    const at = new Date();
    round.winner = {
      key: participantKey(participant),
      name: participant.displayName,
      points: POINTS,
      ms: at.getTime() - round.startedAt,
      participant,
      guess: text.trim(),
      at,
    };
    round.won.abort();
    return true;
  }

  status(): GameStatusView {
    return {
      gameId: this.gameId,
      title: NAME_SCRAMBLE_TITLE,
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
    if (!round || this.phase !== "result") return null;
    return `${round.winner?.name ?? "Nobody"} unscrambled ${round.name.parts.join(" ")}.`;
  }

  private resultText(round: Round): string {
    const answer = round.name.parts.join(" ");
    if (!round.winner) return say.nobody(answer);
    const typed = round.answers.get(guessKey(round.winner.guess))!;
    const also = guessKey(typed) === guessKey(answer) ? null : typed;
    return say.win(round.number, round.winner.name, answer, also);
  }

  // --- Rounds -------------------------------------------------------------

  private async draw(): Promise<Drawn | null> {
    const name = this.picker.next();
    return name && { name, picture: await pickPicture(name, this.rng, this.deps.stillThere) };
  }

  private openRound(number: number, { name, picture }: Drawn): Round {
    const answers = this.answersTo(name.parts);
    this.round = {
      number,
      name,
      picture,
      answers,
      scrambled: scramble(name.parts, this.deps.config.mode, answers, this.rng),
      startedAt: Date.now(),
      open: true,
      winner: null,
      won: new AbortController(),
    };
    return this.round;
  }

  private record(round: Round): void {
    const { name, winner } = round;
    this.saves.push(
      this.saveRound({
        gameId: this.gameId,
        number: round.number,
        startedAt: new Date(round.startedAt),
        answer: name.parts.join(" "),
        scrambled: round.scrambled.join(" "),
        idolId: name.idolId,
        actId: this.deps.config.names === "idol" ? null : name.actIds[0]!,
        winner,
      }).catch((err: unknown) => {
        logger.error(
          { err, gameId: this.gameId, round: round.number },
          "Failed to save a Name Scramble round",
        );
      }),
    );
  }

  private announce(text: string): void {
    this.deps.announcer.say(text).catch((err: unknown) => {
      logger.error({ err }, "Failed to announce a Name Scramble message");
    });
  }

  // --- The overlay ----------------------------------------------------------

  private subtitle(): string | null {
    return this.deps.config.mode === "hard" ? "HARD MODE" : null;
  }

  private enter(phase: NameScramblePhase, durationMs: number): void {
    this.phase = phase;
    this.endsAt = Date.now() + durationMs;
    this.phaseMs = durationMs;
    this.deps.screen.show(this.snapshot(phase));
  }

  private snapshot(phase: NameScramblePhase): NameScrambleOverlayState {
    const round = this.round;
    const revealed = phase === "result" ? round : null;
    const table = phase === "gameover" ? standings(this.wins) : null;
    // While a round is on, its own picture, in case the overlay reloaded.
    const ahead = revealed ? this.upNext?.picture : (round ?? this.upNext)?.picture;
    return {
      kind: "nameScramble",
      gameId: this.gameId,
      seq: ++this.seq,
      phase,
      title: NAME_SCRAMBLE_TITLE,
      subtitle: this.subtitle(),
      names: this.deps.config.names,
      round: round?.number ?? 0,
      totalRounds: this.deps.config.rounds,
      endsAt: this.endsAt ?? Date.now(),
      phaseMs: this.phaseMs,
      serverNow: Date.now(),
      scrambled: round?.scrambled ?? null,
      answer: revealed && [...revealed.name.parts],
      picture: revealed?.picture
        ? { url: mediaUrl(revealed.picture.path), mimeType: revealed.picture.mimeType }
        : null,
      winner: revealed?.winner ? { name: revealed.winner.name, points: revealed.winner.points } : null,
      leaderboard: table && {
        top: table
          .slice(0, LEADERBOARD_SHOWN)
          .map(({ place, name, points, wins }) => ({ place, name, points, wins })),
        more: Math.max(0, table.length - LEADERBOARD_SHOWN),
      },
      preload: ahead ? [mediaUrl(ahead.path)] : [],
    };
  }
}
