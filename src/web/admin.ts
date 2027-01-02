import type { Client } from "discord.js";
import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { prisma } from "../db/client.js";
import { logger } from "../logger.js";
import { MEDIA_EXTENSIONS_TEXT, syncMediaFolder, type MediaSyncResult } from "../core/idols/mediaService.js";
import { getRarityWeights } from "../core/idols/pullService.js";
import {
  DEFAULT_RARITY_WEIGHTS,
  isRarity,
  parseRarityWeights,
  RARITIES,
  rarityInfo,
  rarityOdds,
  type Rarity,
  type RarityWeights,
} from "../core/idols/rarity.js";
import { setSetting } from "../core/settings/settingsService.js";
import { overlayBus } from "../core/overlay/bus.js";
import type { TwitchBot } from "../twitch/client.js";
import { twitchErrorMessage, type RedemptionStatus } from "../twitch/redemptions.js";
import { requireAdmin } from "./auth.js";
import { html, type SafeHtml } from "./html.js";
import { registerAdminCommandRoutes } from "./adminCommands.js";
import { registerAdminIdolRoutes } from "./adminIdols.js";
import { registerAdminMediaRoutes } from "./adminMedia.js";
import { registerAdminGameRoutes } from "./adminGames.js";
import { registerAdminSubmissionRoutes } from "./adminSubmissions.js";
import { adminPage, rarityBadge, rarityOptions, redirectTo, titleCase, type Flash } from "./adminLayout.js";
import { overlayUrl } from "./overlay.js";

export interface AdminDeps {
  twitch: TwitchBot | null;
  discord: Client | null;
  // The most recent media sync, including the one at startup, so the page can
  // show unmatched folders without rescanning on every load.
  lastSync: { at: Date; result: MediaSyncResult } | null;
}

function back(params: Flash): string {
  return redirectTo("/admin", params);
}

function yesNo(ok: boolean, yes: string, no: string): SafeHtml {
  return ok ? html`<span class="ok">${yes}</span>` : html`<span class="bad">${no}</span>`;
}

async function mediaCoverage() {
  const [pairs, withMedia, files, byRarity] = await Promise.all([
    prisma.actMembership.findMany({ distinct: ["idolId", "actId"], select: { idolId: true } }),
    prisma.idolMedia.findMany({
      where: { enabled: true },
      distinct: ["idolId", "actId"],
      select: { id: true },
    }),
    prisma.idolMedia.count({ where: { enabled: true } }),
    prisma.idolMedia.groupBy({ by: ["rarity"], where: { enabled: true }, _count: { _all: true } }),
  ]);
  const perRarity = new Map<Rarity, number>(byRarity.map((g) => [g.rarity, g._count._all]));
  return { pullable: pairs.length, covered: withMedia.length, files, perRarity };
}

function percent(share: number): string {
  if (share === 0) return "0%";
  const value = share * 100;
  return `${value < 1 ? value.toFixed(2) : value < 10 ? value.toFixed(1) : value.toFixed(0)}%`;
}

