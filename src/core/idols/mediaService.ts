import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { prisma } from "../../db/client.js";
import { config } from "../../config.js";
import type { Rarity } from "./rarity.js";

// Files the overlay can show. Images, animated or still, render as <img>,
// clips as <video>.
export const MIME_BY_EXTENSION: Record<string, string> = {
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
};

// For the hints that tell people which files to use.
export const MEDIA_EXTENSIONS_TEXT = Object.keys(MIME_BY_EXTENSION).join(" ");

// MEDIA_DIR holds the overlay's files in two folders:
//   gifs/<actSlug>/<idolSlug>/<file>   gifs and clips, read by the media sync
//   sounds/                            optional replacements for its sounds
export const GIFS_FOLDER = "gifs";
export const SOUNDS_FOLDER = "sounds";

export function mediaRoot(): string {
  return path.resolve(config.MEDIA_DIR);
}

export interface MediaSyncResult {
  added: number;
  reenabled: number;
  disabled: number;
  // "<actSlug>/<idolSlug>" folders under gifs/ that don't name an idol in that
  // act, so a typo shows up in the portal instead of a gif silently never
  // playing.
  unmatchedFolders: string[];
  // Files in an idol's folder with a type the overlay can't play.
  skippedFiles: string[];
}

async function listDirectories(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  return entries.filter((e) => e.isDirectory()).map((e) => e.name);
}

// Brings IdolMedia in line with MEDIA_DIR/gifs/<actSlug>/<idolSlug>/<file>.
// The folders are the source of truth: a new file gets a row, a row whose file
// has gone is disabled (not deleted, so pull history keeps pointing at it), and
// a file that comes back is re-enabled. When the review page arrives and can
// disable a gif on purpose, this needs to tell the two kinds of disabled apart.
// IdolMedia.path stays relative to MEDIA_DIR, so it includes the "gifs/".
export async function syncMediaFolder(): Promise<MediaSyncResult> {
  const root = path.join(mediaRoot(), GIFS_FOLDER);
  const result: MediaSyncResult = {
    added: 0,
    reenabled: 0,
    disabled: 0,
    unmatchedFolders: [],
    skippedFiles: [],
  };

  const memberships = await prisma.actMembership.findMany({
    select: { idolId: true, actId: true, idol: { select: { slug: true } }, act: { select: { slug: true } } },
  });
  // A rejoining member has two memberships in one act; either resolves to the
  // same idol and act, which is what media is keyed on.
  const pairByFolder = new Map(
    memberships.map((m) => [`${m.act.slug}/${m.idol.slug}`, { idolId: m.idolId, actId: m.actId }]),
  );

  const found = new Map<string, { idolId: string; actId: string; mimeType: string }>();
  for (const actSlug of await listDirectories(root)) {
    for (const idolSlug of await listDirectories(path.join(root, actSlug))) {
      const folder = `${actSlug}/${idolSlug}`;
      const pair = pairByFolder.get(folder);
      if (!pair) {
        result.unmatchedFolders.push(folder);
        continue;
      }
      const entries = await readdir(path.join(root, actSlug, idolSlug), { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const mimeType = MIME_BY_EXTENSION[path.extname(entry.name).toLowerCase()];
        if (!mimeType) {
          result.skippedFiles.push(`${folder}/${entry.name}`);
          continue;
        }
        found.set(`${GIFS_FOLDER}/${folder}/${entry.name}`, { ...pair, mimeType });
      }
    }
  }

  const existing = await prisma.idolMedia.findMany({ select: { id: true, path: true, enabled: true } });
  const existingByPath = new Map(existing.map((m) => [m.path, m]));

  const toCreate = [...found]
    .filter(([relative]) => !existingByPath.has(relative))
    .map(([relative, media]) => ({ path: relative, ...media }));
  if (toCreate.length > 0) {
    result.added = (await prisma.idolMedia.createMany({ data: toCreate, skipDuplicates: true })).count;
  }

  const toReenable = existing.filter((m) => !m.enabled && found.has(m.path)).map((m) => m.id);
  if (toReenable.length > 0) {
    result.reenabled = (
      await prisma.idolMedia.updateMany({ where: { id: { in: toReenable } }, data: { enabled: true } })
    ).count;
  }

  const toDisable = existing.filter((m) => m.enabled && !found.has(m.path)).map((m) => m.id);
  if (toDisable.length > 0) {
    result.disabled = (
      await prisma.idolMedia.updateMany({ where: { id: { in: toDisable } }, data: { enabled: false } })
    ).count;
  }

  return result;
}

// Deletes a file from the media folder for good, along with its row. Past pulls,
// games and submissions that used it stay, without their link to it. The file
// goes first: if that fails nothing has changed, and if the row's delete then
// fails, the next sync disables it. Returns false when there's no such row.
export async function deleteMedia(id: string): Promise<boolean> {
  const media = await prisma.idolMedia.findUnique({ where: { id }, select: { path: true } });
  if (!media) return false;
  const gifs = path.join(mediaRoot(), GIFS_FOLDER);
  const file = path.resolve(mediaRoot(), media.path);
  // The sync only ever writes paths under gifs/. This makes sure a bad row
  // can't delete anything else.
  if (!file.startsWith(gifs + path.sep)) throw new Error(`Not a gif's path: ${media.path}`);
  // force: a file that's already gone is fine, only its row is left to remove.
  await rm(file, { force: true });
  await prisma.idolMedia.deleteMany({ where: { id } });
  return true;
}

export interface PickedMedia {
  id: string;
  path: string;
  mimeType: string;
  displayName: string | null; // shown wherever the act and idol would be
}

// A random enabled gif or clip for this idol in this act, of this tier when
// one is given, or null when there's none and the overlay should show a
// text-only card.
export async function pickMedia(idolId: string, actId: string, rarity?: Rarity): Promise<PickedMedia | null> {
  const where = { idolId, actId, enabled: true, ...(rarity ? { rarity } : {}) };
  const count = await prisma.idolMedia.count({ where });
  if (count === 0) return null;
  return prisma.idolMedia.findFirst({
    where,
    orderBy: { id: "asc" },
    skip: Math.floor(Math.random() * count),
    select: { id: true, path: true, mimeType: true, displayName: true },
  });
}

// The URL the overlay loads a file from. Each path segment is encoded on its
// own so the slashes stay slashes.
export function mediaUrl(relativePath: string): string {
  return `/media/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
}
