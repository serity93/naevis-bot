import { participantKey, type Participant } from "./types.js";

export interface CastVote<C extends string> {
  participant: Participant;
  choice: C;
  at: Date;
}

// The votes for one round. Everyone gets one vote, and the last one they send
// is the one that counts: voting again moves it, so a viewer can change their
// mind but can't spam a side. Closing the box ends the round's voting.
export class VoteBox<C extends string> {
  private readonly votes = new Map<string, CastVote<C>>();
  private open = true;

  constructor(private readonly choices: readonly C[]) {}

  // True when it counted: the participant's first vote, or a change of side.
  cast(participant: Participant, choice: C, at = new Date()): boolean {
    if (!this.open || !this.choices.includes(choice)) return false;
    const key = participantKey(participant);
    if (this.votes.get(key)?.choice === choice) return false;
    this.votes.set(key, { participant, choice, at });
    return true;
  }

  close(): void {
    this.open = false;
  }

  get isOpen(): boolean {
    return this.open;
  }

  get total(): number {
    return this.votes.size;
  }

  // Votes per choice, in the order the choices were given.
  counts(): number[] {
    const counts = this.choices.map(() => 0);
    for (const vote of this.votes.values()) counts[this.choices.indexOf(vote.choice)]!++;
    return counts;
  }

  all(): CastVote<C>[] {
    return [...this.votes.values()];
  }
}

// Whole-number percentages that always add up to 100 (or are all 0 with no
// votes), by the largest remainder method, so two bars never read 33/33/33
// or 51/50. Ties in the remainder go to the earlier choice.
export function percentages(counts: number[]): number[] {
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return counts.map(() => 0);
  const exact = counts.map((n) => (n * 100) / total);
  const result = exact.map(Math.floor);
  let left = 100 - result.reduce((sum, n) => sum + n, 0);
  const byRemainder = exact
    .map((value, i) => ({ i, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left <= 0) break;
    result[i]!++;
    left--;
  }
  return result;
}
