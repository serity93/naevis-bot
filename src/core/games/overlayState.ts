// What the overlay is sent to draw a game. Display concerns only, so the
// browser never sees database ids. Each game sends whole snapshots of its
// screen rather than step-by-step changes, so an overlay that reloads mid-game
// draws the right screen from the latest one.

export interface ThisOrThatCard {
  // Stays the same while the same idol stays on stage, so the overlay can
  // tell a champion staying put from a new challenger coming in.
  key: string;
  act: string; // empty when the file's custom name stands in for act and name
  name: string;
  mediaUrl: string | null;
  mimeType: string | null;
  // Elimination: the champion wears a crown and shows their streak.
  crowned: boolean;
  streak: number;
}

export type ThisOrThatPhase =
  | "intro"
  | "voting"
  | "timesup" // the clock has run out, but late votes still count
  | "tiebreak"
  | "result"
  | "gameover"
  | "stopped";

export interface ThisOrThatOverlayState {
  kind: "thisOrThat";
  gameId: string;
  // Goes up with every snapshot of this game.
  seq: number;
  phase: ThisOrThatPhase;
  title: string;
  subtitle: string | null;
  round: number;
  totalRounds: number;
  // When this phase ends and how long it lasts in all, and the server's clock
  // when the snapshot was made, so the overlay can correct for its own clock
  // being off.
  endsAt: number;
  phaseMs: number;
  serverNow: number;
  hidePercentages: boolean;
  // Null on the intro and game over screens.
  cards: [ThisOrThatCard, ThisOrThatCard] | null;
  // Null while hidden. Revealed once voting closes.
  votes: [number, number] | null;
  percents: [number, number] | null;
  totalVotes: number;
  // The winning side (0 or 1), from tiebreak on. During tiebreak the overlay
  // spins between the two and lands on it.
  winner: 0 | 1 | null;
  outcome: "WIN" | "TIEBREAK" | "TIE" | null;
  // Game over in elimination: the last idol standing.
  champion: { card: ThisOrThatCard; streak: number; defeated: string[] } | null;
  // Game over in normal mode: each round's winner, or null for a tie.
  recap: { round: number; winner: ThisOrThatCard | null }[] | null;
  // Files the next round will show, to load ahead of time.
  preload: string[];
}

export type GuessTheIdolPhase = "intro" | "guessing" | "timesup" | "result" | "gameover" | "stopped";

export interface GuessTheIdolOverlayState {
  kind: "guessTheIdol";
  gameId: string;
  // Goes up with every snapshot of this game.
  seq: number;
  phase: GuessTheIdolPhase;
  title: string;
  subtitle: string | null;
  // Hard mode: the act has to be named too.
  requireAct: boolean;
  round: number;
  totalRounds: number;
  // As in This or That. While guessing they cover the whole round, not just
  // the zoom it's on.
  endsAt: number;
  phaseMs: number;
  serverNow: number;
  // Which zoom is showing, from 0, how many there are, and what the next right
  // answer is worth.
  zoom: number;
  zooms: number;
  points: number;
  // The picture, enlarged scale times around focus, a point given as fractions
  // of its width and height. Null outside a round.
  picture: { url: string; mimeType: string; scale: number; focus: { x: number; y: number } } | null;
  // Both null until the result. A null winner then means nobody got it.
  answer: { act: string; name: string } | null;
  // When everyone can score, the winner is whoever got it first.
  winner: { name: string; points: number } | null;
  // Whether everyone who gets it scores, rather than only the first.
  everyone: boolean;
  // Then, during a round: how many have got it, and as many of them as there's
  // room for: the first to get it, then the newest first. A snapshot goes out
  // for each new name, with nothing else changed.
  guessed: { count: number; players: { name: string; points: number }[] } | null;
  // Game over: who scored, best first, and how many didn't fit.
  leaderboard: {
    top: { place: number; name: string; points: number; wins: number }[];
    more: number;
  } | null;
  // Files the next round will show, to load ahead of time.
  preload: string[];
}

export type NameScramblePhase = "intro" | "guessing" | "timesup" | "result" | "gameover" | "stopped";

export interface NameScrambleOverlayState {
  kind: "nameScramble";
  gameId: string;
  // Goes up with every snapshot of this game.
  seq: number;
  phase: NameScramblePhase;
  title: string;
  subtitle: string | null;
  // What's being unscrambled, for the instructions.
  names: "group" | "idol" | "both";
  round: number;
  totalRounds: number;
  // As in This or That.
  endsAt: number;
  phaseMs: number;
  serverNow: number;
  // The jumbled letters, a line for each part of the name, or a single line in
  // hard mode. Null outside a round.
  scrambled: string[] | null;
  // The rest are null until the result. The name as it's written, a line for
  // each part.
  answer: string[] | null;
  // Null then too when there's no picture to go with it.
  picture: { url: string; mimeType: string } | null;
  // Null then too when nobody got it.
  winner: { name: string; points: number } | null;
  // Game over: as in Guess the Idol.
  leaderboard: GuessTheIdolOverlayState["leaderboard"];
  // Files this round or the next will reveal, to load ahead of time.
  preload: string[];
}

export type GameOverlayState = ThisOrThatOverlayState | GuessTheIdolOverlayState | NameScrambleOverlayState;

// The running tally, sent several times a second while voting is open. Small
// so it can be. votes and percents are null while they're hidden.
export interface GameVotesUpdate {
  gameId: string;
  round: number;
  votes: number[] | null;
  percents: number[] | null;
  totalVotes: number;
}
