import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db/client.js";
import { logger } from "../logger.js";
import { DISPLAY_NAME_MAX, parseDisplayName } from "../core/idols/displayName.js";
import { deleteMedia, mediaUrl } from "../core/idols/mediaService.js";
import { isRarity, RARITIES, type Rarity } from "../core/idols/rarity.js";
import { requireAdmin } from "./auth.js";
import { html, type SafeHtml } from "./html.js";
import { adminPage, rarityBadge, rarityOptions, redirectTo, titleCase, type Flash } from "./adminLayout.js";

const PAGE_SIZE = 60;

// The page's filters, as they appear in its query string and are carried
// through the bulk form, so applying it lands back on the same view.
interface MediaFilters {
  act: string; // act slug, "" for every act
  idol: string; // idol slug, "" for every idol
  rarity: Rarity | null;
  disabled: boolean; // include files whose file has gone from the folder
  page: number; // 1-based
}

type MediaQuery = Flash & { act?: string; idol?: string; rarity?: string; disabled?: string; page?: string };

function readFilters(query: MediaQuery): MediaFilters {
  const page = Number(query.page);
  return {
    act: typeof query.act === "string" ? query.act : "",
    idol: typeof query.idol === "string" ? query.idol : "",
    rarity: isRarity(query.rarity) ? query.rarity : null,
    disabled: query.disabled === "1",
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

function filterQuery(filters: MediaFilters, page = filters.page): Record<string, string> {
  const query: Record<string, string> = {};
  if (filters.act) query.act = filters.act;
  if (filters.idol) query.idol = filters.idol;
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
    ...(filters.idol ? { idol: { slug: filters.idol } } : {}),
    ...(filters.rarity ? { rarity: filters.rarity } : {}),
    ...(filters.disabled ? {} : { enabled: true }),
  };
}

interface FilterOption {
  slug: string;
  label: string;
  files: number;
}

// The act and idol filters' choices: those with at least one file, with how
// many. Picking an act narrows the idols to the ones with files in that act.
async function filterOptions(
  filters: MediaFilters,
): Promise<{ acts: FilterOption[]; idols: FilterOption[] }> {
  const counts = await prisma.idolMedia.groupBy({
    by: ["actId", "idolId"],
    where: filters.disabled ? {} : { enabled: true },
    _count: { _all: true },
  });
  const [actRows, idolRows] = await Promise.all([
    prisma.act.findMany({
      where: { id: { in: counts.map((c) => c.actId) } },
      select: { id: true, slug: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.idol.findMany({
      where: { id: { in: counts.map((c) => c.idolId) } },
      select: { id: true, slug: true, stageName: true },
      orderBy: [{ stageName: "asc" }, { slug: "asc" }],
    }),
  ]);
  const files = (rows: typeof counts) => rows.reduce((sum, c) => sum + c._count._all, 0);

  const acts = actRows.map((a) => ({
    slug: a.slug,
    label: a.name,
    files: files(counts.filter((c) => c.actId === a.id)),
  }));

  const selectedAct = actRows.find((a) => a.slug === filters.act);
  const inScope = selectedAct ? counts.filter((c) => c.actId === selectedAct.id) : counts;
  const idolsInScope = idolRows
    .map((idol) => ({ idol, rows: inScope.filter((c) => c.idolId === idol.id) }))
    .filter(({ rows }) => rows.length > 0);
  const sameName = new Map<string, number>();
  for (const { idol } of idolsInScope) {
    const key = idol.stageName.toLowerCase();
    sameName.set(key, (sameName.get(key) ?? 0) + 1);
  }
  const actName = new Map(actRows.map((a) => [a.id, a.name]));
  const idols = idolsInScope.map(({ idol, rows }) => ({
    slug: idol.slug,
    // Stage names repeat between idols, so those say which acts they're in.
    label:
      sameName.get(idol.stageName.toLowerCase())! > 1
        ? `${idol.stageName}, ${rows.map((c) => actName.get(c.actId)).join(" / ")}`
        : idol.stageName,
    files: files(rows),
  }));
  return { acts, idols };
}

interface MediaRow {
  id: string;
  path: string;
  mimeType: string;
  enabled: boolean;
  rarity: Rarity;
  displayName: string | null;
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

// public/admin-media.js saves the rarity and display name from here, deletes the
// file after asking, and finds the parts it needs by their classes.
function mediaCard(row: MediaRow): SafeHtml {
  const who = row.act.kind === "SOLO" ? row.act.name : `${row.act.name} ${row.idol.stageName}`;
  const file = path.posix.basename(row.path);
  return html`<figure
    class="media-card rarity-${row.rarity.toLowerCase()}${row.enabled ? "" : " disabled"}"
    data-id="${row.id}"
    data-rarity="${row.rarity}"
    data-who="${who}"
    data-file="${file}"
  >
    <div class="thumb">${thumbnail(row)}</div>
    <figcaption>
      <strong class="shown-name" title="${who}">${row.displayName ?? who}</strong>
      <span class="hint" title="${row.path}">${file}</span>
      ${row.enabled ? "" : html`<span class="bad">File gone, not pullable</span>`}
      <select class="rarity-pick" autocomplete="off" aria-label="Rarity of ${file}">
        ${rarityOptions(row.rarity)}
      </select>
      <form class="name-form">
        <input
          name="displayName"
          value="${row.displayName ?? ""}"
          maxlength="${DISPLAY_NAME_MAX}"
          placeholder="Display name"
          autocomplete="off"
          aria-label="Display name of ${file}"
        />
        <button type="submit" disabled>Save</button>
      </form>
      <div class="card-foot">
        <span class="save-status" role="status"></span>
        <button type="button" class="link delete" aria-label="Delete ${file}">Delete</button>
      </div>
    </figcaption>
  </figure>`;
}

function filterSelect(name: string, every: string, options: FilterOption[], selected: string): SafeHtml {
  return html`<select name="${name}">
    <option value="">${every}</option>
    ${options.map(
      (o) =>
        html`<option value="${o.slug}" ${o.slug === selected ? html`selected` : ""}>
          ${o.label} (${o.files})
        </option>`,
    )}
  </select>`;
}

// Submitted by admin-media.js as soon as a filter changes, so it has no button.
function filterForm(filters: MediaFilters, acts: FilterOption[], idols: FilterOption[]): SafeHtml {
  const active = filters.act || filters.idol || filters.rarity || filters.disabled;
  return html`<form
    method="get"
    action="/admin/media"
    id="media-filters"
    class="row filters"
    autocomplete="off"
  >
    <label> Act ${filterSelect("act", "Every act", acts, filters.act)} </label>
    <label> Idol ${filterSelect("idol", "Every idol", idols, filters.idol)} </label>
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
    ${active ? html`<a href="/admin/media" class="button secondary">Reset filters</a>` : ""}
  </form>`;
}

function pager(filters: MediaFilters, total: number): SafeHtml {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages === 1) return html``;
  const page = Math.min(filters.page, pages);
  return html`<nav class="pager">
    ${page > 1 ? html`<a href="${mediaHref(filters, page - 1)}">← Previous</a>` : ""}
    <span>Page ${page} of ${pages}</span>
    ${page < pages ? html`<a href="${mediaHref(filters, page + 1)}" data-next>Next →</a>` : ""}
  </nav>`;
}

export function registerAdminMediaRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: MediaQuery }>(
    "/admin/media",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const filters = readFilters(request.query);
      const { acts, idols } = await filterOptions(filters);
      // Changing the act can leave an idol picked who isn't in it. Dropping a
      // choice that's no longer on offer keeps the pickers and the grid in step.
      if (!acts.some((a) => a.slug === filters.act)) filters.act = "";
      if (!idols.some((i) => i.slug === filters.idol)) filters.idol = "";
      const where = whereFor(filters);
      const [total, tierCounts] = await Promise.all([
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
          displayName: true,
          idol: { select: { stageName: true } },
          act: { select: { name: true, kind: true } },
        },
      });
      const perTier = new Map(tierCounts.map((t) => [t.rarity, t._count._all]));
      const shownFilters = { ...filters, page };

      const content = html`<section>
          <h2>Media</h2>
          <p class="hint">
            New gifs start as Common, and a rarity is saved as soon as you pick it. A display name is shown
            instead of the act and idol everywhere the gif is: the overlay, chat, games and here. Both are
            kept by file path, so renaming or moving a file resets them.
          </p>
          ${filterForm(filters, acts, idols)}
          <p class="tiers">
            ${total} shown:
            ${RARITIES.map((r) => html`<span>${rarityBadge(r.key)} <span data-count="${r.key}">${perTier.get(r.key) ?? 0}</span></span>`)}
          </p>
        </section>

        ${
          rows.length === 0
            ? html`<section>
                <p>No gifs match. Add files under <code>media/gifs/</code> and sync.</p>
              </section>`
            : html`<form method="post" action="/admin/media/rarity" class="toolbar row">
                  ${Object.entries(filterQuery(shownFilters)).map(
                    ([name, value]) => html`<input type="hidden" name="f_${name}" value="${value}" />`,
                  )}
                  ${rows.map((r) => html`<input type="hidden" name="id" value="${r.id}" />`)}
                  <span class="spacer"></span>
                  <label class="inline">
                    Set all ${rows.length} on this page to
                    <select name="bulk">
                      ${rarityOptions(null)}
                    </select>
                  </label>
                  <button
                    type="submit"
                    class="secondary"
                    onclick="return confirm('Set every gif on this page to that rarity?')"
                  >
                    Apply
                  </button>
                </form>
                ${pager(shownFilters, total)}
                <div class="media-grid">${rows.map(mediaCard)}</div>
                ${pager(shownFilters, total)}`
        }
        <script src="/static/admin-media.js"></script>`;

      return reply
        .type("text/html")
        .header("Cache-Control", "no-store")
        .send(adminPage(request, "Media", "media", content, { wide: true }));
    },
  );

  // Saves one card's rarity or display name, whichever was sent, and answers
  // with what's now stored. Called by admin-media.js.
  app.post<{ Params: { id: string }; Body: { rarity?: unknown; displayName?: unknown } | null }>(
    "/admin/media/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { rarity, displayName } = request.body ?? {};
      const data: Prisma.IdolMediaUpdateManyMutationInput = {};
      if (rarity !== undefined) {
        if (!isRarity(rarity)) return reply.code(400).send({ error: "Pick a rarity." });
        data.rarity = rarity;
      }
      if (displayName !== undefined) {
        if (typeof displayName !== "string") return reply.code(400).send({ error: "Not a name." });
        const parsed = parseDisplayName(displayName);
        if (!parsed.ok) return reply.code(400).send({ error: parsed.problem });
        data.displayName = parsed.value;
      }
      if (Object.keys(data).length === 0) return reply.code(400).send({ error: "Nothing to save." });

      const { id } = request.params;
      await prisma.idolMedia.updateMany({ where: { id }, data });
      const saved = await prisma.idolMedia.findUnique({
        where: { id },
        select: { rarity: true, displayName: true },
      });
      if (!saved) return reply.code(404).send({ error: "That file is no longer in the database." });
      return reply.send(saved);
    },
  );

  // Deletes one file for good. admin-media.js asks for confirmation first.
  app.post<{ Params: { id: string } }>(
    "/admin/media/:id/delete",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { id } = request.params;
      try {
        if (!(await deleteMedia(id))) {
          return reply.code(404).send({ error: "That file is no longer in the database." });
        }
      } catch (err) {
        logger.error({ err, id }, "Failed to delete a media file");
        return reply.code(500).send({ error: "Couldn't delete it, see the bot's logs." });
      }
      logger.info({ id, by: request.admin!.login }, "Deleted a media file");
      return reply.send({ deleted: true });
    },
  );

  // Gives every card on the page the same rarity.
  app.post<{ Body: Record<string, unknown> }>(
    "/admin/media/rarity",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const body = request.body;
      const field = (name: string) => (typeof body[name] === "string" ? body[name] : undefined);
      const filters = readFilters({
        act: field("f_act"),
        idol: field("f_idol"),
        rarity: field("f_rarity"),
        disabled: field("f_disabled"),
        page: field("f_page"),
      });
      const backTo = (flash: Flash) => redirectTo("/admin/media", flash, filterQuery(filters));

      const rarity = body.bulk;
      if (!isRarity(rarity)) return reply.redirect(backTo({ err: "Pick a rarity." }));
      // One hidden field per card, which parses to a bare string when there's
      // only one.
      const ids = [body.id].flat().filter((id): id is string => typeof id === "string");
      const { count } = await prisma.idolMedia.updateMany({
        where: { id: { in: ids }, rarity: { not: rarity } },
        data: { rarity },
      });

      // Filtering by a rarity and then changing it moves files off the
      // current view. Landing on the same page number could skip some, so a
      // filtered change goes back to the first page.
      if (filters.rarity && count > 0) filters.page = 1;
      return reply.redirect(
        backTo({
          msg: count === 0 ? "No changes to save." : `Updated ${count} gif(s) to ${titleCase(rarity)}.`,
        }),
      );
    },
  );
}
