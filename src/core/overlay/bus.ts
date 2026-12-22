import { EventEmitter } from "node:events";
import type { GameOverlayState, GameVotesUpdate } from "../games/overlayState.js";

// How long each stage of a pull is on screen. The server owns these, rather
// than the overlay, so it knows when a pull will be revealed and can hold the
// chat announcement until then instead of spoiling the drum roll.
export const PULL_TIMING = {
  drumrollMs: 3500, // "<user> is pulling a bias..." with the drum roll
  revealMs: 7000, // the idol card
  exitMs: 600, // the idol card fading out, before the next pull can start
} as const;

// What an overlay needs to show one pull. Kept to display concerns only, so
// the browser never sees database ids.
export interface OverlayPullEvent {
  type: "pull";
  text: string; // formatPull(), e.g. "LE SSERAFIM Chaewon", or the file's display name
  pulledBy: string; // the viewer, or the admin for a portal test
  mediaUrl: string | null; // null shows a text-only card
  mimeType: string | null;
  note: string | null; // a line under the idol, e.g. for pulling a bias
  // The tier the pull rolled. Sent with the pull rather than at the reveal,
  // because the teaser flashes its colour just before the reveal.
  rarity: { key: string; label: string; stars: number; color: string };
  drumrollMs: number;
  revealMs: number;
  exitMs: number;
}

// The game screen, replaced wholesale on every change. null clears it.
export interface OverlayGameEvent {
  type: "game";
  state: GameOverlayState | null;
}

export interface OverlayGameVotesEvent extends GameVotesUpdate {
  type: "game-votes";
}

export type OverlayEvent = OverlayPullEvent | OverlayGameEvent | OverlayGameVotesEvent;

export interface QueuedPull {
  // Resolves when the overlay reveals the pull. Announce it in chat no sooner.
  revealed: Promise<void>;
  // The pull is waiting for a game to finish before it plays.
  deferred: boolean;
}

// The one link between the pull and game logic in core and the web server that
// streams to OBS. Core publishes without knowing whether anything is
// listening; a pull made while no overlay is open is simply not shown.
class OverlayBus {
  private readonly emitter = new EventEmitter();
  private connected = 0;
  // When the overlay finishes the last pull it was sent. Overlays play pulls
  // one at a time, so a pull made while another is showing waits its turn.
  private busyUntil = 0;
  // While a game holds the overlay, pulls wait here rather than being drawn
  // over it, and are sent once the game ends.
  private holds = 0;
  private held: { event: OverlayPullEvent; reveal: () => void }[] = [];
  // The current game screen and tally, replayed to an overlay that connects
  // mid-game.
  private game: OverlayGameEvent | null = null;
  private votes: OverlayGameVotesEvent | null = null;

  constructor() {
    // One listener per open overlay, and nothing caps how many browser
    // sources someone adds. The default of 10 would only produce a warning.
    this.emitter.setMaxListeners(0);
  }

  private publish(event: OverlayEvent): void {
    this.emitter.emit("event", event);
  }

  // Returns the unsubscribe function. Also counts connections, for the admin
  // portal's status page.
  subscribe(listener: (event: OverlayEvent) => void): () => void {
    this.emitter.on("event", listener);
    this.connected++;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.emitter.off("event", listener);
      this.connected--;
    };
  }

  connectedCount(): number {
    return this.connected;
  }

  // What a newly connected overlay needs to catch up: the game on screen and
  // its latest tally, or an empty game screen, so an overlay that reconnects
  // after a restart drops a game that's no longer running.
  catchUp(): OverlayEvent[] {
    if (!this.game) return [{ type: "game", state: null }];
    return this.votes ? [this.game, this.votes] : [this.game];
  }

  // Sends a pull to the overlay, or holds it while a game is on.
  queuePull(event: OverlayPullEvent): QueuedPull {
    if (this.holds > 0) {
      let reveal!: () => void;
      const revealed = new Promise<void>((resolve) => (reveal = resolve));
      this.held.push({ event, reveal });
      return { revealed, deferred: true };
    }
    const revealInMs = this.reserveReveal();
    this.publish(event);
    return { revealed: delay(revealInMs), deferred: false };
  }

  // Books the overlay's next free slot for a pull and returns how long until
  // that pull is revealed. With no overlay open nothing queues, so the reveal
  // is just one drum roll away. This mirrors the overlay's own queue from the
  // server's side; the two can drift by a little network latency, not more.
  private reserveReveal(): number {
    const { drumrollMs, revealMs, exitMs } = PULL_TIMING;
    if (this.connected === 0) return drumrollMs;
    const now = Date.now();
    const start = Math.max(now, this.busyUntil);
    this.busyUntil = start + drumrollMs + revealMs + exitMs;
    return start - now + drumrollMs;
  }

  // How long until the overlay has finished the pulls it's already been sent.
  idleInMs(): number {
    return this.connected === 0 ? 0 : Math.max(0, this.busyUntil - Date.now());
  }

  // Keeps new pulls off the overlay until the returned function is called.
  // Pulls already sent still play; wait idleInMs() for them.
  holdPulls(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      if (this.holds > 0) return;
      const waiting = this.held;
      this.held = [];
      for (const { event, reveal } of waiting) {
        const revealInMs = this.reserveReveal();
        this.publish(event);
        setTimeout(reveal, revealInMs);
      }
    };
  }

  // Draws a game screen, or clears it with null.
  showGame(state: GameOverlayState | null): void {
    this.game = state ? { type: "game", state } : null;
    this.votes = null;
    this.publish({ type: "game", state });
  }

  gameVotes(update: GameVotesUpdate): void {
    this.votes = { type: "game-votes", ...update };
    this.publish(this.votes);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const overlayBus = new OverlayBus();
