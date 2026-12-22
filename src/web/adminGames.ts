import type { FastifyInstance } from "fastify";
import { prisma } from "../db/client.js";
import { logger } from "../logger.js";
import { games } from "../core/games/gameManager.js";
import { STREAM_VENUE } from "../core/games/types.js";
import {
  DEFAULT_THIS_OR_THAT_CONFIG,
  THIS_OR_THAT_LIMITS,
  thisOrThatConfigSchema,
  type ThisOrThatConfig,
} from "../core/games/thisOrThat/config.js";
import { roundsWithoutRepeats } from "../core/games/thisOrThat/logic.js";
import {
  contestantText,
  distinctIdols,
  loadContestants,
  type Contestant,
} from "../core/games/thisOrThat/pool.js";
import { overlayBus } from "../core/overlay/bus.js";
import { getSetting } from "../core/settings/settingsService.js";
import { requireAdmin } from "./auth.js";
import { html, type SafeHtml } from "./html.js";
import { adminPage, redirectTo, type Flash } from "./adminLayout.js";

const PAGE = "/admin/games";

function back(flash: Flash): string {
  return redirectTo(PAGE, flash);
}

// Games that are planned but not built, so the page shows where they'll go.
const COMING_SOON = [
  { title: "This or That (songs)", about: "Two songs, chat picks one." },
  { title: "Guess the lyric", about: "A line from a song with a gap; first right answer wins." },
  { title: "Guess the idol", about: "An image or clip; chat names the idol." },
];

