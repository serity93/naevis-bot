import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ActKind, Gender } from "@prisma/client";
import { prisma } from "../db/client.js";
import { logger } from "../logger.js";
import { GIFS_FOLDER } from "../core/idols/mediaService.js";
import { exportIdolData } from "../core/idols/exportData.js";
import {
  addAct,
  addIdol,
  addMembership,
  type AddResult,
  type MembershipFields,
} from "../core/idols/idolAdminService.js";
import { requireAdmin } from "./auth.js";
import { html, type SafeHtml } from "./html.js";
import { adminPage, redirectTo, titleCase, type Flash } from "./adminLayout.js";

type FormName = "idol" | "act" | "member";
type FormBody = Record<string, string | string[] | undefined>;

// A form that failed: the page is drawn again with what was typed and why it
// was refused, rather than redirecting and losing a dozen fields.
interface FailedForm {
  form: FormName;
  values: FormBody;
  problems: string[];
}

type IdolsQuery = Flash & { q?: string; act?: string; page?: string };

const ACTS_PER_PAGE = 20;

// The table's search and page, as they appear in the query string. Carried
// through the "Add member" links, so choosing one doesn't lose your place.
interface TableView {
  q: string;
  page: number; // 1-based
}

function viewQuery(view: TableView, page = view.page): Record<string, string> {
  const query: Record<string, string> = {};
  if (view.q) query.q = view.q;
  if (page > 1) query.page = String(page);
  return query;
}

function pager(view: TableView, pages: number): SafeHtml | "" {
  if (pages <= 1) return "";
  const href = (page: number) => redirectTo("/admin/idols", {}, viewQuery(view, page));
  return html`<nav class="pager">
    ${view.page > 1 ? html`<a href="${href(1)}">« First</a> <a href="${href(view.page - 1)}">← Previous</a>` : ""}
    <span>Page ${view.page} of ${pages}</span>
    ${view.page < pages ? html`<a href="${href(view.page + 1)}">Next →</a> <a href="${href(pages)}">Last »</a>` : ""}
  </nav>`;
}

// --- Reading forms -----------------------------------------------------------

function text(body: FormBody, name: string): string | undefined {
  const raw = body[name];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return value ? value : undefined;
}

