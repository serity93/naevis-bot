import { EventEmitter } from "node:events";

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
  text: string; // formatPull(), e.g. "LE SSERAFIM Chaewon"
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

export type OverlayEvent = OverlayPullEvent;

// The one link between the pull logic in core and the web server that streams
// to OBS. Core publishes without knowing whether anything is listening; a pull
// made while no overlay is open is simply not shown.
class OverlayBus {
  private readonly emitter = new EventEmitter();
  private connected = 0;
  // When the overlay finishes the last pull it was sent. Overlays play pulls
  // one at a time, so a pull made while another is showing waits its turn.
  private busyUntil = 0;

  constructor() {
    // One listener per open overlay, and nothing caps how many browser
    // sources someone adds. The default of 10 would only produce a warning.
    this.emitter.setMaxListeners(0);
  }

  publish(event: OverlayEvent): void {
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

  // Books the overlay's next free slot for a pull and returns how long until
  // that pull is revealed. With no overlay open nothing queues, so the reveal
  // is just one drum roll away. This mirrors the overlay's own queue from the
  // server's side; the two can drift by a little network latency, not more.
  reserveReveal(): number {
    const { drumrollMs, revealMs, exitMs } = PULL_TIMING;
    if (this.connected === 0) return drumrollMs;
    const now = Date.now();
    const start = Math.max(now, this.busyUntil);
    this.busyUntil = start + drumrollMs + revealMs + exitMs;
    return start - now + drumrollMs;
  }
}

export const overlayBus = new OverlayBus();
