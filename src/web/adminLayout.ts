import type { FastifyRequest } from "fastify";
import { RARITIES, rarityInfo, type Rarity } from "../core/idols/rarity.js";
import { html, page, type SafeHtml } from "./html.js";

// A short message carried back in the query string after a form post.
export type Flash = { msg?: string; err?: string };

// Post/redirect/get: every form posts, then lands back on a portal page with
// a short message in the query string, so a refresh never repeats an action.
// extra keeps a page's own query (filters, the page number) across the trip.
export function redirectTo(path: string, flash: Flash, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams(extra);
  if (flash.msg) query.set("msg", flash.msg);
  if (flash.err) query.set("err", flash.err);
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}

const NAV = [
  { key: "dashboard", label: "Dashboard", href: "/admin" },
  { key: "idols", label: "Idols", href: "/admin/idols" },
  { key: "media", label: "Media", href: "/admin/media" },
  { key: "submissions", label: "Submissions", href: "/admin/submissions" },
  { key: "games", label: "Games", href: "/admin/games" },
  { key: "commands", label: "Commands", href: "/admin/commands" },
] as const;

export type NavKey = (typeof NAV)[number]["key"];

// Every portal page: the header with its nav and sign-out, the flash
// message, then the page's own sections. A page drawn in answer to a form
// post has no flash in its query, so it shows none.
export function adminPage(
  request: FastifyRequest,
  title: string,
  active: NavKey,
  content: SafeHtml,
  options: { wide?: boolean } = {},
): string {
  const { msg, err } = request.query as Flash;
  const body = html`<header>
      <div class="brand">
        <h1>naevis-bot</h1>
        <nav>
          ${NAV.map(
            (item) =>
              html`<a href="${item.href}" class="${item.key === active ? "active" : ""}">${item.label}</a>`,
          )}
        </nav>
      </div>
      <form method="post" action="/auth/logout">
        <span>Signed in as ${request.admin?.login}</span>
        <button type="submit" class="link">Sign out</button>
      </form>
    </header>
    <main class="${options.wide ? "wide" : ""}">
      ${msg ? html`<p class="flash ok">${msg}</p>` : ""} ${err ? html`<p class="flash bad">${err}</p>` : ""}
      ${content}
    </main>`;
  return page(title, body);
}

// "★★★★ Epic" as a coloured badge. The colour comes from a class, so the
// stylesheet can keep it readable in light and dark.
export function rarityBadge(rarity: Rarity): SafeHtml {
  const info = rarityInfo(rarity);
  return html`<span class="rarity rarity-${info.key.toLowerCase()}"
    >${"★".repeat(info.stars)} ${titleCase(info.label)}</span
  >`;
}

export function titleCase(label: string): string {
  return label.charAt(0) + label.slice(1).toLowerCase();
}

// <option>s for a rarity <select>, lowest first.
export function rarityOptions(selected: Rarity | null): SafeHtml[] {
  return RARITIES.map(
    (r) =>
      html`<option value="${r.key}" ${r.key === selected ? html`selected` : ""}>
        ${"★".repeat(r.stars)} ${titleCase(r.label)}
      </option>`,
  );
}