// "a, b,,c " → ["a", "b", "c"]
function list(body: FormBody, name: string): string[] {
  return [
    ...new Set(
      (text(body, name) ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

function countryCode(body: FormBody, name: string): string | undefined {
  return text(body, name)?.toUpperCase();
}

function membershipFrom(body: FormBody): MembershipFields | null {
  const actSlug = text(body, "act");
  if (!actSlug) return null;
  return { actSlug, joinDate: text(body, "joinDate"), leaveDate: text(body, "leaveDate") };
}

// --- Page --------------------------------------------------------------------

async function loadPageData() {
  const [acts, idols, countries] = await Promise.all([
    prisma.act.findMany({
      select: {
        slug: true,
        name: true,
        nativeName: true,
        kind: true,
        disbandDate: true,
        parentAct: { select: { name: true } },
        aliases: { select: { alias: true } },
        memberships: {
          select: {
            leaveDate: true,
            idol: { select: { slug: true, stageName: true, aliases: { select: { alias: true } } } },
          },
          orderBy: [{ idol: { stageName: "asc" } }],
        },
      },
      orderBy: { name: "asc" },
    }),
    prisma.idol.findMany({
      select: {
        slug: true,
        stageName: true,
        memberships: { select: { act: { select: { name: true } } } },
      },
      orderBy: { stageName: "asc" },
    }),
    prisma.country.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return { acts, idols, countries };
}

type PageData = Awaited<ReturnType<typeof loadPageData>>;
type ActRow = PageData["acts"][number];

function matches(act: ActRow, q: string): boolean {
  const needle = q.toLowerCase();
  const haystack = [
    act.slug,
    act.name,
    act.nativeName ?? "",
    ...act.aliases.map((a) => a.alias),
    ...act.memberships.flatMap((m) => [m.idol.slug, m.idol.stageName, ...m.idol.aliases.map((a) => a.alias)]),
  ];
  return haystack.some((s) => s.toLowerCase().includes(needle));
}

function actRow(act: ActRow, view: TableView): SafeHtml {
  const addMember = redirectTo("/admin/idols", {}, { ...viewQuery(view), act: act.slug });
  const current = act.memberships.filter((m) => m.leaveDate === null);
  const former = act.memberships.filter((m) => m.leaveDate !== null);
  const member = (m: ActRow["memberships"][number]) =>
    html`<span class="member" title="${m.idol.slug}">${m.idol.stageName}</span>`;
  return html`<tr>
    <td>
      <strong>${act.name}</strong> ${act.nativeName ? html`<span class="hint">${act.nativeName}</span>` : ""}
      <div class="hint">
        <code>${act.slug}</code> · ${act.kind === ActKind.SOLO ? "Solo" : "Group"}
        ${act.parentAct ? html` · sub-unit of ${act.parentAct.name}` : ""}
        ${act.disbandDate ? " · disbanded" : ""}
      </div>
    </td>
    <td>
      ${
        current.length === 0
          ? html`<span class="hint">No current members</span>`
          : html`<div class="members">${current.map(member)}</div>`
      }
      ${former.length > 0 ? html`<div class="members hint">Former: ${former.map(member)}</div>` : ""}
    </td>
    <td><a href="${addMember}#add-member">Add member</a></td>
  </tr>`;
}

function datalists(data: PageData): SafeHtml {
  return html`<datalist id="act-slugs">
      ${data.acts.map((a) => html`<option value="${a.slug}">${a.name}</option>`)}
    </datalist>
    <datalist id="group-slugs">
      ${data.acts
        .filter((a) => a.kind === ActKind.GROUP)
        .map((a) => html`<option value="${a.slug}">${a.name}</option>`)}
    </datalist>
    <datalist id="idol-slugs">
      ${data.idols.map((i) => {
        const where = i.memberships.map((m) => m.act.name).join(", ");
        return html`<option value="${i.slug}">${i.stageName}${where ? ` (${where})` : ""}</option>`;
      })}
    </datalist>
    <datalist id="countries">
      ${data.countries.map((c) => html`<option value="${c.code}">${c.name}</option>`)}
    </datalist>`;
}

// One labelled input. Values come back from a failed post, so the form keeps
// what was typed.
function input(
  values: FormBody,
  name: string,
  label: string,
  options: { required?: boolean; type?: string; list?: string; placeholder?: string; hint?: string } = {},
): SafeHtml {
  const value = text(values, name) ?? "";
  return html`<label>
    ${label}${options.required ? " *" : ""}
    <input
      name="${name}"
      type="${options.type ?? "text"}"
      value="${value}"
      ${options.required ? html`required` : ""}
      ${options.list ? html`list="${options.list}"` : ""}
      ${options.placeholder ? html`placeholder="${options.placeholder}"` : ""}
    />
    ${options.hint ? html`<span class="hint">${options.hint}</span>` : ""}
  </label>`;
}

// A required choice. With nothing chosen yet it shows "Choose…" rather than
// the first option, so a default is never saved by accident.
function select(values: FormBody, name: string, label: string, choices: string[]): SafeHtml {
  const value = text(values, name);
  return html`<label>
    ${label} *
    <select name="${name}" required>
      <option value="" disabled ${value ? "" : html`selected`}>Choose…</option>
      ${choices.map((c) => html`<option value="${c}" ${c === value ? html`selected` : ""}>${titleCase(c)}</option>`)}
    </select>
  </label>`;
}

function problemList(failed: FailedForm | null, form: FormName): SafeHtml | "" {
  if (failed?.form !== form) return "";
  return html`<div class="flash bad">
    <p>Not saved:</p>
    <ul>
      ${failed.problems.map((p) => html`<li>${p}</li>`)}
    </ul>
  </div>`;
}

function valuesFor(failed: FailedForm | null, form: FormName, defaults: FormBody): FormBody {
  return failed?.form === form ? failed.values : defaults;
}

function idolForm(failed: FailedForm | null, actSlug: string): SafeHtml {
  const v = valuesFor(failed, "idol", { act: actSlug });
  return html`<section id="add-idol">
    <h2>Add an idol</h2>
    ${problemList(failed, "idol")}
    <form method="post" action="/admin/idols/idol">
      <div class="form-grid">
        ${input(v, "stageName", "Stage name", { required: true })}
        ${input(v, "nativeStageName", "Native stage name", { placeholder: "e.g. 노바" })}
        ${input(v, "givenName", "Given name", { required: true })} ${input(v, "familyName", "Family name")}
        ${input(v, "nativeGivenName", "Native given name")}
        ${input(v, "nativeFamilyName", "Native family name")}
        ${input(v, "birthDate", "Birth date", { type: "date" })} ${input(v, "birthCity", "Birth city")}
        ${input(v, "birthCountry", "Birth country", { list: "countries", placeholder: "KR" })}
        ${input(v, "nationalities", "Nationalities", { placeholder: "KR, US" })}
        ${select(v, "gender", "Gender", Object.values(Gender))}
        ${input(v, "aliases", "Aliases", { placeholder: "Comma-separated" })}
        ${input(v, "slug", "Slug", {
          hint: "Blank for stage name and birth year, like nova-2001. Permanent once saved.",
        })}
      </div>
      <h3>In an act (optional)</h3>
      <div class="form-grid">
        ${input(v, "act", "Act", { list: "act-slugs", placeholder: "Act slug" })}
        ${input(v, "joinDate", "Joined", { type: "date", hint: "Founding members: the debut date." })}
        ${input(v, "leaveDate", "Left", { type: "date" })}
      </div>
      <div class="form-actions row"><button type="submit">Add idol</button></div>
    </form>
  </section>`;
}

function actForm(failed: FailedForm | null): SafeHtml {
  const v = valuesFor(failed, "act", { kind: ActKind.GROUP });
  return html`<section id="add-act">
    <h2>Add an act</h2>
    <p class="hint">
      A group, a sub-unit (a group with a parent), or one idol's solo career. Add a group's members
      afterwards, with the idol form or "Add an idol to an act".
    </p>
    ${problemList(failed, "act")}
    <form method="post" action="/admin/idols/act">
      <div class="form-grid">
        ${select(v, "kind", "Kind", Object.values(ActKind))} ${input(v, "name", "Name", { required: true })}
        ${input(v, "nativeName", "Native name")} ${input(v, "debutDate", "Debut", { type: "date" })}
        ${input(v, "disbandDate", "Disbanded", { type: "date" })}
        ${input(v, "parent", "Parent group", { list: "group-slugs", hint: "Sub-units only." })}
        ${input(v, "soloist", "Soloist", { list: "idol-slugs", hint: "Solo acts only: the idol's slug." })}
        ${input(v, "aliases", "Aliases", { placeholder: "Comma-separated" })}
        ${input(v, "deezerArtistId", "Deezer artist ID", {
          hint: "For song games: the number in the act's deezer.com/artist/ address.",
        })}
        ${input(v, "slug", "Slug", { hint: "Blank to make one from the name. Permanent once saved." })}
      </div>
      <div class="form-actions row"><button type="submit">Add act</button></div>
    </form>
  </section>`;
}

function memberForm(failed: FailedForm | null, actSlug: string): SafeHtml {
  const v = valuesFor(failed, "member", { act: actSlug });
  return html`<section id="add-member">
    <h2>Add an idol to an act</h2>
    <p class="hint">For an idol who's already here: a new group, a sub-unit, or rejoining after leaving.</p>
    ${problemList(failed, "member")}
    <form method="post" action="/admin/idols/member">
      <div class="form-grid">
        ${input(v, "idol", "Idol", { required: true, list: "idol-slugs", placeholder: "Idol slug" })}
        ${input(v, "act", "Act", { required: true, list: "act-slugs", placeholder: "Act slug" })}
        ${input(v, "joinDate", "Joined", { type: "date" })} ${input(v, "leaveDate", "Left", { type: "date" })}
      </div>
      <div class="form-actions row"><button type="submit">Add to act</button></div>
    </form>
  </section>`;
}

async function renderPage(
  request: FastifyRequest,
  reply: FastifyReply,
  query: IdolsQuery,
  failed: FailedForm | null = null,
) {
  const data = await loadPageData();
  const q = query.q?.trim() ?? "";
  const found = q ? data.acts.filter((a) => matches(a, q)) : data.acts;
  const pages = Math.max(1, Math.ceil(found.length / ACTS_PER_PAGE));
  const requested = Number(query.page);
  // Past the end (a search that now finds less) lands on the last page.
  const page = Number.isInteger(requested) && requested > 1 ? Math.min(requested, pages) : 1;
  const view: TableView = { q, page };
  const first = (page - 1) * ACTS_PER_PAGE;
  const shown = found.slice(first, first + ACTS_PER_PAGE);
  const orphans = data.idols.filter((i) => i.memberships.length === 0);
  const actSlug = query.act ?? "";

  const content = html`${datalists(data)}
    <section>
      <h2>Idols and acts</h2>
      <p class="hint">
        ${data.idols.length} idols in ${data.acts.length} acts. Images go in
        <code>media/${GIFS_FOLDER}/&lt;act slug&gt;/&lt;idol slug&gt;/</code>.
      </p>
      <form method="get" action="/admin/idols" class="row filters">
        <label>
          Search
          <input name="q" value="${q}" placeholder="Name, slug or alias" />
        </label>
        <button type="submit">Search</button>
        ${q ? html`<a href="/admin/idols">Clear</a>` : ""}
      </form>
      ${
        orphans.length > 0
          ? html`<p class="bad">
              Not in any act, so they can't be pulled: ${orphans.map((i) => i.stageName).join(", ")}
            </p>`
          : ""
      }
      ${
        shown.length === 0
          ? html`<p>Nothing matches.</p>`
          : html`<p class="hint">
                ${q ? `${found.length} found. ` : ""}Showing ${first + 1}–${first + shown.length} of
                ${found.length}.
              </p>
              ${pager(view, pages)}
              <table class="acts">
                <tbody>
                  ${shown.map((act) => actRow(act, view))}
                </tbody>
              </table>
              ${pager(view, pages)}`
      }
    </section>

    ${idolForm(failed, actSlug)} ${actForm(failed)} ${memberForm(failed, actSlug)}

    <section>
      <h2>Export</h2>
      <p>
        What's added here goes into the database only. To bring your data file up to date, keeping its notes,
        run <code>npm run idols:merge -- &lt;file&gt;</code> before you next edit and import it.
      </p>
      <p class="hint">
        The download is a fresh export of everything stored, in the import file's format. It has no
        <code>notes</code>, since those aren't stored, so use it for a backup rather than to replace a file
        you keep.
      </p>
      <a class="button" href="/admin/idols/export" download>Download idols.json</a>
    </section>`;

  return reply
    .code(failed ? 400 : 200)
    .type("text/html")
    .header("Cache-Control", "no-store")
    .send(adminPage(request, "Idols", "idols", content, { wide: true }));
}

// --- Routes ------------------------------------------------------------------

async function finish(
  request: FastifyRequest<{ Body: FormBody }>,
  reply: FastifyReply,
  form: FormName,
  result: AddResult,
  success: string,
) {
  if (!result.ok) {
    return renderPage(request, reply, {}, { form, values: request.body, problems: result.problems });
  }
  const msg = [success, ...result.warnings.map((w) => `Note: ${w}.`)].join(" ");
  return reply.redirect(redirectTo("/admin/idols", { msg }, { q: result.slug }));
}

export function registerAdminIdolRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: IdolsQuery }>("/admin/idols", { preHandler: requireAdmin }, (request, reply) =>
    renderPage(request, reply, request.query),
  );

  app.post<{ Body: FormBody }>("/admin/idols/idol", { preHandler: requireAdmin }, async (request, reply) => {
    const body = request.body;
    const membership = membershipFrom(body);
    const result = await addIdol(
      prisma,
      {
        slug: text(body, "slug"),
        stageName: text(body, "stageName") ?? "",
        nativeStageName: text(body, "nativeStageName"),
        givenName: text(body, "givenName") ?? "",
        familyName: text(body, "familyName"),
        nativeGivenName: text(body, "nativeGivenName"),
        nativeFamilyName: text(body, "nativeFamilyName"),
        birthDate: text(body, "birthDate"),
        birthCity: text(body, "birthCity"),
        birthCountry: countryCode(body, "birthCountry"),
        gender: text(body, "gender") ?? "",
        nationalities: list(body, "nationalities").map((c) => c.toUpperCase()),
        aliases: list(body, "aliases"),
      },
      membership,
    );
    const where = result.ok && membership ? `${GIFS_FOLDER}/${membership.actSlug}/${result.slug}/` : null;
    const added = `Added ${text(body, "stageName")} as ${result.ok ? result.slug : ""}.`;
    return finish(
      request,
      reply,
      "idol",
      result,
      where ? `${added} Their images go in media/${where}.` : added,
    );
  });

  app.post<{ Body: FormBody }>("/admin/idols/act", { preHandler: requireAdmin }, async (request, reply) => {
    const body = request.body;
    const kind = text(body, "kind") ?? "";
    const result = await addAct(prisma, {
      slug: text(body, "slug"),
      kind,
      name: text(body, "name") ?? "",
      nativeName: text(body, "nativeName"),
      debutDate: text(body, "debutDate"),
      disbandDate: text(body, "disbandDate"),
      parent: text(body, "parent"),
      // Anything but a number becomes NaN, which the import turns down.
      deezerArtistId: text(body, "deezerArtistId") ? Number(text(body, "deezerArtistId")) : undefined,
      aliases: list(body, "aliases"),
      // Only a solo act has a soloist; a stray value on a group is ignored.
      soloist: kind === ActKind.SOLO ? text(body, "soloist") : undefined,
    });
    return finish(
      request,
      reply,
      "act",
      result,
      `Added ${text(body, "name")} as ${result.ok ? result.slug : ""}.`,
    );
  });

  app.post<{ Body: FormBody }>(
    "/admin/idols/member",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const body = request.body;
      const idolSlug = text(body, "idol") ?? "";
      const membership = membershipFrom(body);
      if (!membership) {
        return renderPage(request, reply, {}, { form: "member", values: body, problems: ["Pick an act."] });
      }
      const result = await addMembership(prisma, idolSlug, membership);
      return finish(
        request,
        reply,
        "member",
        result,
        `Added ${idolSlug} to ${membership.actSlug}. Their images go in media/${GIFS_FOLDER}/${membership.actSlug}/${idolSlug}/.`,
      );
    },
  );

  app.get("/admin/idols/export", { preHandler: requireAdmin }, async (_request, reply) => {
    try {
      const file = await exportIdolData(prisma);
      const day = new Date().toISOString().slice(0, 10);
      return reply
        .type("application/json")
        .header("Cache-Control", "no-store")
        .header("Content-Disposition", `attachment; filename="idols-${day}.json"`)
        .send(`${JSON.stringify(file, null, 2)}\n`);
    } catch (err) {
      logger.error({ err }, "Idol export failed");
      return reply.redirect(redirectTo("/admin/idols", { err: "Export failed, see the bot's logs." }));
    }
  });
}
