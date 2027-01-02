import type { GameKind } from "@prisma/client";
import { logger } from "../../logger.js";
import { overlayBus } from "../overlay/bus.js";
import { setSetting } from "../settings/settingsService.js";
import type { GuessTheIdolConfig } from "./guessTheIdol/config.js";
import { loadPictures } from "./guessTheIdol/pool.js";
import { GuessTheIdolSession } from "./guessTheIdol/session.js";
import type { NameScrambleConfig } from "./nameScramble/config.js";
import { allNames, loadScrambleData, namesToPlay } from "./nameScramble/pool.js";
import { NameScrambleSession } from "./nameScramble/session.js";
import { abortInterruptedGames, createGameRecord, finishGameRecord } from "./records.js";
import { sleep } from "./timing.js";
import type { SongsConfig, ThisOrThatConfig } from "./thisOrThat/config.js";
import { IdolLineup } from "./thisOrThat/idolLineup.js";
import { distinctIdols, loadContestants } from "./thisOrThat/pool.js";
import { ThisOrThatSession, type GameScreen } from "./thisOrThat/session.js";
import { SongLineup } from "./thisOrThat/songLineup.js";
import { actsToPlay, gatherSongs, loadSongActs, songsNeeded } from "./thisOrThat/songPool.js";
import {
  STREAM_VENUE,
  type GameAnnouncer,
  type GameSession,
  type GameStatusView,
  type Participant,
  type StopReason,
  type VenueId,
} from "./types.js";

interface Running {
  // Null until the Game row exists and the session is built.
  session: GameSession | null;
  controller: AbortController;
  startedByLogin: string;
  done: Promise<void>;
}

// A game that has passed its checks and can be recorded and played.
interface PreparedGame {
  kind: GameKind;
  config: unknown;
  create(deps: {
    gameId: string;
    announcer: GameAnnouncer;
    screen: GameScreen;
    signal: AbortSignal;
    startedByLogin: string;
  }): GameSession;
}

export type StartResult = { ok: true; gameId: string } | { ok: false; error: string };

// The stream venue draws on the OBS overlay, and keeps bias pulls off it while
// a game is on.
const overlayScreen: GameScreen = {
  show: (state) => overlayBus.showGame(state),
  votes: (update) => overlayBus.gameVotes(update),
};

// Runs games, one at a time per venue, and routes chat to them. Knows nothing
// about any platform: the Twitch client hands it messages and an announcer.
class GameManager {
  private readonly running = new Map<VenueId, Running>();
  private readonly announcers = new Map<VenueId, GameAnnouncer>();

  attachAnnouncer(venue: VenueId, announcer: GameAnnouncer | null): void {
    if (announcer) this.announcers.set(venue, announcer);
    else this.announcers.delete(venue);
  }

  hasAnnouncer(venue: VenueId): boolean {
    return this.announcers.has(venue);
  }

  isRunning(venue: VenueId): boolean {
    return this.running.has(venue);
  }

  // Run once at startup.
  async recoverInterrupted(): Promise<void> {
    const count = await abortInterruptedGames();
    if (count > 0) logger.warn({ count }, "Marked games cut off by a restart as aborted");
  }

  startThisOrThat(config: ThisOrThatConfig, startedByLogin: string): Promise<StartResult> {
    return this.start(startedByLogin, async () => {
      const pool = await loadContestants(config.actIds);
      if (distinctIdols(pool) < 2) {
        return config.actIds.length > 0
          ? "Those groups have fewer than two idols with an image or clip."
          : "Fewer than two idols have an image or clip yet.";
      }
      await setSetting("games.thisOrThat.lastConfig", config);
      return {
        kind: "THIS_OR_THAT_IDOL",
        config,
        create: (deps) => new ThisOrThatSession({ ...deps, config, lineup: new IdolLineup(pool) }),
      };
    });
  }

  // Looks up every song the game needs before it starts, so losing Deezer
  // partway through can't hold up a round.
  startThisOrThatSongs(config: SongsConfig, startedByLogin: string): Promise<StartResult> {
    return this.start(startedByLogin, async () => {
      const acts = actsToPlay(await loadSongActs(config.actIds), config.pictures);
      if (acts.length === 0) return "No group with a Deezer artist ID fits those options.";
      const { songs, failed } = await gatherSongs(acts, songsNeeded(config.mode, config.rounds));
      if (failed > 0) logger.warn({ failed, songs: songs.length }, "Some songs couldn't be looked up");
      if (new Set(songs.map((s) => s.key)).size < 2) {
        return failed > 0
          ? "Couldn't get songs from Deezer. Try again in a minute."
          : "Those groups have fewer than two songs on Deezer.";
      }
      await setSetting("games.thisOrThatSongs.lastConfig", config);
      return {
        kind: "THIS_OR_THAT_SONG",
        config,
        create: (deps) => new ThisOrThatSession({ ...deps, config, lineup: new SongLineup(songs) }),
      };
    });
  }

