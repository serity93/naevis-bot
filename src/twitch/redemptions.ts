import type { ApiClient } from "@twurple/api";
import type { ChatClient } from "@twurple/chat";
import { EventSubWsListener } from "@twurple/eventsub-ws";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { BIAS_CONGRATS, performBiasPull, type BiasPullResult } from "../core/idols/biasPullService.js";
import { formatRarity, type Rarity } from "../core/idols/rarity.js";
import { deleteSetting, getSetting, setSetting } from "../core/settings/settingsService.js";
import { BROADCASTER_SCOPES } from "./scopes.js";

// The event and subscription types live in @twurple/eventsub-base, which
// eventsub-ws depends on but doesn't re-export. Derived from the listener
// rather than importing a package this project doesn't declare.
type SubscribeToReward = EventSubWsListener["onChannelRedemptionAddForReward"];
type EventSubSubscription = ReturnType<SubscribeToReward>;
type EventSubChannelRedemptionAddEvent = Parameters<Parameters<SubscribeToReward>[2]>[0];

export interface RewardInfo {
  id: string;
  title: string;
  cost: number;
  isEnabled: boolean;
  isPaused: boolean;
}

export interface RedemptionStatus {
  // A broadcaster token is loaded and is a different account from the bot.
  broadcasterConnected: boolean;
  broadcasterLogin: string | null;
  missingScopes: string[];
  // The reward the bot listens to, as Twitch currently describes it. Null with
  // rewardError set when it's saved but Twitch can't find it any more.
  reward: RewardInfo | null;
  rewardError: string | null;
  listening: boolean;
  lastError: string | null;
}

// Twitch puts the useful explanation ("The broadcaster must have partner or
// affiliate status.") in a JSON body. Twurple's HttpStatusCodeError keeps that
// body as a string, so it's read by shape rather than by importing the class.
export function twitchErrorMessage(err: unknown): string {
  if (err && typeof err === "object" && "body" in err && typeof err.body === "string") {
    try {
      const parsed = JSON.parse(err.body) as { message?: unknown };
      if (typeof parsed.message === "string" && parsed.message) return parsed.message;
    } catch {
      // Not JSON, fall through to the generic message.
    }
  }
  return err instanceof Error ? err.message : String(err);
}

