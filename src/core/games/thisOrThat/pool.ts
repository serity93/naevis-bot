import { prisma } from "../../../db/client.js";

// An idol in one act who can appear in This or That.
export interface Contestant {
  idolId: string;
  actId: string;
  stageName: string;
  actName: string;
  actKind: "GROUP" | "SOLO";
}

// The two lines on a card: the act, then the name. A solo act's name is what
// the solo work is released under, so it's the name, under "Soloist". The
// custom name of the file they're shown with replaces both lines.
export function contestantLines(c: Contestant, displayName?: string | null): { act: string; name: string } {
  if (displayName) return { act: "", name: displayName };
  return c.actKind === "SOLO" ? { act: "Soloist", name: c.actName } : { act: c.actName, name: c.stageName };
}

// "aespa Karina", or "IU" for a soloist, for chat. Or their file's custom name.
export function contestantText(c: Contestant, displayName?: string | null): string {
  if (displayName) return displayName;
  return c.actKind === "SOLO" ? c.actName : `${c.actName} ${c.stageName}`;
}

// Every idol-in-act pair with at least one enabled image or clip, so every
// card has a picture. Limited to actIds when it isn't empty. The media sync
// only adds files for a membership that exists, but a membership removed
// since then leaves its files behind, so pairs are checked against the
// memberships too.
export async function loadContestants(actIds: string[] = []): Promise<Contestant[]> {
  const actFilter = actIds.length > 0 ? { actId: { in: actIds } } : {};
  const pairs = await prisma.idolMedia.findMany({
    where: { enabled: true, ...actFilter },
    distinct: ["idolId", "actId"],
    select: { idolId: true, actId: true },
  });
  if (pairs.length === 0) return [];
  const memberships = await prisma.actMembership.findMany({
    where: { OR: pairs.map((p) => ({ idolId: p.idolId, actId: p.actId })) },
    distinct: ["idolId", "actId"],
    select: {
      idolId: true,
      actId: true,
      idol: { select: { stageName: true } },
      act: { select: { name: true, kind: true } },
    },
  });
  return memberships.map((m) => ({
    idolId: m.idolId,
    actId: m.actId,
    stageName: m.idol.stageName,
    actName: m.act.name,
    actKind: m.act.kind,
  }));
}

export function distinctIdols(pool: readonly Contestant[]): number {
  return new Set(pool.map((c) => c.idolId)).size;
}

// Draws contestants for a game. Each draw is a random idol, then a random act
// of theirs, so someone in a group, a sub-unit and a solo career is no likelier
// to come up than anyone else. An idol isn't drawn twice until everyone has
// been, and is never drawn while already on screen (as themselves in another
// act, say), so nobody faces themselves.
export class ContestantPicker {
  private readonly byIdol = new Map<string, Contestant[]>();
  private readonly used = new Set<string>();

  constructor(
    pool: readonly Contestant[],
    private readonly rng: () => number = Math.random,
  ) {
    for (const c of pool) {
      const list = this.byIdol.get(c.idolId) ?? [];
      list.push(c);
      this.byIdol.set(c.idolId, list);
    }
  }

  // onScreen: idol ids that are already showing. Null when there's nobody
  // left to draw, which only happens with fewer than two idols in the pool.
  next(onScreen: ReadonlySet<string> = new Set()): Contestant | null {
    const allowed = [...this.byIdol.keys()].filter((id) => !onScreen.has(id));
    if (allowed.length === 0) return null;
    let fresh = allowed.filter((id) => !this.used.has(id));
    if (fresh.length === 0) {
      // Everyone's had a turn: start over, apart from who's on screen.
      for (const id of allowed) this.used.delete(id);
      fresh = allowed;
    }
    const idolId = this.pick(fresh);
    this.used.add(idolId);
    return this.pick(this.byIdol.get(idolId)!);
  }

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.rng() * items.length)]!;
  }
}
