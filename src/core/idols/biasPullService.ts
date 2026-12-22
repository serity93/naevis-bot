import { Prisma } from "@prisma/client";
import { prisma } from "../../db/client.js";
import { isBias } from "../biases/biasService.js";
import { overlayBus, PULL_TIMING } from "../overlay/bus.js";
import { recordUserSeen } from "../users/userService.js";
import { mediaUrl, pickMedia } from "./mediaService.js";
import { formatPull, pullRandomIdolWithMedia, type IdolPull } from "./pullService.js";
import { rarityInfo, type Rarity } from "./rarity.js";

// Shown under the idol on the overlay and added to the chat announcement when
// the viewer pulls one of their own biases.
export const BIAS_CONGRATS = "Congratulations on pulling one of your biases!";

export interface BiasPullRequest {
  source: "REDEEM" | "TEST";
  // The viewer who redeemed, or the admin running a test from the portal.
  twitchUser: { id: string; displayName: string };
  // The channel point redemption id, which makes a redelivered EventSub
  // notification a no-op.
  redemptionId?: string;
  // Skips the roll and pulls from this tier. Only the portal's Test button
  // sets it, so each tier's look can be checked on the overlay.
  forceRarity?: Rarity;
}

export type BiasPullResult =
  | {
      status: "pulled";
      pull: IdolPull;
      rarity: Rarity;
      text: string;
      // The pulled idol, in this act, is one of the viewer's biases.
      isBias: boolean;
      // Resolves when the overlay reveals this pull, after its drum roll and
      // any pulls queued ahead of it. Announce it in chat no sooner.
      revealed: Promise<void>;
      // A game is on the overlay, so the pull waits until it ends.
      deferred: boolean;
    }
  | { status: "no_idols" }
  // Idols exist, but none has an enabled gif or clip yet, or with
  // forceRarity, none of that tier does.
  | { status: "no_media"; forcedRarity?: Rarity }
  | { status: "duplicate" };

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

// Rolls a rarity, pulls an idol with a gif of that rarity, records the pull
// and sends it to any open overlay. The caller announces it in chat and
// settles the redemption; this knows nothing about Twitch beyond the viewer's
// identity.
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

  // Only idols with a gif or clip can be pulled, so every pull shows one. The
  // pool grows as files are added and synced.
  const outcome = await pullRandomIdolWithMedia(request.forceRarity);
  if (outcome.status === "no_media") {
    if ((await prisma.actMembership.count()) === 0) return { status: "no_idols" };
    return request.forceRarity
      ? { status: "no_media", forcedRarity: request.forceRarity }
      : { status: "no_media" };
  }
  const { pull, rarity } = outcome;

  const media = await pickMedia(pull.idolId, pull.actId, rarity);
  const user = await recordUserSeen("TWITCH", request.twitchUser.id, request.twitchUser.displayName);

  try {
    await prisma.idolPull.create({
      data: {
        idolId: pull.idolId,
        actId: pull.actId,
        mediaId: media?.id ?? null,
        userId: user.id,
        source: request.source,
        rarity,
        redemptionId: request.redemptionId ?? null,
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { status: "duplicate" };
    throw err;
  }

  // A file's custom name stands in for the act and idol, on the overlay and in
  // chat alike.
  const text = media?.displayName ?? formatPull(pull);
  const pulledBias = await isBias(user.accountId, pull);
  const tier = rarityInfo(rarity);
  const { revealed, deferred } = overlayBus.queuePull({
    type: "pull",
    text,
    pulledBy: request.twitchUser.displayName,
    mediaUrl: media ? mediaUrl(media.path) : null,
    mimeType: media?.mimeType ?? null,
    note: pulledBias ? BIAS_CONGRATS : null,
    rarity: { key: tier.key, label: tier.label, stars: tier.stars, color: tier.color },
    ...PULL_TIMING,
  });

  return { status: "pulled", pull, rarity, text, isBias: pulledBias, revealed, deferred };
}
