import type { PickedMedia } from "../../idols/mediaService.js";
import type { CastVote } from "../voteBox.js";
import type { RoundOutcome, VoteChoice } from "./logic.js";

// Someone or something up for the vote, as it's shown. subject is what it is
// to the lineup it came from: an idol in an act, or a song.
export interface Entrant<S> {
  subject: S;
  // The two lines on the card. act is empty when there's only a name.
  act: string;
  name: string;
  text: string; // both in one line, for chat
  media: PickedMedia | null;
}

export interface ThisOrThatRound<S> {
  gameId: string;
  number: number;
  startedAt: Date;
  outcome: RoundOutcome;
  sides: { subject: S; mediaId: string | null; votes: number; isWinner: boolean }[];
  votes: CastVote<VoteChoice>[];
}

// What a game of This or That is about. The session runs the rounds and the
// votes the same way whichever it is.
export interface Lineup<S> {
  // Added to the game's title, e.g. "Songs". Null for the original, idols.
  readonly theme: string | null;
  // The next one up, to face opponent if there's one already. Null when
  // there's nobody left who could.
  draw(opponent: Entrant<S> | null): Promise<Entrant<S> | null>;
  saveRound(round: ThisOrThatRound<S>): Promise<void>;
}
