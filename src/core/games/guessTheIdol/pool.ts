import { prisma } from "../../../db/client.js";
import { ContestantPicker, type Contestant } from "../thisOrThat/pool.js";
import type { GuessTheIdolConfig } from "./config.js";
import { acceptedGuesses, matchesMedia, type AnswerNames } from "./logic.js";

// One picture that can come up, and everything needed to judge a guess at it.
export interface Picture {
  mediaId: string;
  path: string;
  mimeType: string;
  contestant: Contestant;
  names: AnswerNames;
}

// Every enabled file of an idol in an act they're a member of. A membership
// that has since been removed leaves its files behind, so files are checked
// against the memberships. filter leaves out files the game's options don't
// allow.
export async function loadPictures(
  filter: Pick<GuessTheIdolConfig, "actIds" | "media"> = { actIds: [], media: "any" },
): Promise<Picture[]> {
  const rows = await prisma.idolMedia.findMany({
    where: { enabled: true, ...(filter.actIds.length > 0 ? { actId: { in: filter.actIds } } : {}) },
    orderBy: { id: "asc" },
    select: { id: true, path: true, mimeType: true, idolId: true, actId: true },
  });
  const files = rows.filter((f) => matchesMedia(f.mimeType, filter.media));
  if (files.length === 0) return [];

  const idols = await prisma.idol.findMany({
    where: { id: { in: [...new Set(files.map((f) => f.idolId))] } },
    select: {
      id: true,
      stageName: true,
      nativeStageName: true,
      nativeFamilyName: true,
      nativeGivenName: true,
      aliases: { select: { alias: true } },
      memberships: {
        select: {
          act: {
            select: {
              id: true,
              name: true,
              nativeName: true,
              kind: true,
              aliases: { select: { alias: true } },
            },
          },
        },
      },
    },
  });
  const byId = new Map(idols.map((i) => [i.id, i]));

  return files.flatMap((file): Picture[] => {
    const idol = byId.get(file.idolId);
    const acts = idol?.memberships.map((m) => m.act) ?? [];
    const act = acts.find((a) => a.id === file.actId);
    if (!idol || !act) return [];
    const namesOf = (a: typeof act) => [a.name, a.nativeName, ...a.aliases.map((x) => x.alias)];
    return [
      {
        mediaId: file.id,
        path: file.path,
        mimeType: file.mimeType,
        contestant: {
          idolId: idol.id,
          actId: act.id,
          stageName: idol.stageName,
          actName: act.name,
          actKind: act.kind,
        },
        names: {
          idol: [
            idol.stageName,
            idol.nativeStageName,
            idol.nativeGivenName ? `${idol.nativeFamilyName ?? ""}${idol.nativeGivenName}` : null,
            ...idol.aliases.map((x) => x.alias),
          ],
          act: { kind: act.kind, names: namesOf(act) },
          groups: acts.filter((a) => a.kind === "GROUP").flatMap(namesOf),
        },
      },
    ];
  });
}

// False once a file has been deleted or disabled, which can happen while a
// game is on.
export async function pictureStillThere(mediaId: string): Promise<boolean> {
  return (await prisma.idolMedia.count({ where: { id: mediaId, enabled: true } })) > 0;
}

export function picturesIdols(pictures: readonly Picture[]): number {
  return new Set(pictures.map((p) => p.contestant.idolId)).size;
}

// Draws a game's pictures: a random idol, then an act of theirs, then a file,
// so an idol with forty gifs comes up no more often than one with two. Nobody
// repeats until everyone has had a turn, and then with a file that hasn't been
// shown yet while there is one.
export class PicturePicker {
  private readonly idols: ContestantPicker;
  private readonly files = new Map<string, Picture[]>();
  private readonly shown = new Set<string>();
  private lastIdol: string | null = null;

  constructor(
    pictures: readonly Picture[],
    private readonly rng: () => number = Math.random,
  ) {
    for (const p of pictures) {
      const key = this.key(p.contestant);
      const list = this.files.get(key) ?? [];
      list.push(p);
      this.files.set(key, list);
    }
    this.idols = new ContestantPicker(
      [...this.files.values()].map((list) => list[0]!.contestant),
      rng,
    );
  }

  next(): Picture | null {
    // Never the same idol twice running, unless they're the only one.
    const last = new Set(this.lastIdol ? [this.lastIdol] : []);
    const contestant = this.idols.next(last) ?? this.idols.next();
    if (!contestant) return null;
    this.lastIdol = contestant.idolId;
    const files = this.files.get(this.key(contestant))!;
    let fresh = files.filter((f) => !this.shown.has(f.mediaId));
    if (fresh.length === 0) {
      for (const f of files) this.shown.delete(f.mediaId);
      fresh = files;
    }
    const picture = fresh[Math.floor(this.rng() * fresh.length)]!;
    this.shown.add(picture.mediaId);
    return picture;
  }

  private key(c: Contestant): string {
    return `${c.idolId}:${c.actId}`;
  }
}

export function guessesFor(picture: Picture, requireAct: boolean): Set<string> {
  return acceptedGuesses(picture.names, requireAct);
}
