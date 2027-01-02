import { prisma } from "../../../db/client.js";
import { pictureStillThere } from "../guessTheIdol/pool.js";
import type { NameScrambleConfig, ScrambleNames } from "./config.js";
import { canScramble, type NameParts } from "./logic.js";

// A file that can be revealed with an answer.
export interface ScramblePicture {
  mediaId: string;
  path: string;
  mimeType: string;
  idolId: string;
}

// One name that can come up.
export interface ScrambleName {
  parts: NameParts;
  // Names sharing a turn have the same one: none of them comes up again until
  // everything else has. An idol's acts do when the group is part of the name,
  // and so do two idols who go by the same name when it isn't.
  turn: string;
  // The acts that bring it into the game when ticked under "Only these groups".
  actIds: readonly string[];
  idolId: string | null; // null for a group's name
  pictures: readonly ScramblePicture[];
}

export interface ScrambleAct {
  id: string;
  name: string;
  kind: "GROUP" | "SOLO";
  members: { idolId: string; stageName: string }[];
}

export interface ScrambleData {
  acts: ScrambleAct[];
  media: (ScramblePicture & { actId: string })[];
}

// Every act with its members, past ones included, and every enabled file.
export async function loadScrambleData(): Promise<ScrambleData> {
  const [acts, media] = await Promise.all([
    prisma.act.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        kind: true,
        // Someone who left and rejoined has two.
        memberships: {
          distinct: ["idolId"],
          orderBy: { idolId: "asc" },
          select: { idolId: true, idol: { select: { stageName: true } } },
        },
      },
    }),
    prisma.idolMedia.findMany({
      where: { enabled: true },
      orderBy: { id: "asc" },
      select: { id: true, path: true, mimeType: true, idolId: true, actId: true },
    }),
  ]);
  return {
    acts: acts.map(({ memberships, ...act }) => ({
      ...act,
      members: memberships.map((m) => ({ idolId: m.idolId, stageName: m.idol.stageName })),
    })),
    media: media.map(({ id, ...file }) => ({ mediaId: id, ...file })),
  };
}

// Every name of one kind, with the pictures that go with it:
//
// - a group: its members' files in that group or, when there are none, theirs
//   in other acts, such as a soloist's for the group they came from
// - an idol: theirs in any act
// - both together: theirs in that act only
export function allNames({ acts, media }: ScrambleData, names: ScrambleNames): ScrambleName[] {
  const actsOf = new Map<string, { stageName: string; actIds: string[] }>();
  for (const act of acts) {
    for (const { idolId, stageName } of act.members) {
      const idol = actsOf.get(idolId) ?? { stageName, actIds: [] };
      idol.actIds.push(act.id);
      actsOf.set(idolId, idol);
    }
  }
  const byIdol = new Map<string, ScrambleData["media"]>();
  for (const file of media) {
    // A membership that has since been removed leaves its files behind.
    if (!actsOf.get(file.idolId)?.actIds.includes(file.actId)) continue;
    byIdol.set(file.idolId, [...(byIdol.get(file.idolId) ?? []), file]);
  }
  const picturesOf = (idolId: string, actId?: string): ScramblePicture[] =>
    (byIdol.get(idolId) ?? [])
      .filter((file) => !actId || file.actId === actId)
      .map(({ mediaId, path, mimeType }) => ({ mediaId, path, mimeType, idolId }));

  switch (names) {
    case "group":
      return acts
        .filter((act) => act.kind === "GROUP")
        .map((act) => {
          const own = act.members.flatMap((m) => picturesOf(m.idolId, act.id));
          return {
            parts: [act.name],
            turn: act.name.toLowerCase(),
            actIds: [act.id],
            idolId: null,
            pictures: own.length > 0 ? own : act.members.flatMap((m) => picturesOf(m.idolId)),
          };
        });
    case "idol":
      return [...actsOf].map(([idolId, { stageName, actIds }]) => ({
        parts: [stageName],
        turn: stageName.toLowerCase(),
        actIds,
        idolId,
        pictures: picturesOf(idolId),
      }));
    case "both":
      return acts.flatMap((act) =>
        act.members.map(({ idolId, stageName }) => ({
          parts: act.kind === "SOLO" ? [act.name] : [act.name, stageName],
          turn: idolId,
          actIds: [act.id],
          idolId,
          pictures: picturesOf(idolId, act.id),
        })),
      );
  }
}

// The names a game's options allow.
export function namesToPlay(
  names: readonly ScrambleName[],
  config: Pick<NameScrambleConfig, "mode" | "pictures" | "actIds">,
): ScrambleName[] {
  const acts = new Set(config.actIds);
  return names.filter(
    (name) =>
      canScramble(name.parts, config.mode) &&
      (config.pictures === "optional" || name.pictures.length > 0) &&
      (acts.size === 0 || name.actIds.some((id) => acts.has(id))),
  );
}

// Draws a game's names. No turn comes round again until every other has, and
// never twice running unless it's the only one.
export class NamePicker {
  private readonly turns = new Map<string, ScrambleName[]>();
  private readonly waiting = new Set<string>();
  private last: string | null = null;

  constructor(
    names: readonly ScrambleName[],
    private readonly rng: () => number = Math.random,
  ) {
    for (const name of names) this.turns.set(name.turn, [...(this.turns.get(name.turn) ?? []), name]);
  }

  next(): ScrambleName | null {
    if (this.turns.size === 0) return null;
    if (this.waiting.size === 0) for (const turn of this.turns.keys()) this.waiting.add(turn);
    const others = [...this.waiting].filter((turn) => turn !== this.last);
    const turn = pick(others.length > 0 ? others : [...this.waiting], this.rng);
    this.waiting.delete(turn);
    this.last = turn;
    return pick(this.turns.get(turn)!, this.rng);
  }
}

// A random picture for a name: a random idol, then one of their files, so a
// member with forty gifs isn't the face of the group every time. Files deleted
// since the game started are passed over. Null when there are none.
export async function pickPicture(
  name: ScrambleName,
  rng: () => number = Math.random,
  stillThere: (mediaId: string) => Promise<boolean> = pictureStillThere,
): Promise<ScramblePicture | null> {
  let left = [...name.pictures];
  while (left.length > 0) {
    const idolId = pick([...new Set(left.map((p) => p.idolId))], rng);
    const picture = pick(
      left.filter((p) => p.idolId === idolId),
      rng,
    );
    if (await stillThere(picture.mediaId)) return picture;
    left = left.filter((p) => p !== picture);
  }
  return null;
}

function pick<T>(items: readonly T[], rng: () => number): T {
  return items[Math.floor(rng() * items.length)]!;
}
