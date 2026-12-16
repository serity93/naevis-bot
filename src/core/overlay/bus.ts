import { EventEmitter } from "node:events";

// What an overlay needs to show one pull. Kept to display concerns only, so
// the browser never sees database ids.
export interface OverlayPullEvent {
  type: "pull";
  text: string; // formatPull(), e.g. "LE SSERAFIM Chaewon"
  pulledBy: string | null; // null for the portal's test button
  mediaUrl: string | null; // null shows a text-only card
  mimeType: string | null;
}

export type OverlayEvent = OverlayPullEvent;

// The one link between the pull logic in core and the web server that streams
// to OBS. Core publishes without knowing whether anything is listening; a pull
// made while no overlay is open is simply not shown.
class OverlayBus {
  private readonly emitter = new EventEmitter();
  private connected = 0;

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
}

export const overlayBus = new OverlayBus();
