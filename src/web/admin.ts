import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { prisma } from "../db/client.js";
import { logger } from "../logger.js";
import { performBiasPull } from "../core/idols/biasPullService.js";
import { syncMediaFolder, type MediaSyncResult } from "../core/idols/mediaService.js";
import { overlayBus } from "../core/overlay/bus.js";
import type { TwitchBot } from "../twitch/client.js";
import { twitchErrorMessage, type RedemptionStatus } from "../twitch/redemptions.js";
import { requireAdmin } from "./auth.js";
import { html, page, type SafeHtml } from "./html.js";
import { overlayUrl } from "./overlay.js";

export interface AdminDeps {
  twitch: TwitchBot | null;
  // The most recent media sync, including the one at startup, so the page can
  // show unmatched folders without rescanning on every load.
  lastSync: { at: Date; result: MediaSyncResult } | null;
}

type Flash = { msg?: string; err?: string };

// Post/redirect/get: every form posts, then lands back on /admin with a short
// message in the query string, so a refresh never repeats an action.
function back(params: Flash): string {
  const query = new URLSearchParams();
  if (params.msg) query.set("msg", params.msg);
  if (params.err) query.set("err", params.err);
  const qs = query.toString();
  return qs ? `/admin?${qs}` : "/admin";
}

function yesNo(ok: boolean, yes: string, no: string): SafeHtml {
  return ok ? html`<span class="ok">${yes}</span>` : html`<span class="bad">${no}</span>`;
}

async function mediaCoverage() {
  const [pairs, withMedia, files] = await Promise.all([
    prisma.actMembership.findMany({ distinct: ["idolId", "actId"], select: { idolId: true } }),
    prisma.idolMedia.findMany({
      where: { enabled: true },
      distinct: ["idolId", "actId"],
      select: { id: true },
    }),
    prisma.idolMedia.count({ where: { enabled: true } }),
  ]);
  return { pullable: pairs.length, covered: withMedia.length, files };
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
        ? html`<p class="bad">Skipped (wrong place or type, use .gif .webp .webm .mp4):</p>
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
    const [redemptions, coverage] = await Promise.all([
      twitch?.redemptions.status() ?? null,
      mediaCoverage(),
    ]);
    const { msg, err } = request.query;

    const body = html`<header>
        <h1>naevis-bot</h1>
        <form method="post" action="/auth/logout">
          <span>Signed in as ${request.admin?.login}</span>
          <button type="submit" class="link">Sign out</button>
        </form>
      </header>
      <main>
        ${msg ? html`<p class="flash ok">${msg}</p>` : ""} ${err ? html`<p class="flash bad">${err}</p>` : ""}

        <section>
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
          <form method="post" action="/admin/test-pull">
            <button type="submit">Test pull</button>
            <span class="hint">Shows a pull on every open overlay. No chat message, no points.</span>
          </form>
          <form method="post" action="/admin/test-pull-full">
            <button type="submit">Full test pull</button>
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
          <h2>Media</h2>
          <p>
            ${coverage.files} files. ${coverage.covered} of ${coverage.pullable} pullable idols have at least
            one, and only those can be pulled.
          </p>
          <p class="hint">
            Put files in <code>media/gifs/&lt;actSlug&gt;/&lt;idolSlug&gt;/</code>, then sync.
          </p>
          ${syncSection(deps.lastSync)}
          <form method="post" action="/admin/sync-media">
            <button type="submit">Sync media folder</button>
          </form>
        </section>
      </main>`;

    return reply.type("text/html").header("Cache-Control", "no-store").send(page("Admin", body));
  });

  app.post("/admin/test-pull", { preHandler: requireAdmin }, async (_request, reply) => {
    const result = await performBiasPull({ source: "TEST" });
    if (result.status === "no_idols") return reply.redirect(back({ err: "No idols imported yet." }));
    if (result.status === "no_media")
      return reply.redirect(back({ err: "No idol has a gif yet. Add some and sync the media folder." }));
    if (result.status !== "pulled") return reply.redirect(back({}));
    const shown = overlayBus.connectedCount();
    return reply.redirect(
      back({
        msg: `Pulled ${result.text}. ${
          shown === 0 ? "No overlay is open to show it." : `Sent to ${shown} overlay(s).`
        }`,
      }),
    );
  });

  app.post("/admin/test-pull-full", { preHandler: requireAdmin }, async (request, reply) => {
    const twitch = deps.twitch;
    if (!twitch)
      return reply.redirect(back({ err: "The Twitch bot isn't running, so chat can't be tested." }));
    if (!twitch.chatClient.isConnected) return reply.redirect(back({ err: "Twitch chat isn't connected." }));
    const { result, channel } = await twitch.redemptions.testPull(request.admin!);
    if (result.status === "no_idols") return reply.redirect(back({ err: "No idols imported yet." }));
    if (result.status === "no_media") {
      return reply.redirect(back({ err: "No idol has a gif yet. Add some and sync the media folder." }));
    }
    if (result.status !== "pulled") return reply.redirect(back({}));
    const shown = overlayBus.connectedCount();
    return reply.redirect(
      back({
        msg: `Pulled ${result.text}, announcing it in ${channel}'s chat. ${
          shown === 0 ? "No overlay is open to show it." : `Sent to ${shown} overlay(s).`
        }`,
      }),
    );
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
}