// Owns the bias pull channel point reward: creating and removing it, and
// turning each redemption into a pull, a chat announcement and a settled
// redemption. Stays inert without a broadcaster token, so the bot runs the
// same as before for anyone who hasn't set this up.
export class RedemptionController {
  private listener: EventSubWsListener | null = null;
  private subscription: EventSubSubscription | null = null;
  private broadcasterLogin: string | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly apiClient: ApiClient,
    private readonly chatClient: ChatClient,
    private readonly broadcasterUserId: string | null,
    private readonly broadcasterScopes: string[],
  ) {}

  private missingScopes(): string[] {
    return BROADCASTER_SCOPES.filter((s) => !this.broadcasterScopes.includes(s));
  }

  // The broadcaster id, when its token can do everything this needs.
  private usableBroadcaster(): string | null {
    return this.broadcasterUserId !== null && this.missingScopes().length === 0
      ? this.broadcasterUserId
      : null;
  }

  async start(): Promise<void> {
    if (!this.broadcasterUserId) {
      logger.info("No broadcaster token, channel point redemptions are off");
      return;
    }
    const missing = this.missingScopes();
    if (missing.length > 0) {
      logger.warn({ missing }, "Broadcaster token is missing scopes, channel point redemptions are off");
      return;
    }

    this.broadcasterLogin = await this.apiClient.users
      .getUserById(this.broadcasterUserId)
      .then((u) => u?.name ?? null)
      .catch(() => null);

    const saved = await getSetting("twitch.biasPullReward");
    if (saved && saved.broadcasterId !== this.broadcasterUserId) {
      // The broadcaster token was swapped for a different channel. The saved
      // reward belongs to the old one and can't be listened to with this
      // token, so it's left for the portal to replace.
      logger.warn("The saved bias pull reward belongs to a different broadcaster, ignoring it");
      return;
    }
    if (saved) this.listen(saved.rewardId);
  }

  private listen(rewardId: string): void {
    const broadcasterId = this.usableBroadcaster();
    if (!broadcasterId) return;
    this.subscription?.stop();

    if (!this.listener) {
      this.listener = new EventSubWsListener({ apiClient: this.apiClient });
      this.listener.onSubscriptionCreateFailure((_subscription, err) => {
        this.lastError = `EventSub subscription failed: ${twitchErrorMessage(err)}`;
        logger.error({ err }, "Failed to subscribe to channel point redemptions");
      });
      this.listener.onSubscriptionCreateSuccess(() => {
        this.lastError = null;
        logger.info("Listening for bias pull redemptions");
      });
      this.listener.start();
    }

    this.subscription = this.listener.onChannelRedemptionAddForReward(broadcasterId, rewardId, (event) => {
      this.handleRedemption(event).catch((err: unknown) => {
        logger.error({ err }, "Unhandled error in bias pull redemption");
      });
    });
  }

  private async handleRedemption(event: EventSubChannelRedemptionAddEvent): Promise<void> {
    const viewer = event.userDisplayName;
    let result;
    try {
      result = await performBiasPull({
        source: "REDEEM",
        twitchUser: { id: event.userId, displayName: viewer },
        redemptionId: event.id,
      });
    } catch (err) {
      logger.error({ err, redemptionId: event.id }, "Bias pull failed");
      await this.settle(event, "CANCELED");
      await this.say(
        event.broadcasterName,
        `@${viewer} your bias pull failed, so your points were refunded.`,
      );
      return;
    }

    switch (result.status) {
      case "duplicate":
        // A redelivery of one already handled, and already settled.
        return;
      case "no_idols":
        await this.settle(event, "CANCELED");
        await this.say(
          event.broadcasterName,
          `@${viewer} there are no idols to pull yet, so your points were refunded.`,
        );
        return;
      case "no_media":
        await this.settle(event, "CANCELED");
        await this.say(
          event.broadcasterName,
          `@${viewer} no idols have gifs yet, so your points were refunded.`,
        );
        return;
      case "pulled":
        // Sent only once the pull has worked, so it's never followed by a
        // refund.
        await this.announce(event.broadcasterName, viewer, result, () => this.settle(event, "FULFILLED"));
        return;
    }
  }

  // Chat's side of a pull: who's pulling now, and the result once the
  // overlay's drum roll ends, so chat doesn't give it away before it's shown
  // on stream. betweenMessages runs right after the first one.
  private async announce(
    channel: string,
    viewer: string,
    result: Extract<BiasPullResult, { status: "pulled" }>,
    betweenMessages?: () => Promise<void>,
  ): Promise<void> {
    // result.revealed is timed from the pull itself, so the first message and
    // whatever runs between the two don't push the result later than the
    // overlay's reveal.
    await this.say(
      channel,
      result.deferred
        ? `${viewer} is pulling a bias... it'll be revealed after the game!`
        : `${viewer} is pulling a bias...`,
    );
    await betweenMessages?.();
    await result.revealed;
    const congrats = result.isBias ? ` ${BIAS_CONGRATS}` : "";
    await this.say(channel, `@${viewer} pulled ${formatRarity(result.rarity)} ${result.text}!${congrats}`);
  }

  // The channel the stream happens in: the broadcaster's, once their token is
  // loaded, or else the first one the bot joins.
  streamChannel(): string {
    return this.broadcasterLogin ?? config.TWITCH_CHANNELS[0]!;
  }

  // The portal's Test button: a pull shown on the overlay and announced in the
  // streamer's chat just like a redemption,
  // credited to the admin who pressed it. No reward or points are involved, so
  // it works before the reward exists. The result message is sent in the
  // background, after the reveal; this returns once the first one is sent.
  // forceRarity skips the roll, to preview one tier on the overlay.
  async testPull(
    admin: { userId: string; login: string },
    forceRarity?: Rarity,
  ): Promise<{ result: BiasPullResult; channel: string }> {
    const channel = this.streamChannel();
    const viewer = await this.apiClient.users
      .getUserById(admin.userId)
      .then((u) => u?.displayName ?? admin.login)
      .catch(() => admin.login);
    const result = await performBiasPull({
      source: "TEST",
      twitchUser: { id: admin.userId, displayName: viewer },
      ...(forceRarity ? { forceRarity } : {}),
    });
    if (result.status === "pulled") {
      let firstSent!: () => void;
      const sent = new Promise<void>((resolve) => (firstSent = resolve));
      this.announce(channel, viewer, result, async () => firstSent())
        .catch((err: unknown) => {
          logger.error({ err }, "Failed to announce a test bias pull");
        })
        // Never leaves the portal waiting, even if announcing failed early.
        .finally(firstSent);
      await sent;
    }
    return { result, channel };
  }

  // CANCELED is what refunds the viewer's points. Failures are logged rather
  // than thrown: the redemption then just waits in the streamer's queue to be
  // settled by hand.
  private async settle(event: EventSubChannelRedemptionAddEvent, status: "FULFILLED" | "CANCELED") {
    try {
      await event.updateStatus(status);
    } catch (err) {
      logger.error({ err, redemptionId: event.id, status }, "Failed to settle a redemption");
    }
  }

  private async say(channel: string, text: string): Promise<void> {
    try {
      await this.chatClient.say(channel, text);
    } catch (err) {
      // Usually the streamer's channel isn't in TWITCH_CHANNELS.
      logger.error({ err, channel }, "Failed to announce a bias pull in chat");
    }
  }

  // Creates the reward on the streamer's channel and starts listening to it.
  // The portal only offers this while no reward is saved.
  async createReward(input: { title: string; cost: number }): Promise<RewardInfo> {
    const broadcasterId = this.usableBroadcaster();
    if (!broadcasterId) throw new Error("Connect the broadcaster account first.");
    const reward = await this.apiClient.channelPoints.createCustomReward(broadcasterId, {
      title: input.title,
      cost: input.cost,
      // Redemptions stay in the queue until the bot marks them fulfilled, or
      // cancels them to refund the points when a pull can't happen.
      autoFulfill: false,
    });
    await setSetting("twitch.biasPullReward", { broadcasterId, rewardId: reward.id });
    this.listen(reward.id);
    return toRewardInfo(reward);
  }

  // Deletes the reward from Twitch and stops listening. A reward someone
  // already deleted by hand is not an error.
  async removeReward(): Promise<void> {
    const saved = await getSetting("twitch.biasPullReward");
    this.subscription?.stop();
    this.subscription = null;
    const broadcasterId = this.usableBroadcaster();
    if (saved && broadcasterId && saved.broadcasterId === broadcasterId) {
      try {
        await this.apiClient.channelPoints.deleteCustomReward(broadcasterId, saved.rewardId);
      } catch (err) {
        logger.warn({ err }, "Could not delete the bias pull reward from Twitch, forgetting it anyway");
      }
    }
    await deleteSetting("twitch.biasPullReward");
  }

  async status(): Promise<RedemptionStatus> {
    const status: RedemptionStatus = {
      broadcasterConnected: this.broadcasterUserId !== null,
      broadcasterLogin: this.broadcasterLogin,
      missingScopes: this.broadcasterUserId ? this.missingScopes() : [],
      reward: null,
      rewardError: null,
      listening: this.subscription !== null && this.lastError === null,
      lastError: this.lastError,
    };
    const saved = await getSetting("twitch.biasPullReward");
    const broadcasterId = this.usableBroadcaster();
    if (saved && broadcasterId && saved.broadcasterId === broadcasterId) {
      try {
        const reward = await this.apiClient.channelPoints.getCustomRewardById(broadcasterId, saved.rewardId);
        if (reward) status.reward = toRewardInfo(reward);
        else status.rewardError = "The saved reward no longer exists on Twitch.";
      } catch (err) {
        status.rewardError = twitchErrorMessage(err);
      }
    }
    return status;
  }

  stop(): void {
    this.subscription?.stop();
    this.listener?.stop();
  }
}

function toRewardInfo(reward: {
  id: string;
  title: string;
  cost: number;
  isEnabled: boolean;
  isPaused: boolean;
}): RewardInfo {
  const { id, title, cost, isEnabled, isPaused } = reward;
  return { id, title, cost, isEnabled, isPaused };
}
