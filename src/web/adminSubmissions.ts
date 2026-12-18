import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import type { Prisma, Rarity, SubmissionStatus } from "@prisma/client";
import { prisma } from "../db/client.js";
import { logger } from "../logger.js";
import { mediaUrl } from "../core/idols/mediaService.js";
import { isRarity, rarityInfo } from "../core/idols/rarity.js";
import { loadIdolIndex, resolveTarget, type IdolIndex } from "../core/submissions/resolveIdol.js";
import {
  acceptSubmission,
  rejectSubmission,
  stagedPath,
  type ReviewedSubmission,
} from "../core/submissions/submissionService.js";
import { requireAdmin } from "./auth.js";
import { html, type SafeHtml } from "./html.js";
import { adminPage, rarityBadge, rarityOptions, redirectTo, titleCase, type Flash } from "./adminLayout.js";

const PAGE_SIZE = 30;

const STATUSES = ["PENDING", "ACCEPTED", "REJECTED"] as const satisfies readonly SubmissionStatus[];

// Sends a Discord DM, if the Discord bot is running. Failures are the
// sender's to log; a closed DM inbox mustn't fail a review.
export type NotifyDiscordUser = (discordUserId: string, content: string) => Promise<void>;

interface View {
  status: SubmissionStatus;
  page: number; // 1-based
}

type SubmissionsQuery = Flash & { status?: string; page?: string };

function readView(query: { status?: unknown; page?: unknown }): View {
  const status = STATUSES.find((s) => s.toLowerCase() === query.status) ?? "PENDING";
  const page = Number(query.page);
  return { status, page: Number.isInteger(page) && page > 1 ? page : 1 };
}

function viewQuery(view: View, page = view.page): Record<string, string> {
  const query: Record<string, string> = {};
  if (view.status !== "PENDING") query.status = view.status.toLowerCase();
  if (page > 1) query.page = String(page);
  return query;
}

function href(view: View, page = view.page): string {
  return redirectTo("/admin/submissions", {}, viewQuery(view, page));
}

// --- Loading -------------------------------------------------------------------

const rowSelect = {
  id: true,
  status: true,
  source: true,
  messageUrl: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  requestedActName: true,
  requestedIdolName: true,
  rejectReason: true,
  createdAt: true,
  reviewedAt: true,
  user: { select: { username: true, platform: true } },
  act: { select: { slug: true, name: true, kind: true } },
  idol: { select: { slug: true, stageName: true } },
  media: { select: { path: true, rarity: true } },
} satisfies Prisma.MediaSubmissionSelect;

type Row = Prisma.MediaSubmissionGetPayload<{ select: typeof rowSelect }>;

