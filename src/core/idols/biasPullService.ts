import { Prisma } from "@prisma/client";
import { prisma } from "../../db/client.js";
import { overlayBus, PULL_TIMING } from "../overlay/bus.js";
import { recordUserSeen } from "../users/userService.js";
import { mediaUrl, pickMedia } from "./mediaService.js";
import { formatPull, pullRandomIdol, type IdolPull } from "./pullService.js";

export interface BiasPullRequest {
  source: "REDEEM" | "TEST";
  // The viewer who redeemed, or the admin running a full test from the
  // portal. Absent for the overlay-only test button.
  twitchUser?: { id: string; displayName: string };
  // Only pull an idol who has a gif or clip, so a test shows the whole thing.
  requireMedia?: boolean;
  // The channel point redemption id, which makes a redelivered EventSub
  // notification a no-op.
  redemptionId?: string;
}

export type BiasPullResult =
  | {
      status: "pulled";
      pull: IdolPull;
      text: string;
      hasMedia: boolean;
      // How long until the overlay reveals this pull, after its drum roll and
      // any pulls queued ahead of it. Announce it in chat no sooner.
      revealInMs: number;
    }
  | { status: "no_idols" }
  // Only with requireMedia: idols exist, but none has an enabled file.
  | { status: "no_media" }
  | { status: "duplicate" };

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

// Pulls a random idol, picks a gif for them, records the pull and sends it to
// any open overlay. The caller announces it in chat and settles the
// redemption; this knows nothing about Twitch beyond the viewer's identity.
export async function performBiasPull(request: BiasPullRequest): Promise<BiasPullResult> {
  // Checked before pulling, so a redelivered notification can't publish to the
  // overlay. The unique index below still settles a race between two
  // deliveries arriving together.
  if (request.redemptionId) {
    const seen = await prisma.idolPull.findUnique({
      where: { redemptionId: request.redemptionId },
      select: { id: true },
    });
    if (seen) return { status: "duplicate" };
  }

  const pull = await pullRandomIdol({ withMedia: request.requireMedia });
  if (!pull) {
    if (request.requireMedia && (await prisma.actMembership.count()) > 0) return { status: "no_media" };
    return { status: "no_idols" };
  }

  const media = await pickMedia(pull.idolId, pull.actId);
  const user = request.twitchUser
    ? await recordUserSeen("TWITCH", request.twitchUser.id, request.twitchUser.displayName)
    : null;

  try {
    await prisma.idolPull.create({
      data: {
        idolId: pull.idolId,
        actId: pull.actId,
        mediaId: media?.id ?? null,
        userId: user?.id ?? null,
        source: request.source,
        redemptionId: request.redemptionId ?? null,
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { status: "duplicate" };
    throw err;
  }

  const text = formatPull(pull);
  const revealInMs = overlayBus.reserveReveal();
  overlayBus.publish({
    type: "pull",
    text,
    pulledBy: request.twitchUser?.displayName ?? null,
    mediaUrl: media ? mediaUrl(media.path) : null,
    mimeType: media?.mimeType ?? null,
    ...PULL_TIMING,
  });

  return { status: "pulled", pull, text, hasMedia: media !== null, revealInMs };
}
