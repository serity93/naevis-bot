import type { Platform } from "../commands/types.js";

// Where a game is played. A venue has one place viewers see it and one chat
// they answer in, and runs one game at a time. "stream" is the OBS overlay
// plus Twitch chat; a Discord channel would be a venue of its own, with its
// own presenter, reusing the same game logic.
export type VenueId = string;
export const STREAM_VENUE: VenueId = "stream";

// Someone taking part, as their platform knows them. Votes are keyed on
// platform and id together, so a Discord and a Twitch id can never collide.
export interface Participant {
  platform: Platform;
  externalId: string;
  displayName: string;
  // The channel's own streamer, who sees the overlay before chat does.
  isStreamer?: boolean;
}

export function participantKey(p: Pick<Participant, "platform" | "externalId">): string {
  return `${p.platform}:${p.externalId}`;
}

// How a game talks to its venue's chat. Failures are the announcer's to log:
// a message that doesn't send never stops a game.
export interface GameAnnouncer {
  say(text: string): Promise<void>;
}

// The portal's view of a running game, for its live panel.
export interface GameStatusView {
  gameId: string;
  title: string;
  subtitle: string | null;
  phase: string;
  round: number;
  totalRounds: number;
  // ms since epoch when the current phase ends, or null while waiting.
  endsAt: number | null;
  sides: { label: string; votes: number }[] | null;
  totalVotes: number;
  // Anything else worth a line, e.g. which zoom a guessing round is on.
  note: string | null;
  startedByLogin: string;
}

// What every game a venue can run looks like to the manager.
export interface GameSession {
  readonly gameId: string;
  // Plays the whole game. Rejects with the signal's reason when stopped.
  run(): Promise<void>;
  // A chat message from someone in the venue. True when the game took it
  // (a vote, even a repeated one), so it shouldn't also go to commands or AI
  // chat.
  handleMessage(participant: Participant, text: string): boolean;
  status(): GameStatusView;
  // Called once after run() rejects because the game was stopped, to tidy
  // the venue: why decides between a short "stopped" screen and just
  // clearing it.
  onStopped(why: StopReason): Promise<void>;
}

export type StopReason = "stop" | "shutdown";
