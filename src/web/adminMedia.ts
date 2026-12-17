import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db/client.js";
import { mediaUrl } from "../core/idols/mediaService.js";
import { isRarity, RARITIES, type Rarity } from "../core/idols/rarity.js";
import { requireAdmin } from "./auth.js";
import { html, type SafeHtml } from "./html.js";
import { adminPage, rarityBadge, rarityOptions, redirectTo, titleCase, type Flash } from "./adminLayout.js";

const PAGE_SIZE = 60;

// The page's filters, as they appear in its query string and are carried
// through the save form, so saving lands back on the same view.
interface MediaFilters {
  act: string; // act slug, "" for every act
  rarity: Rarity | null;
  disabled: boolean; // include files whose file has gone from the folder
  page: number; // 1-based
}

type MediaQuery = Flash & { act?: string; rarity?: string; disabled?: string; page?: string };

function readFilters(query: MediaQuery): MediaFilters {
  const page = Number(query.page);
  return {
    act: typeof query.act === "string" ? query.act : "",
    rarity: isRarity(query.rarity) ? query.rarity : null,
    disabled: query.disabled === "1",
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

function filterQuery(filters: MediaFilters, page = filters.page): Record<string, string> {
  const query: Record<string, string> = {};
  if (filters.act) query.act = filters.act;
  if (filters.rarity) query.rarity = filters.rarity;
  if (filters.disabled) query.disabled = "1";
  if (page > 1) query.page = String(page);
  return query;
}

function mediaHref(filters: MediaFilters, page: number): string {
  return redirectTo("/admin/media", {}, filterQuery(filters, page));
}

function whereFor(filters: MediaFilters): Prisma.IdolMediaWhereInput {
  return {
    ...(filters.act ? { act: { slug: filters.act } } : {}),
    ...(filters.rarity ? { rarity: filters.rarity } : {}),
    ...(filters.disabled ? {} : { enabled: true }),
  };
}

// Acts that have at least one file, with how many, for the act filter.
async function actsWithMedia(includeDisabled: boolean) {
  const counts = await prisma.idolMedia.groupBy({
    by: ["actId"],
    where: includeDisabled ? {} : { enabled: true },
    _count: { _all: true },
  });
  const acts = await prisma.act.findMany({
    where: { id: { in: counts.map((c) => c.actId) } },
    select: { id: true, slug: true, name: true },
    orderBy: { name: "asc" },
  });
  const countById = new Map(counts.map((c) => [c.actId, c._count._all]));
  return acts.map((a) => ({ slug: a.slug, name: a.name, files: countById.get(a.id) ?? 0 }));
}

interface MediaRow {
  id: string;
  path: string;
  mimeType: string;
  enabled: boolean;
  rarity: Rarity;
  idol: { stageName: string };
  act: { name: string; kind: "GROUP" | "SOLO" };
}

function thumbnail(row: MediaRow): SafeHtml {
  const src = mediaUrl(row.path);
  if (row.mimeType.startsWith("video/")) {
    // Plays on hover, so a page of clips doesn't all run at once.
    return html`<video
      src="${src}"
      muted
      loop
      playsinline
      preload="metadata"
      onmouseenter="this.play()"
      onmouseleave="this.pause()"
    ></video>`;
  }
  return html`<img src="${src}" alt="" loading="lazy" />`;
}

function mediaCard(row: MediaRow): SafeHtml {
  const who = row.act.kind === "SOLO" ? row.act.name : `${row.act.name} ${row.idol.stageName}`;
  return html`<figure class="media-card rarity-${row.rarity.toLowerCase()}${row.enabled ? "" : " disabled"}">
    <div class="thumb">${thumbnail(row)}</div>
    <figcaption>
      <strong>${who}</strong>
      <span class="hint" title="${row.path}">${path.posix.basename(row.path)}</span>
      ${row.enabled ? "" : html`<span class="bad">File gone, not pullable</span>`}
      <select name="r_${row.id}" aria-label="Rarity of ${path.posix.basename(row.path)}">
        ${rarityOptions(row.rarity)}
      </select>
    </figcaption>
  </figure>`;
}

function filterForm(filters: MediaFilters, acts: { slug: string; name: string; files: number }[]): SafeHtml {
  return html`<form method="get" action="/admin/media" class="row filters">
    <label>
      Act
      <select name="act">
        <option value="">Every act</option>
        ${acts.map(
          (a) =>
            html`<option value="${a.slug}" ${a.slug === filters.act ? html`selected` : ""}>
              ${a.name} (${a.files})
            </option>`,
        )}
      </select>
    </label>
    <label>
      Rarity
      <select name="rarity">
        <option value="">Any</option>
        ${rarityOptions(filters.rarity)}
      </select>
    </label>
    <label class="check">
      <input type="checkbox" name="disabled" value="1" ${filters.disabled ? html`checked` : ""} />
      Include missing files
    </label>
    <button type="submit">Filter</button>
  </form>`;
}

function pager(filters: MediaFilters, total: number): SafeHtml {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages === 1) return html``;
  const page = Math.min(filters.page, pages);
  return html`<nav class="pager">
    ${page > 1 ? html`<a href="${mediaHref(filters, page - 1)}">← Previous</a>` : ""}
    <span>Page ${page} of ${pages}</span>
    ${page < pages ? html`<a href="${mediaHref(filters, page + 1)}">Next →</a>` : ""}
  </nav>`;
}

export function registerAdminMediaRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: MediaQuery }>(
    "/admin/media",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const filters = readFilters(request.query);
      const where = whereFor(filters);
      const [acts, total, tierCounts] = await Promise.all([
        actsWithMedia(filters.disabled),
        prisma.idolMedia.count({ where }),
        prisma.idolMedia.groupBy({ by: ["rarity"], where, _count: { _all: true } }),
      ]);
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const page = Math.min(filters.page, pages);
      const rows: MediaRow[] = await prisma.idolMedia.findMany({
        where,
        orderBy: [{ act: { name: "asc" } }, { idol: { stageName: "asc" } }, { path: "asc" }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true,
          path: true,
          mimeType: true,
          enabled: true,
          rarity: true,
          idol: { select: { stageName: true } },
          act: { select: { name: true, kind: true } },
        },
      });
      const perTier = new Map(tierCounts.map((t) => [t.rarity, t._count._all]));
      const shownFilters = { ...filters, page };

      const content = html`<section>
          <h2>Media rarities</h2>
          <p class="hint">
            New gifs start as Common. Rarity is kept by file path, so renaming or moving a file resets it to
            Common.
          </p>
          ${filterForm(filters, acts)}
          <p class="tiers">
            ${total} shown:
            ${RARITIES.map((r) => html`<span>${rarityBadge(r.key)} ${perTier.get(r.key) ?? 0}</span>`)}
          </p>
        </section>

        ${
        rows.length === 0
          ? html`<section>
              <p>No gifs match. Add files under <code>media/gifs/</code> and sync.</p>
            </section>`
          : html`<form method="post" action="/admin/media/rarity">
              ${Object.entries(filterQuery(shownFilters)).map(
                ([name, value]) => html`<input type="hidden" name="f_${name}" value="${value}" />`,
              )}
              <div class="toolbar row">
                <button type="submit" name="action" value="save">Save changes</button>
                <span class="spacer"></span>
                <label class="inline">
                  Set all ${rows.length} on this page to
                  <select name="bulk">
                    ${rarityOptions(null)}
                  </select>
                </label>
                <button
                  type="submit"
                  name="action"
                  value="bulk"
                  class="secondary"
                  onclick="return confirm('Set every gif on this page to that rarity?')"
                >
                  Apply
                </button>
              </div>
              ${pager(shownFilters, total)}
              <div class="media-grid">${rows.map(mediaCard)}</div>
              ${pager(shownFilters, total)}
              <div class="toolbar row">
                <button type="submit" name="action" value="save">Save changes</button>
              </div>
            </form>`
      }`;

      return reply
        .type("text/html")
        .header("Cache-Control", "no-store")
        .send(adminPage(request, "Media", "media", content, { wide: true }));
    },
  );

  // Saves the grid. Each card's select is named r_<mediaId>; only rows whose
  // rarity actually changed are written. With action=bulk, every card on the
  // page gets the bulk rarity instead.
  app.post<{ Body: Record<string, unknown> }>(
    "/admin/media/rarity",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const body = request.body;
      const filters = readFilters({
        act: typeof body.f_act === "string" ? body.f_act : undefined,
        rarity: typeof body.f_rarity === "string" ? body.f_rarity : undefined,
        disabled: typeof body.f_disabled === "string" ? body.f_disabled : undefined,
        page: typeof body.f_page === "string" ? body.f_page : undefined,
      });
      const backTo = (flash: Flash) => redirectTo("/admin/media", flash, filterQuery(filters));

      const bulk = body.action === "bulk" ? body.bulk : undefined;
      if (body.action === "bulk" && !isRarity(bulk)) return reply.redirect(backTo({ err: "Pick a rarity." }));

      const wanted = new Map<string, Rarity>();
      for (const [name, value] of Object.entries(body)) {
        if (!name.startsWith("r_")) continue;
        const rarity = isRarity(bulk) ? bulk : value;
        if (isRarity(rarity)) wanted.set(name.slice(2), rarity);
      }
      if (wanted.size === 0) return reply.redirect(backTo({ err: "Nothing to save." }));

      const current = await prisma.idolMedia.findMany({
        where: { id: { in: [...wanted.keys()] } },
        select: { id: true, rarity: true },
      });
      const idsByRarity = new Map<Rarity, string[]>();
      for (const row of current) {
        const next = wanted.get(row.id)!;
        if (next === row.rarity) continue;
        idsByRarity.set(next, [...(idsByRarity.get(next) ?? []), row.id]);
      }
      const changes = [...idsByRarity].map(([rarity, ids]) =>
        prisma.idolMedia.updateMany({ where: { id: { in: ids } }, data: { rarity } }),
      );
      const updated = (await prisma.$transaction(changes)).reduce((sum, r) => sum + r.count, 0);

      // Filtering by a rarity and then changing it moves files off the
      // current view. Landing on the same page number could skip some, so a
      // filtered save goes back to the first page.
      if (filters.rarity && updated > 0) filters.page = 1;
      const what = isRarity(bulk) ? ` to ${titleCase(bulk)}` : "";
      return reply.redirect(
        backTo({ msg: updated === 0 ? "No changes to save." : `Updated ${updated} gif(s)${what}.` }),
      );
    },
  );
}