// The odds form, with each tier's real chance next to its weight: a tier with
// no files can't come up, so its share goes to the others.
function oddsSection(weights: RarityWeights, perRarity: Map<Rarity, number>): SafeHtml {
  const odds = rarityOdds(weights, new Set(perRarity.keys()));
  const isDefault = RARITIES.every((r) => weights[r.key] === DEFAULT_RARITY_WEIGHTS[r.key]);
  return html`<p class="hint">
      Each pull rolls a rarity first, then an idol with a gif of that rarity. Weights are relative, so they
      needn't add up to 100. A rarity with no gifs is skipped.
    </p>
    <form method="post" action="/admin/rarity-weights">
      <table class="odds">
        <thead>
          <tr>
            <th>Rarity</th>
            <th>Weight</th>
            <th>Gifs</th>
            <th>Chance</th>
          </tr>
        </thead>
        <tbody>
          ${RARITIES.map((r) => {
            const files = perRarity.get(r.key) ?? 0;
            return html`<tr>
              <td>${rarityBadge(r.key)}</td>
              <td>
                <input
                  name="${r.key}"
                  type="number"
                  min="0"
                  max="1000"
                  step="1"
                  value="${weights[r.key]}"
                  required
                  aria-label="${titleCase(r.label)} weight"
                />
              </td>
              <td>${files}</td>
              <td>
                ${files === 0 ? html`<span class="hint">no gifs, skipped</span>` : percent(odds[r.key])}
              </td>
            </tr>`;
          })}
        </tbody>
      </table>
      <div class="row">
        <button type="submit">Save odds</button>
        ${isDefault ? html`<span class="hint">These are the defaults.</span>` : ""}
      </div>
    </form>
    ${
      isDefault
        ? ""
        : html`<form method="post" action="/admin/rarity-weights/reset">
            <button type="submit" class="link">
              Reset to the defaults (${RARITIES.map((r) => DEFAULT_RARITY_WEIGHTS[r.key]).join(" / ")})
            </button>
          </form>`
    }`;
}

function rewardSection(status: RedemptionStatus | null): SafeHtml {
  if (!status) return html`<p class="bad">The Twitch bot isn't running, so the reward can't be managed.</p>`;
  if (!status.broadcasterConnected) {
    return html`<p>
      No broadcaster token. On any machine with a browser, run
      <code>npm run twitch:auth -- --broadcaster</code>, sign in as the streamer, copy
      <code>tokens/twitch-broadcaster.json</code> to the server and restart the bot.
    </p>`;
  }
  if (status.missingScopes.length > 0) {
    return html`<p class="bad">
      The broadcaster token is missing ${status.missingScopes.join(", ")}. Re-run
      <code>npm run twitch:auth -- --broadcaster</code>.
    </p>`;
  }
  if (status.reward) {
    const r = status.reward;
    return html`<p>
        <strong>${r.title}</strong>, ${r.cost} points.
        ${r.isEnabled ? (r.isPaused ? html`<span class="bad">Paused on Twitch.</span>` : "") : html`<span class="bad">Disabled on Twitch.</span>`}
      </p>
      <p>Listening: ${yesNo(status.listening, "yes", "no")}</p>
      <form
        method="post"
        action="/admin/reward/remove"
        onsubmit="return confirm('Delete this reward from Twitch?')"
      >
        <button type="submit" class="danger">Delete reward</button>
      </form>`;
  }
  return html`${status.rewardError ? html`<p class="bad">${status.rewardError}</p>` : ""}
    <form method="post" action="/admin/reward" class="row">
      <label>Title <input name="title" value="Bias pull" maxlength="45" required /></label>
      <label>Cost <input name="cost" type="number" min="1" value="1000" required /></label>
      <button type="submit">Create reward</button>
    </form>
    <p class="hint">
      The bot creates the reward itself: Twitch only lets the app that made a reward mark redemptions done or
      refund them. Channel points need Affiliate or Partner.
    </p>`;
}

function syncSection(lastSync: AdminDeps["lastSync"]): SafeHtml {
  if (!lastSync) return html`<p>Not synced yet.</p>`;
  const r = lastSync.result;
  return html`<p>
      Last sync ${lastSync.at.toLocaleString()}: ${r.added} added, ${r.reenabled} re-enabled, ${r.disabled}
      disabled.
    </p>
    ${
      r.unmatchedFolders.length > 0
        ? html`<p class="bad">Folders that don't match an idol in that act:</p>
            <ul>
              ${r.unmatchedFolders.map((f) => html`<li><code>${f}</code></li>`)}
            </ul>`
        : ""
    }
    ${
      r.skippedFiles.length > 0
        ? html`<p class="bad">Skipped (wrong place or type, use ${MEDIA_EXTENSIONS_TEXT}):</p>
            <ul>
              ${r.skippedFiles.map((f) => html`<li><code>${f}</code></li>`)}
            </ul>`
        : ""
    }`;
}

