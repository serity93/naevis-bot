// A tiny escaping template for the portal's server-rendered pages. Every
// interpolated value is escaped unless it's already SafeHtml, which only html``
// itself produces, so markup can't sneak in through a display name, an idol
// name or an error message from Twitch.

export class SafeHtml {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

function render(value: unknown): string {
  if (value === null || value === undefined || value === false) return "";
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join("");
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0] ?? "";
  values.forEach((value, i) => {
    out += render(value) + (strings[i + 1] ?? "");
  });
  return new SafeHtml(out);
}

export function page(title: string, body: SafeHtml): string {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <!-- Not no-referrer: under that policy browsers send "Origin: null" on
             form posts, and the portal's origin check refuses every button.
             same-origin still sends nothing to other sites. -->
        <meta name="referrer" content="same-origin" />
        <title>${title} · naevis-bot</title>
        <link rel="stylesheet" href="/static/admin.css" />
      </head>
      <body>
        ${body}
      </body>
    </html>`.value;
}