// Acts with at least one idol who can play, with how many, for the group
// filter.
function actsInPool(pool: Contestant[]) {
  const byAct = new Map<string, { id: string; name: string; idols: Set<string> }>();
  for (const c of pool) {
    const act = byAct.get(c.actId) ?? {
      id: c.actId,
      name: c.actKind === "SOLO" ? `${c.actName} (solo)` : c.actName,
      idols: new Set<string>(),
    };
    act.idols.add(c.idolId);
    byAct.set(c.actId, act);
  }
  return [...byAct.values()]
    .map((a) => ({ id: a.id, name: a.name, idols: a.idols.size }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

async function lastConfig(): Promise<ThisOrThatConfig> {
  const stored = await getSetting("games.thisOrThat.lastConfig");
  const parsed = thisOrThatConfigSchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_THIS_OR_THAT_CONFIG;
}

function numberField(
  name: keyof typeof THIS_OR_THAT_LIMITS,
  label: string,
  value: number,
  suffix = "",
): SafeHtml {
  const { min, max } = THIS_OR_THAT_LIMITS[name];
  return html`<label>
    ${label}${suffix ? html` <span class="hint">(${suffix})</span>` : ""}
    <input name="${name}" type="number" min="${min}" max="${max}" step="1" value="${value}" required />
  </label>`;
}

function startForm(config: ThisOrThatConfig, pool: Contestant[], canStart: string | null): SafeHtml {
  const idols = distinctIdols(pool);
  const acts = actsInPool(pool);
  const selected = new Set(config.actIds);
  return html`<p>
      Two idols side by side; chat types <strong>1</strong> or <strong>2</strong> to vote. In
      <strong>elimination</strong> the winner stays on and the loser is replaced, until one champion is left.
    </p>
    <p class="hint">
      ${idols} idol${idols === 1 ? "" : "s"} have an image or clip and can play: enough for
      ${roundsWithoutRepeats(idols, "normal")} normal or ${roundsWithoutRepeats(idols, "elimination")}
      elimination rounds before anyone appears twice. Add files on the Media page to grow the pool.
    </p>
    <form method="post" action="${PAGE}/this-or-that/start">
      <div class="row game-options">
        <label>
          Mode
          <select name="mode">
            <option value="normal" ${config.mode === "normal" ? html`selected` : ""}>
              Normal: two new idols a round
            </option>
            <option value="elimination" ${config.mode === "elimination" ? html`selected` : ""}>
              Elimination: winner stays
            </option>
          </select>
        </label>
        ${numberField("rounds", "Rounds", config.rounds)}
        ${numberField("roundSeconds", "Voting time", config.roundSeconds, "seconds")}
        ${numberField("pauseSeconds", "Pause between rounds", config.pauseSeconds, "seconds")}
      </div>
      <label class="check">
        <input
          type="checkbox"
          name="hidePercentages"
          value="1"
          ${config.hidePercentages ? html`checked` : ""}
        />
        Hide the vote split until each round ends (shows only how many have voted)
      </label>
      <details class="act-filter" ${selected.size > 0 ? html`open` : ""}>
        <summary>
          Only these groups
          <span class="hint">${selected.size > 0 ? `${selected.size} picked` : "every group"}</span>
        </summary>
        <p class="hint">Tick none to use everyone. Ticking one group makes a "civil war" game.</p>
        <div class="act-grid">
          ${acts.map(
            (a) =>
              html`<label class="check">
                <input
                  type="checkbox"
                  name="actIds"
                  value="${a.id}"
                  ${selected.has(a.id) ? html`checked` : ""}
                />
                ${a.name} <span class="hint">${a.idols}</span>
              </label>`,
          )}
        </div>
      </details>
      <div class="row">
        <button type="submit" ${canStart ? html`disabled` : ""}>Start This or That</button>
        ${canStart ? html`<span class="bad">${canStart}</span>` : ""}
      </div>
    </form>`;
}

// Filled in by /static/admin-games.js once a second while a game runs.
function livePanel(): SafeHtml {
  return html`<section id="live" data-running="1">
    <div class="row">
      <h2 id="live-title">Starting…</h2>
      <span class="spacer"></span>
      <form method="post" action="${PAGE}/stop" onsubmit="return confirm('Stop the game?')">
        <button type="submit" class="danger">Stop game</button>
      </form>
    </div>
    <p>
      <span id="live-phase"></span> <span id="live-round"></span> <span id="live-time" class="hint"></span>
    </p>
    <ul id="live-sides" class="status"></ul>
    <p class="hint">
      <span id="live-total"></span> Started by <span id="live-by"></span>. Overlays open:
      <span id="live-overlays">${overlayBus.connectedCount()}</span>.
    </p>
  </section>`;
}

interface RecentGame {
  startedAt: Date;
  mode: string;
  status: string;
  rounds: number;
  planned: number;
  result: string;
}

async function recentGames(): Promise<RecentGame[]> {
  const rows = await prisma.game.findMany({
    orderBy: { startedAt: "desc" },
    take: 10,
    select: {
      startedAt: true,
      status: true,
      config: true,
      rounds: {
        orderBy: { number: "asc" },
        select: {
          idols: {
            where: { isWinner: true },
            select: {
              idolId: true,
              actId: true,
              idol: { select: { stageName: true } },
              act: { select: { name: true, kind: true } },
              media: { select: { displayName: true } },
            },
          },
        },
      },
    },
  });
  return rows.map((row) => {
    const parsed = thisOrThatConfigSchema.safeParse(row.config);
    const config = parsed.success ? parsed.data : null;
    const winners = row.rounds.flatMap((r) => r.idols);
    const text = (w: (typeof winners)[number], displayName = w.media?.displayName) =>
      contestantText(
        {
          idolId: w.idolId,
          actId: w.actId,
          stageName: w.idol.stageName,
          actName: w.act.name,
          actKind: w.act.kind,
        },
        displayName,
      );
    let result = "";
    if (config?.mode === "elimination") {
      // The champion is whoever won the last round played.
      const last = winners.at(-1);
      result = last ? `Champion: ${text(last)}` : "";
    } else if (winners.length > 0) {
      const wins = new Map<string, { name: string; count: number }>();
      for (const w of winners) {
        const key = `${w.idolId}:${w.actId}`;
        const entry = wins.get(key) ?? { name: text(w), count: 0 };
        // An idol can win with different files. Only a custom name shared by
        // all of them describes the lot.
        if (entry.name !== text(w)) entry.name = text(w, null);
        entry.count++;
        wins.set(key, entry);
      }
      const best = [...wins.values()].sort((a, b) => b.count - a.count)[0]!;
      result = best.count > 1 ? `Most wins: ${best.name} (${best.count})` : `${winners.length} winners`;
    }
    return {
      startedAt: row.startedAt,
      mode: config?.mode === "elimination" ? "Elimination" : "Normal",
      status: row.status.charAt(0) + row.status.slice(1).toLowerCase(),
      rounds: row.rounds.length,
      planned: config?.rounds ?? row.rounds.length,
      result,
    };
  });
}

function recentSection(recent: RecentGame[]): SafeHtml {
  if (recent.length === 0) return html`<p class="hint">No games played yet.</p>`;
  return html`<table class="games">
    <thead>
      <tr>
        <th>Started</th>
        <th>Mode</th>
        <th>Rounds</th>
        <th>Ended</th>
        <th>Result</th>
      </tr>
    </thead>
    <tbody>
      ${recent.map(
        (g) =>
          html`<tr>
            <td>${g.startedAt.toLocaleString()}</td>
            <td>${g.mode}</td>
            <td>${g.rounds}/${g.planned}</td>
            <td>${g.status}</td>
            <td>${g.result}</td>
          </tr>`,
      )}
    </tbody>
  </table>`;
}

// The form posts strings; the config schema wants numbers, a boolean and a
// list.
function readConfig(body: Record<string, unknown>) {
  const ids = body.actIds;
  return thisOrThatConfigSchema.safeParse({
    mode: body.mode,
    rounds: Number(body.rounds),
    roundSeconds: Number(body.roundSeconds),
    pauseSeconds: Number(body.pauseSeconds),
    hidePercentages: body.hidePercentages === "1",
    actIds: Array.isArray(ids) ? ids : typeof ids === "string" ? [ids] : [],
  });
}

export function registerAdminGameRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: Flash }>(PAGE, { preHandler: requireAdmin }, async (request, reply) => {
    const running = games.isRunning(STREAM_VENUE);
    const [config, pool, recent] = await Promise.all([lastConfig(), loadContestants(), recentGames()]);
    const blocker = running
      ? "A game is running."
      : !games.hasAnnouncer(STREAM_VENUE)
        ? "Twitch chat isn't connected."
        : distinctIdols(pool) < 2
          ? "Needs at least two idols with an image or clip."
          : null;

    const body = html`${running ? livePanel() : ""}
      <section>
        <h2>This or That (idols)</h2>
        ${startForm(config, pool, blocker)}
      </section>
      <section>
        <h2>Coming soon</h2>
        <ul class="status">
          ${COMING_SOON.map((g) => html`<li><strong>${g.title}</strong> <span class="hint">${g.about}</span></li>`)}
        </ul>
      </section>
      <section>
        <h2>Recent games</h2>
        ${recentSection(recent)}
      </section>
      <script src="/static/admin-games.js"></script>`;

    return reply
      .type("text/html")
      .header("Cache-Control", "no-store")
      .send(adminPage(request, "Games", "games", body));
  });

  app.get(`${PAGE}/status.json`, { preHandler: requireAdmin }, async (_request, reply) => {
    return reply.header("Cache-Control", "no-store").send({
      now: Date.now(),
      overlays: overlayBus.connectedCount(),
      game: games.status(STREAM_VENUE),
    });
  });

  app.post<{ Body: Record<string, unknown> }>(
    `${PAGE}/this-or-that/start`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = readConfig(request.body ?? {});
      if (!parsed.success) {
        const { rounds, roundSeconds, pauseSeconds } = THIS_OR_THAT_LIMITS;
        return reply.redirect(
          back({
            err: `Check the options: ${rounds.min}–${rounds.max} rounds, ${roundSeconds.min}–${roundSeconds.max} seconds of voting, ${pauseSeconds.min}–${pauseSeconds.max} seconds between rounds.`,
          }),
        );
      }
      try {
        const result = await games.startThisOrThat(parsed.data, request.admin!.login);
        if (!result.ok) return reply.redirect(back({ err: result.error }));
      } catch (err) {
        logger.error({ err }, "Failed to start This or That");
        return reply.redirect(back({ err: "The game couldn't start, see the bot's logs." }));
      }
      const overlays = overlayBus.connectedCount();
      return reply.redirect(
        back({
          msg:
            overlays === 0
              ? "This or That started, but no overlay is open to show it."
              : "This or That started.",
        }),
      );
    },
  );

  app.post(`${PAGE}/stop`, { preHandler: requireAdmin }, async (_request, reply) => {
    const stopped = await games.stop(STREAM_VENUE, "stop");
    return reply.redirect(back(stopped ? { msg: "Game stopped." } : { err: "No game was running." }));
  });
}
