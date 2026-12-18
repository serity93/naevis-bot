// Viewer submissions, from the file arriving to it being accepted into the
// pull pool or turned down. Platform-neutral: Discord hands over file URLs and
// a user, the admin portal calls accept and reject.
//
// A pending file lives in MEDIA_STAGING_DIR, outside MEDIA_DIR, because
// MEDIA_DIR is served without a login. Accepting copies it into the idol's
// folder under MEDIA_DIR and writes its IdolMedia row, so the media sync sees
// it as already known.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { MediaSubmission, Rarity, SubmissionSource } from "@prisma/client";
import { config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { logger } from "../../logger.js";
import { GIFS_FOLDER, mediaRoot } from "../idols/mediaService.js";
import { detectMediaType, stripMetadata } from "./mediaFile.js";

export const SUBMITTABLE_TEXT = "a GIF, PNG, JPEG or WebP image, or an MP4 or WebM clip";

// Discord messages carry at most 10 attachments; this is the same cap.
export const MAX_FILES_PER_SUBMISSION = 10;

const DOWNLOAD_TIMEOUT_MS = 30_000;

export function stagingRoot(): string {
  return path.resolve(config.MEDIA_STAGING_DIR);
}

function maxBytes(): number {
  return Math.floor(config.MEDIA_SUBMISSION_MAX_MB * 1024 * 1024);
}

export function stagedPath(fileName: string): string {
  // Names are made here, never by viewers, but a path never leaves the folder.
  return path.join(stagingRoot(), path.basename(fileName));
}

export interface IncomingFile {
  url: string;
  name: string;
  size: number; // as reported, before downloading
  contentType: string | null;
}

// A cheap first look, before downloading, at whether a file could be one we
// take: used to pick the candidates out of a message. The download is what
// decides.
export function looksSubmittable(file: Pick<IncomingFile, "name" | "contentType">): boolean {
  if (file.contentType?.startsWith("image/") || file.contentType?.startsWith("video/")) return true;
  return /\.(gif|png|jpe?g|webp|mp4|webm|mov)$/i.test(file.name);
}

export interface SubmissionTarget {
  actId: string | null;
  idolId: string | null;
  requestedActName: string | null;
  requestedIdolName: string | null;
}

export type FileOutcome =
  { ok: true; name: string; id: string } | { ok: false; name: string; reason: string };

export interface SubmitResult {
  batchId: string;
  outcomes: FileOutcome[];
}

class Refused extends Error {}

// Reads at most `limit` bytes, failing rather than buffering a huge file that
// claimed to be small.
async function download(url: string, limit: number): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok || !response.body) throw new Refused("couldn't be downloaded from Discord");
  const declared = Number(response.headers.get("content-length"));
  if (declared > limit) throw new Refused(`is over the ${config.MEDIA_SUBMISSION_MAX_MB} MB limit`);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new Refused(`is over the ${config.MEDIA_SUBMISSION_MAX_MB} MB limit`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function duplicateReason(sha256: string): Promise<string | null> {
  const earlier = await prisma.mediaSubmission.findFirst({
    where: { sha256 },
    select: { status: true },
    orderBy: { createdAt: "desc" },
  });
  if (!earlier) return null;
  if (earlier.status === "PENDING") return "is already waiting for review";
  if (earlier.status === "ACCEPTED") return "is already in the pool";
  return "was sent in before and turned down";
}

export async function pendingCount(userId: string): Promise<number> {
  return prisma.mediaSubmission.count({ where: { userId, status: "PENDING" } });
}

export async function submitFiles(input: {
  userId: string;
  files: IncomingFile[];
  target: SubmissionTarget;
  source: SubmissionSource;
  messageUrl?: string | null;
}): Promise<SubmitResult> {
  const batchId = randomBytes(6).toString("hex");
  const outcomes: FileOutcome[] = [];
  let pending = await pendingCount(input.userId);
  const limit = config.MEDIA_SUBMISSION_PENDING_LIMIT;

  for (const file of input.files.slice(0, MAX_FILES_PER_SUBMISSION)) {
    try {
      if (pending >= limit) {
        throw new Refused(`wasn't sent: you already have ${limit} waiting for review`);
      }
      if (file.size > maxBytes()) throw new Refused(`is over the ${config.MEDIA_SUBMISSION_MAX_MB} MB limit`);

      const original = await download(file.url, maxBytes());
      const type = detectMediaType(original);
      if (!type) throw new Refused(`isn't ${SUBMITTABLE_TEXT}`);
      const bytes = stripMetadata(original, type.mimeType);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const duplicate = await duplicateReason(sha256);
      if (duplicate) throw new Refused(duplicate);

      const fileName = `${randomUUID()}${type.extension}`;
      await mkdir(stagingRoot(), { recursive: true });
      await writeFile(stagedPath(fileName), bytes);
      try {
        const row = await prisma.mediaSubmission.create({
          data: {
            userId: input.userId,
            ...input.target,
            batchId,
            source: input.source,
            messageUrl: input.messageUrl ?? null,
            fileName,
            originalName: file.name.slice(0, 200),
            mimeType: type.mimeType,
            sizeBytes: bytes.length,
            sha256,
          },
          select: { id: true },
        });
        outcomes.push({ ok: true, name: file.name, id: row.id });
        pending++;
      } catch (err) {
        await unlink(stagedPath(fileName)).catch(() => undefined);
        throw err;
      }
    } catch (err) {
      if (err instanceof Refused) {
        outcomes.push({ ok: false, name: file.name, reason: err.message });
      } else if (err instanceof Error && err.name === "TimeoutError") {
        outcomes.push({ ok: false, name: file.name, reason: "took too long to download" });
      } else {
        logger.error({ err, file: file.name }, "Failed to stage a media submission");
        outcomes.push({ ok: false, name: file.name, reason: "couldn't be saved, something went wrong" });
      }
    }
  }
  return { batchId, outcomes };
}

// Takes back whatever in the batch is still waiting; reviewed files stay.
// Only the person who sent them can.
export async function withdrawBatch(
  userId: string,
  batchId: string,
): Promise<{ withdrawn: number; reviewed: number }> {
  const rows = await prisma.mediaSubmission.findMany({
    where: { batchId, userId },
    select: { id: true, status: true, fileName: true },
  });
  const pending = rows.filter((r) => r.status === "PENDING");
  if (pending.length > 0) {
    await prisma.mediaSubmission.deleteMany({
      where: { id: { in: pending.map((r) => r.id) }, status: "PENDING" },
    });
    for (const row of pending) await unlink(stagedPath(row.fileName)).catch(() => undefined);
  }
  return { withdrawn: pending.length, reviewed: rows.length - pending.length };
}

// --- Review ------------------------------------------------------------------

export type ReviewResult = { ok: true; submission: ReviewedSubmission } | { ok: false; problem: string };

export interface ReviewedSubmission {
  id: string;
  originalName: string;
  status: MediaSubmission["status"];
  rejectReason: string | null;
  user: { platform: "DISCORD" | "TWITCH"; externalId: string; username: string };
  label: string | null; // "aespa Karina", for an accepted one
  rarity: Rarity | null;
}

function displayName(act: { name: string; kind: string }, idol: { stageName: string }): string {
  return act.kind === "SOLO" && act.name.toLowerCase() === idol.stageName.toLowerCase()
    ? act.name
    : `${act.name} ${idol.stageName}`;
}

// Moves the file into MEDIA_DIR/gifs/<act>/<idol>/ and makes it pullable. The
// idol must be a member of the act: the media sync only knows folders that
// match a membership, and would disable the file otherwise.
export async function acceptSubmission(
  id: string,
  actSlug: string,
  idolSlug: string,
  rarity: Rarity,
): Promise<ReviewResult> {
  const submission = await prisma.mediaSubmission.findUnique({
    where: { id },
    select: { id: true, status: true, fileName: true, mimeType: true },
  });
  if (!submission) return { ok: false, problem: "That submission doesn't exist any more." };
  if (submission.status !== "PENDING") return { ok: false, problem: "That submission was already reviewed." };

  const act = await prisma.act.findUnique({ where: { slug: actSlug }, select: { id: true, slug: true } });
  if (!act) return { ok: false, problem: `There's no act with the slug "${actSlug}".` };
  const idol = await prisma.idol.findUnique({ where: { slug: idolSlug }, select: { id: true, slug: true } });
  if (!idol) return { ok: false, problem: `There's no idol with the slug "${idolSlug}".` };
  const member = await prisma.actMembership.findFirst({ where: { actId: act.id, idolId: idol.id } });
  if (!member) {
    return {
      ok: false,
      problem: `${idolSlug} isn't a member of ${actSlug}. Add them to it on the Idols page first.`,
    };
  }

  const relative = `${GIFS_FOLDER}/${act.slug}/${idol.slug}/sub-${submission.id}${path.extname(submission.fileName)}`;
  const destination = path.join(mediaRoot(), ...relative.split("/"));
  await mkdir(path.dirname(destination), { recursive: true });

  let copied = false;
  try {
    await prisma.$transaction(
      async (tx) => {
        // Locks the row until this commits. A second accept or a reject of the
        // same submission (a double click, or two reviewers at once) waits
        // here, then finds it already reviewed.
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "MediaSubmission" WHERE id = ${id} AND status = 'PENDING' FOR UPDATE`;
        if (locked.length === 0) throw new AlreadyReviewed();
        try {
          // A copy rather than a rename: the staging folder may be a different volume.
          await copyFile(stagedPath(submission.fileName), destination, constants.COPYFILE_EXCL);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new FileInTheWay();
          throw err;
        }
        copied = true;
        const media = await tx.idolMedia.create({
          data: { idolId: idol.id, actId: act.id, path: relative, mimeType: submission.mimeType, rarity },
          select: { id: true },
        });
        await tx.mediaSubmission.update({
          where: { id },
          data: {
            status: "ACCEPTED",
            reviewedAt: new Date(),
            actId: act.id,
            idolId: idol.id,
            mediaId: media.id,
          },
        });
      },
      // Room for copying a large clip while holding the lock.
      { timeout: 60_000 },
    );
  } catch (err) {
    if (copied) await unlink(destination).catch(() => undefined);
    if (err instanceof AlreadyReviewed)
      return { ok: false, problem: "That submission was already reviewed." };
    if (err instanceof FileInTheWay) {
      return {
        ok: false,
        problem: `${relative} is already in the media folder. Move it out of the way and try again.`,
      };
    }
    throw err;
  }
  await unlink(stagedPath(submission.fileName)).catch((err: unknown) => {
    logger.warn({ err, id }, "Accepted a submission but couldn't remove its staged file");
  });
  return { ok: true, submission: await reviewed(id) };
}

class AlreadyReviewed extends Error {}
class FileInTheWay extends Error {}

export async function rejectSubmission(id: string, reason: string | null): Promise<ReviewResult> {
  const submission = await prisma.mediaSubmission.findUnique({
    where: { id },
    select: { status: true, fileName: true },
  });
  if (!submission) return { ok: false, problem: "That submission doesn't exist any more." };
  const claimed = await prisma.mediaSubmission.updateMany({
    where: { id, status: "PENDING" },
    data: { status: "REJECTED", reviewedAt: new Date(), rejectReason: reason?.slice(0, 300) || null },
  });
  if (claimed.count === 0) return { ok: false, problem: "That submission was already reviewed." };
  await unlink(stagedPath(submission.fileName)).catch(() => undefined);
  return { ok: true, submission: await reviewed(id) };
}

async function reviewed(id: string): Promise<ReviewedSubmission> {
  const row = await prisma.mediaSubmission.findUniqueOrThrow({
    where: { id },
    select: {
      id: true,
      originalName: true,
      status: true,
      rejectReason: true,
      user: { select: { platform: true, externalId: true, username: true } },
      act: { select: { name: true, kind: true } },
      idol: { select: { stageName: true } },
      media: { select: { rarity: true } },
    },
  });
  return {
    id: row.id,
    originalName: row.originalName,
    status: row.status,
    rejectReason: row.rejectReason,
    user: row.user,
    label: row.act && row.idol ? displayName(row.act, row.idol) : null,
    rarity: row.media?.rarity ?? null,
  };
}