  startGuessTheIdol(config: GuessTheIdolConfig, startedByLogin: string): Promise<StartResult> {
    return this.start(startedByLogin, async () => {
      const pictures = await loadPictures(config);
      if (pictures.length === 0) return "No idol has a file that fits those options.";
      await setSetting("games.guessTheIdol.lastConfig", config);
      return {
        kind: "GUESS_THE_IDOL",
        config,
        create: (deps) => new GuessTheIdolSession({ ...deps, config, pictures }),
      };
    });
  }

  startNameScramble(config: NameScrambleConfig, startedByLogin: string): Promise<StartResult> {
    return this.start(startedByLogin, async () => {
      const everyName = allNames(await loadScrambleData(), config.names);
      const names = namesToPlay(everyName, config);
      if (names.length === 0) return "No name fits those options.";
      await setSetting("games.nameScramble.lastConfig", config);
      return {
        kind: "NAME_SCRAMBLE",
        config,
        create: (deps) => new NameScrambleSession({ ...deps, config, names, everyName }),
      };
    });
  }

  // Starts a game on stream. prepare checks it can be played, giving either
  // the reason it can't or what's needed to play it.
  private async start(
    startedByLogin: string,
    prepare: () => Promise<PreparedGame | string>,
  ): Promise<StartResult> {
    const venue = STREAM_VENUE;
    if (this.running.has(venue)) return { ok: false, error: "A game is already running." };
    const announcer = this.announcers.get(venue);
    if (!announcer) return { ok: false, error: "Twitch chat isn't connected, so nobody could play." };

    // Claimed before the first await, so two quick presses can't both start.
    const controller = new AbortController();
    const entry: Running = { session: null, controller, startedByLogin, done: Promise.resolve() };
    this.running.set(venue, entry);

    try {
      const game = await prepare();
      if (typeof game === "string") {
        this.running.delete(venue);
        return { ok: false, error: game };
      }
      const gameId = await createGameRecord({ kind: game.kind, venue, config: game.config, startedByLogin });
      entry.session = game.create({
        gameId,
        announcer,
        screen: overlayScreen,
        signal: controller.signal,
        startedByLogin,
      });
      entry.done = this.play(venue, entry);
      return { ok: true, gameId };
    } catch (err) {
      this.running.delete(venue);
      throw err;
    }
  }

  // Plays a session to the end, keeping pulls off the overlay meanwhile, and
  // records how it ended. Never rejects.
  private async play(venue: VenueId, entry: Running): Promise<void> {
    const session = entry.session!;
    const release = overlayBus.holdPulls();
    let status: "FINISHED" | "STOPPED" | "ABORTED" = "FINISHED";
    try {
      // Pulls already sent to the overlay finish first.
      await sleep(overlayBus.idleInMs(), entry.controller.signal);
      await session.run();
    } catch (err) {
      const why = entry.controller.signal.aborted ? (entry.controller.signal.reason as StopReason) : null;
      if (why) {
        status = why === "stop" ? "STOPPED" : "ABORTED";
        await session
          .onStopped(why)
          .catch((e: unknown) => logger.error({ err: e }, "Error tidying a stopped game"));
      } else {
        status = "ABORTED";
        logger.error({ err, gameId: session.gameId }, "A game failed");
        await session.onStopped("shutdown").catch(() => {});
      }
    } finally {
      release();
      this.running.delete(venue);
      await finishGameRecord(session.gameId, status).catch((err: unknown) => {
        logger.error({ err, gameId: session.gameId }, "Failed to record how a game ended");
      });
    }
  }

  // Stops the venue's game and waits until it has tidied up.
  async stop(venue: VenueId, why: StopReason = "stop"): Promise<boolean> {
    const entry = this.running.get(venue);
    if (!entry) return false;
    entry.controller.abort(why);
    await entry.done;
    return true;
  }

  async stopAll(why: StopReason): Promise<void> {
    await Promise.all([...this.running.keys()].map((venue) => this.stop(venue, why)));
  }

  // A chat message from the venue's chat. True when a game took it.
  handleChat(venue: VenueId, participant: Participant, text: string): boolean {
    const session = this.running.get(venue)?.session;
    return session ? session.handleMessage(participant, text) : false;
  }

  status(venue: VenueId): GameStatusView | { starting: true; startedByLogin: string } | null {
    const entry = this.running.get(venue);
    if (!entry) return null;
    return entry.session?.status() ?? { starting: true, startedByLogin: entry.startedByLogin };
  }
}

export const games = new GameManager();
