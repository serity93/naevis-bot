import { randomBytes } from "node:crypto";
import { biasKey, type BiasAct, type BiasPick } from "../../core/biases/format.js";

export type BiasView = "edit" | "remove";

// The value the group dropdown uses for "Soloists", which is a category of
// acts rather than one act.
export const SOLOISTS = "solo";

export interface BiasDraft {
  id: string;
  ownerId: string; // Discord user id
  accountId: string;
  // The idol data as it was when the editor opened. Held for the editor's
  // lifetime so paging doesn't shift under the user if an import runs.
  acts: BiasAct[];
  actsById: Map<string, BiasAct>;
  // biasKey()s as saved in the database, and as they'd be after Save.
  saved: Set<string>;
  picks: Set<string>;
  view: BiasView;
  groupPage: number;
  // The chosen act's id, SOLOISTS, or null before a group is picked.
  selected: string | null;
  memberPage: number;
  removePage: number;
  touchedAt: number;
}

// Refreshed on every interaction, so only an editor left alone expires.
const DRAFT_TTL_MS = 30 * 60 * 1000;

// In memory, like the reaction-role drafts: the editor is ephemeral, so
// nothing could reach a persisted draft after a restart anyway, and nothing
// is lost but unsaved ticks.
const drafts = new Map<string, BiasDraft>();

function sweep(now: number) {
  for (const [id, draft] of drafts) {
    if (now - draft.touchedAt >= DRAFT_TTL_MS) drafts.delete(id);
  }
}

export function createBiasDraft(
  ownerId: string,
  accountId: string,
  acts: BiasAct[],
  picks: readonly BiasPick[],
): BiasDraft {
  const now = Date.now();
  sweep(now);
  const keys = picks.map(biasKey);
  const draft: BiasDraft = {
    // Short, because it rides in every customId (100-character limit).
    id: randomBytes(6).toString("hex"),
    ownerId,
    accountId,
    acts,
    actsById: new Map(acts.map((a) => [a.id, a])),
    saved: new Set(keys),
    picks: new Set(keys),
    view: "edit",
    groupPage: 0,
    selected: null,
    memberPage: 0,
    removePage: 0,
    touchedAt: now,
  };
  drafts.set(draft.id, draft);
  return draft;
}

export function getBiasDraft(id: string): BiasDraft | null {
  const now = Date.now();
  sweep(now);
  const draft = drafts.get(id);
  if (!draft) return null;
  draft.touchedAt = now;
  return draft;
}

export function discardBiasDraft(id: string): void {
  drafts.delete(id);
}