// Requests waiting on an idol that isn't in the database, with how many
// submissions each, most wanted first.
async function waitingRequests() {
  const rows = await prisma.mediaSubmission.findMany({
    where: { status: "PENDING", idolId: null },
    select: { requestedActName: true, requestedIdolName: true, act: { select: { name: true, slug: true } } },
  });
  const groups = new Map<
    string,
    { act: string | null; actSlug: string | null; idol: string | null; count: number }
  >();
  for (const row of rows) {
    const act = row.act?.name ?? row.requestedActName;
    const key = `${(act ?? "").toLowerCase()}|${(row.requestedIdolName ?? "").toLowerCase()}`;
    const group = groups.get(key) ?? {
      act,
      actSlug: row.act?.slug ?? null,
      idol: row.requestedIdolName,
      count: 0,
    };
    group.count++;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

// --- Rendering -------------------------------------------------------------------

function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

function ago(date: Date): string {
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

function preview(row: Row): SafeHtml {
  if (row.status === "REJECTED") return html`<span class="hint">File deleted</span>`;
  const src =
    row.status === "ACCEPTED" && row.media ? mediaUrl(row.media.path) : `/admin/submissions/${row.id}/file`;
  if (row.mimeType.startsWith("video/")) {
    return html`<video src="${src}" muted loop playsinline controls preload="metadata"></video>`;
  }
  return html`<img src="${src}" alt="" loading="lazy" />`;
}

function who(row: Row): SafeHtml {
  if (row.act && row.idol) {
    const name =
      row.act.kind === "SOLO" && row.act.name.toLowerCase() === row.idol.stageName.toLowerCase()
        ? row.act.name
        : `${row.act.name} ${row.idol.stageName}`;
    return html`<strong>${name}</strong>`;
  }
  const typed = [row.requestedIdolName, row.act ? `in ${row.act.name}` : row.requestedActName]
    .filter(Boolean)
    .join(" ");
  return html`<strong>${typed || "Unnamed"}</strong> <span class="bad">Not in the database</span>`;
}

// What the accept form starts with: the submission's own act and idol, or for
// a request, the best match among idols added since.
function prefill(row: Row, index: IdolIndex): { act: string; idol: string; suggested: boolean } {
  if (row.act && row.idol) return { act: row.act.slug, idol: row.idol.slug, suggested: false };
  const resolution = resolveTarget(index, row.act?.slug ?? row.requestedActName, row.requestedIdolName);
  if (resolution.kind === "match") {
    return { act: resolution.target.act.slug, idol: resolution.target.member.slug, suggested: true };
  }
  return { act: row.act?.slug ?? "", idol: "", suggested: false };
}

function isMember(index: IdolIndex, actSlug: string, idolSlug: string): boolean {
  return index.bySlug.get(actSlug)?.members.some((m) => m.slug === idolSlug) ?? false;
}

function reviewForm(row: Row, view: View, index: IdolIndex): SafeHtml {
  const start = prefill(row, index);
  const ready = start.act && start.idol && isMember(index, start.act, start.idol);
  return html`<form method="post" action="/admin/submissions/${row.id}" class="review">
    ${Object.entries(viewQuery(view)).map(([k, v]) => html`<input type="hidden" name="f_${k}" value="${v}" />`)}
    <label>Act <input name="act" value="${start.act}" list="act-slugs" placeholder="Act slug" /></label>
    <label>Idol <input name="idol" value="${start.idol}" list="idol-slugs" placeholder="Idol slug" /></label>
    ${start.suggested ? html`<span class="hint">Suggested from the request. Check it.</span>` : ""}
    ${
      ready
        ? ""
        : html`<span class="hint"
            >Needs an idol who's a member of that act.
            <a href="/admin/idols${start.act ? `?act=${start.act}` : ""}#add-idol">Add them</a></span
          >`
    }
    <label
      >Rarity
      <select name="rarity">
        ${rarityOptions("COMMON")}
      </select></label
    >
    <div class="row">
      <button type="submit" name="action" value="accept">Accept</button>
      <button type="submit" name="action" value="reject" class="danger">Reject</button>
    </div>
    <label
      >Reason, if rejecting <input name="reason" maxlength="300" placeholder="Optional, sent to them"
    /></label>
  </form>`;
}

function card(row: Row, view: View, index: IdolIndex): SafeHtml {
  const tier = row.media?.rarity.toLowerCase() ?? "common";
  return html`<figure class="media-card sub-card rarity-${tier}">
    <div class="thumb">${preview(row)}</div>
    <figcaption>
      <span>${who(row)}</span>
      <span class="hint" title="${row.originalName}">${row.originalName} · ${sizeText(row.sizeBytes)}</span>
      <span class="hint">
        From ${row.user.username} (${titleCase(row.user.platform)}), ${ago(row.createdAt)}
        ${row.messageUrl ? html` · <a href="${row.messageUrl}" target="_blank" rel="noreferrer">message</a>` : ""}
      </span>
      ${row.status === "PENDING" ? reviewForm(row, view, index) : ""}
      ${row.status === "ACCEPTED" && row.media ? html`<span>Accepted as ${rarityBadge(row.media.rarity)}</span>` : ""}
      ${
        row.status === "REJECTED"
          ? html`<span class="bad">Rejected${row.rejectReason ? `: ${row.rejectReason}` : ""}</span>`
          : ""
      }
    </figcaption>
  </figure>`;
}

function pager(view: View, pages: number): SafeHtml | "" {
  if (pages <= 1) return "";
  return html`<nav class="pager">
    ${view.page > 1 ? html`<a href="${href(view, view.page - 1)}">← Previous</a>` : ""}
    <span>Page ${view.page} of ${pages}</span>
    ${view.page < pages ? html`<a href="${href(view, view.page + 1)}">Next →</a>` : ""}
  </nav>`;
}

function datalists(index: IdolIndex): SafeHtml {
  const idols = new Map<string, string>();
  for (const act of index.acts) {
    for (const m of act.members)
      idols.set(m.slug, `${m.stageName} (${idols.has(m.slug) ? "several acts" : act.name})`);
  }
  return html`<datalist id="act-slugs">
      ${index.acts.map((a) => html`<option value="${a.slug}">${a.name}</option>`)}
    </datalist>
    <datalist id="idol-slugs">
      ${[...idols].map(([slug, label]) => html`<option value="${slug}">${label}</option>`)}
    </datalist>`;
}

// --- Routes ----------------------------------------------------------------------

export function registerAdminSubmissionRoutes(
  app: FastifyInstance,
  notify: () => NotifyDiscordUser | null,
): void {
  app.get<{ Querystring: SubmissionsQuery }>(
    "/admin/submissions",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const view = readView(request.query);
      const where = { status: view.status };
      const [counts, total, requests, index] = await Promise.all([
        prisma.mediaSubmission.groupBy({ by: ["status"], _count: { _all: true } }),
        prisma.mediaSubmission.count({ where }),
        view.status === "PENDING" ? waitingRequests() : Promise.resolve([]),
        // Fresh, so an idol added a moment ago on the Idols page shows up.
        loadIdolIndex({ fresh: true }),
      ]);
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      view.page = Math.min(view.page, pages);
      const rows = await prisma.mediaSubmission.findMany({
        where,
        select: rowSelect,
        // Oldest first while waiting, so nothing sits forever; newest first after.
        orderBy: view.status === "PENDING" ? { createdAt: "asc" } : { reviewedAt: "desc" },
        skip: (view.page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      });
      const countOf = new Map(counts.map((c) => [c.status, c._count._all]));

      const content = html`${datalists(index)}
        <section>
          <h2>Submissions</h2>
          <p class="hint">
            Images and clips viewers sent in with <code>/submit</code> or "Submit to Naevis" on Discord.
            Accepting one moves it into the idol's folder at the rarity you pick; rejecting deletes the file.
            Either way the viewer gets a DM.
          </p>
          <nav class="tabs">
            ${STATUSES.map(
              (s) =>
                html`<a href="${href({ status: s, page: 1 })}" class="${s === view.status ? "active" : ""}"
                  >${titleCase(s)} (${countOf.get(s) ?? 0})</a
                >`,
            )}
          </nav>
          ${
            requests.length > 0
              ? html`<h3>Waiting on idols that aren't in the database</h3>
                  <ul class="requests">
                    ${requests.map(
                      (r) =>
                        html`<li>
                          ${[r.idol, r.act ? `(${r.act})` : null].filter(Boolean).join(" ") || "Unnamed"}:
                          ${r.count} submission${r.count === 1 ? "" : "s"} ·
                          <a href="/admin/idols${r.actSlug ? `?act=${r.actSlug}` : ""}#add-idol">Add</a>
                        </li>`,
                    )}
                  </ul>`
              : ""
          }
        </section>
        ${
          rows.length === 0
            ? html`<section><p>Nothing ${view.status === "PENDING" ? "waiting" : "here"}.</p></section>`
            : html`${pager(view, pages)}
                <div class="media-grid sub-grid">${rows.map((row) => card(row, view, index))}</div>
                ${pager(view, pages)}`
        }`;

      return reply
        .type("text/html")
        .header("Cache-Control", "no-store")
        .send(adminPage(request, "Submissions", "submissions", content, { wide: true }));
    },
  );

  // The staged file, for the review page's preview. Behind the login, since
  // nothing unreviewed is ever served from /media/.
  app.get<{ Params: { id: string } }>(
    "/admin/submissions/:id/file",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const row = await prisma.mediaSubmission.findUnique({
        where: { id: request.params.id },
        select: { status: true, fileName: true, mimeType: true, media: { select: { path: true } } },
      });
      if (row?.status === "ACCEPTED" && row.media) return reply.redirect(mediaUrl(row.media.path));
      if (row?.status !== "PENDING") return reply.code(404).send("Not found.");
      const file = stagedPath(row.fileName);
      const info = await stat(file).catch(() => null);
      if (!info) return reply.code(404).send("The staged file is missing.");
      return reply
        .type(row.mimeType)
        .header("Content-Length", info.size)
        .header("Cache-Control", "private, max-age=3600")
        .header("X-Content-Type-Options", "nosniff")
        .send(createReadStream(file));
    },
  );

  app.post<{ Params: { id: string }; Body: Record<string, string | undefined> }>(
    "/admin/submissions/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const body = request.body;
      const view = readView({ status: body.f_status, page: body.f_page });
      const back = (flash: Flash) => redirectTo("/admin/submissions", flash, viewQuery(view));

      let result;
      if (body.action === "accept") {
        const act = body.act?.trim() ?? "";
        const idol = body.idol?.trim() ?? "";
        const rarity: Rarity = isRarity(body.rarity) ? body.rarity : "COMMON";
        if (!act || !idol) return reply.redirect(back({ err: "Fill in the act and idol before accepting." }));
        result = await acceptSubmission(request.params.id, act, idol, rarity);
      } else if (body.action === "reject") {
        result = await rejectSubmission(request.params.id, body.reason?.trim() || null);
      } else {
        return reply.redirect(back({ err: "Choose Accept or Reject." }));
      }
      if (!result.ok) return reply.redirect(back({ err: result.problem }));

      const sender = notify();
      const message = notification(result.submission);
      if (sender && result.submission.user.platform === "DISCORD") {
        sender(result.submission.user.externalId, message).catch((err: unknown) => {
          logger.warn({ err }, "Couldn't DM a submitter about their review");
        });
      }
      const done =
        result.submission.status === "ACCEPTED"
          ? `Accepted ${result.submission.label ?? result.submission.originalName}.`
          : `Rejected ${result.submission.originalName}.`;
      return reply.redirect(back({ msg: done }));
    },
  );
}

function notification(s: ReviewedSubmission): string {
  const file = `\`${s.originalName.replace(/`/g, "'")}\``;
  if (s.status === "ACCEPTED") {
    const tier = s.rarity ? ` as ${"★".repeat(rarityInfo(s.rarity).stars)} ${titleCase(s.rarity)}` : "";
    return `Your submission ${file}${s.label ? ` of **${s.label}**` : ""} was accepted into the bias pull${tier}. Thank you!`;
  }
  return `Your submission ${file} wasn't accepted for the bias pull.${s.rejectReason ? ` Reason: ${s.rejectReason}` : ""}`;
}