export function registerAdminRoutes(app: FastifyInstance, deps: AdminDeps): void {
  app.get("/", async (_request, reply) => reply.redirect("/admin"));

  app.get<{ Querystring: Flash }>("/admin", { preHandler: requireAdmin }, async (request, reply) => {
    const twitch = deps.twitch;
    const [redemptions, coverage, weights, waiting] = await Promise.all([
      twitch?.redemptions.status() ?? null,
      mediaCoverage(),
      getRarityWeights(),
      prisma.mediaSubmission.count({ where: { status: "PENDING" } }),
    ]);

    const body = html`<section>
        <h2>Status</h2>
        <ul class="status">
          <li>
            Twitch chat: ${yesNo(twitch?.chatClient.isConnected ?? false, "connected", "not connected")}
          </li>
          <li>
            Broadcaster:
            ${
              redemptions?.broadcasterConnected
                ? html`<span class="ok">${redemptions.broadcasterLogin ?? "connected"}</span>`
                : html`<span class="bad">not connected</span>`
            }
          </li>
          <li>Bias pull reward: ${yesNo(Boolean(redemptions?.listening), "listening", "off")}</li>
          ${redemptions?.lastError ? html`<li class="bad">${redemptions.lastError}</li>` : ""}
          <li>Overlays open: ${overlayBus.connectedCount()}</li>
        </ul>
      </section>

      <section>
        <h2>Overlay</h2>
        <p>Add this as a Browser source in OBS (1920×1080, transparent by default):</p>
        <input class="copy" readonly value="${overlayUrl()}" onclick="this.select()" />
        <form method="post" action="/admin/test-pull" class="row">
          <button type="submit">Test</button>
          <label class="inline">
            Rarity
            <select name="rarity">
              <option value="">Roll</option>
              ${rarityOptions(null)}
            </select>
          </label>
          <span class="hint">
            Like a redemption, credited to you: shown on the overlay and announced in
            ${redemptions?.broadcasterLogin ?? config.TWITCH_CHANNELS[0]}'s chat. No points.
          </span>
        </form>
      </section>

      <section>
        <h2>Channel point reward</h2>
        ${rewardSection(redemptions)}
      </section>

      <section>
        <h2>Pull odds</h2>
        ${oddsSection(weights, coverage.perRarity)}
      </section>

      <section>
        <h2>Media</h2>
        <p>
          ${coverage.files} files. ${coverage.covered} of ${coverage.pullable} pullable idols have at least
          one, and only those can be pulled.
        </p>
        <p class="tiers">
          ${RARITIES.map(
            (r) =>
              html`<a href="/admin/media?rarity=${r.key}"
                >${rarityBadge(r.key)} ${coverage.perRarity.get(r.key) ?? 0}</a
              >`,
          )}
        </p>
        <p><a href="/admin/media">Set rarities on the Media page</a></p>
        <p>
          ${
            waiting > 0
              ? html`<a href="/admin/submissions"
                  >${waiting} viewer submission${waiting === 1 ? "" : "s"} waiting for review</a
                >`
              : html`<span class="hint">No viewer submissions waiting.</span>`
          }
        </p>
        <p class="hint">Put files in <code>media/gifs/&lt;actSlug&gt;/&lt;idolSlug&gt;/</code>, then sync.</p>
        ${syncSection(deps.lastSync)}
        <form method="post" action="/admin/sync-media">
          <button type="submit">Sync media folder</button>
        </form>
      </section>`;

    return reply
      .type("text/html")
      .header("Cache-Control", "no-store")
      .send(adminPage(request, "Admin", "dashboard", body));
  });

  app.post<{ Body: { rarity?: string } }>(
    "/admin/test-pull",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const twitch = deps.twitch;
      if (!twitch)
        return reply.redirect(back({ err: "The Twitch bot isn't running, so chat can't be tested." }));
      if (!twitch.chatClient.isConnected)
        return reply.redirect(back({ err: "Twitch chat isn't connected." }));
      const forced = request.body.rarity;
      const forceRarity = isRarity(forced) ? forced : undefined;
      const { result, channel } = await twitch.redemptions.testPull(request.admin!, forceRarity);
      if (result.status === "no_idols") return reply.redirect(back({ err: "No idols imported yet." }));
      if (result.status === "no_media") {
        return reply.redirect(
          back({
            err: result.forcedRarity
              ? `No gif is ${titleCase(rarityInfo(result.forcedRarity).label)} yet. Set one on the Media page.`
              : "No idol has a gif yet. Add some and sync the media folder.",
          }),
        );
      }
      if (result.status !== "pulled") return reply.redirect(back({}));
      const shown = overlayBus.connectedCount();
      return reply.redirect(
        back({
          msg: `Pulled ${result.text}, announcing it in ${channel}'s chat. ${
            result.deferred
              ? "A game is on, so it plays once the game ends."
              : shown === 0
                ? "No overlay is open to show it."
                : `Sent to ${shown} overlay(s).`
          }`,
        }),
      );
    },
  );

  app.post<{ Body: Record<string, unknown> }>(
    "/admin/rarity-weights",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const weights = parseRarityWeights(request.body);
      if (!weights) {
        return reply.redirect(
          back({ err: "Weights must be whole numbers from 0 to 1000, with at least one above 0." }),
        );
      }
      await setSetting("pull.rarityWeights", weights);
      return reply.redirect(back({ msg: "Pull odds saved." }));
    },
  );

  app.post("/admin/rarity-weights/reset", { preHandler: requireAdmin }, async (_request, reply) => {
    await setSetting("pull.rarityWeights", DEFAULT_RARITY_WEIGHTS);
    return reply.redirect(back({ msg: "Pull odds reset to the defaults." }));
  });

  app.post("/admin/sync-media", { preHandler: requireAdmin }, async (_request, reply) => {
    try {
      const result = await syncMediaFolder();
      deps.lastSync = { at: new Date(), result };
      return reply.redirect(back({ msg: "Media folder synced." }));
    } catch (err) {
      logger.error({ err }, "Media sync failed");
      return reply.redirect(back({ err: "Media sync failed, see the bot's logs." }));
    }
  });

  app.post<{ Body: { title?: string; cost?: string } }>(
    "/admin/reward",
    { preHandler: requireAdmin },
    async (request, reply) => {
      if (!deps.twitch) return reply.redirect(back({ err: "The Twitch bot isn't running." }));
      const title = request.body.title?.trim() ?? "";
      const cost = Number(request.body.cost);
      if (!title || !Number.isInteger(cost) || cost < 1) {
        return reply.redirect(
          back({ err: "Give the reward a title and a whole-number cost of at least 1." }),
        );
      }
      try {
        const reward = await deps.twitch.redemptions.createReward({ title, cost });
        return reply.redirect(back({ msg: `Created "${reward.title}" for ${reward.cost} points.` }));
      } catch (err) {
        logger.error({ err }, "Failed to create the bias pull reward");
        return reply.redirect(back({ err: `Twitch refused: ${twitchErrorMessage(err)}` }));
      }
    },
  );

  app.post("/admin/reward/remove", { preHandler: requireAdmin }, async (_request, reply) => {
    if (!deps.twitch) return reply.redirect(back({ err: "The Twitch bot isn't running." }));
    await deps.twitch.redemptions.removeReward();
    return reply.redirect(back({ msg: "Reward deleted." }));
  });

  registerAdminIdolRoutes(app);
  registerAdminMediaRoutes(app);
  registerAdminGameRoutes(app);
  registerAdminCommandRoutes(app, deps);
  registerAdminSubmissionRoutes(app);
}
