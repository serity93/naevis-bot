import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { html, page } from "./html.js";

const SESSION_COOKIE = "naevis_session";
const STATE_COOKIE = "naevis_oauth_state";
const SESSION_DAYS = 7;

export interface AdminSession {
  userId: string;
  login: string;
}

interface SessionPayload extends AdminSession {
  exp: number; // ms since epoch
}

declare module "fastify" {
  interface FastifyRequest {
    admin?: AdminSession;
  }
}

function publicUrl(): string {
  // Checked by the config schema whenever the web server is on.
  return config.WEB_PUBLIC_URL!;
}

function redirectUri(): string {
  return `${publicUrl()}/auth/callback`;
}

// Secure cookies are only sent over HTTPS, except that browsers treat
// localhost as secure too. Over plain http on any other host the session would
// silently never stick, which is why WEB_PUBLIC_URL must be https there.
function cookieOptions(maxAgeSeconds: number) {
  return {
    signed: true,
    httpOnly: true,
    secure: publicUrl().startsWith("https://"),
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

function readSignedCookie(request: FastifyRequest, name: string): string | null {
  const raw = request.cookies[name];
  if (!raw) return null;
  const unsigned = request.unsignCookie(raw);
  return unsigned.valid ? unsigned.value : null;
}

function readSession(request: FastifyRequest): AdminSession | null {
  const value = readSignedCookie(request, SESSION_COOKIE);
  if (!value) return null;
  try {
    const payload = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as SessionPayload;
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    // Re-checked on every request, so taking someone off the allowlist and
    // restarting locks them out even with an unexpired cookie.
    if (!config.ADMIN_TWITCH_USER_IDS.includes(payload.userId)) return null;
    return { userId: payload.userId, login: payload.login };
  } catch {
    return null;
  }
}

// Cross-site form posts are already stopped by SameSite=Lax, which keeps the
// session cookie off them. This is the second lock: a POST must come from a
// page on this server.
function sameOrigin(request: FastifyRequest): boolean {
  const expected = new URL(publicUrl()).origin;
  const origin = request.headers.origin;
  if (origin) return origin === expected;
  const referer = request.headers.referer;
  if (!referer) return false;
  try {
    return new URL(referer).origin === expected;
  } catch {
    return false;
  }
}

// preHandler for every portal route. Pages send a signed-out browser to log
// in; form posts just get refused.
export async function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | void> {
  const session = readSession(request);
  if (request.method !== "GET" && request.method !== "HEAD") {
    if (!sameOrigin(request)) {
      return reply.code(403).send("Cross-origin request refused.");
      return;
    }
    if (!session) {
      return reply.code(401).send("Not signed in.");
      return;
    }
  } else if (!session) {
    return reply.redirect("/auth/login");
    return;
  }
  request.admin = session;
}

interface TokenResponse {
  access_token: string;
}

interface ValidateResponse {
  user_id: string;
  login: string;
}

async function exchangeCode(code: string): Promise<string> {
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.TWITCH_CLIENT_ID,
      client_secret: config.TWITCH_CLIENT_SECRET,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri(),
    }),
  });
  if (!res.ok) throw new Error(`Token exchange failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as TokenResponse).access_token;
}

async function whoIs(accessToken: string): Promise<ValidateResponse> {
  const res = await fetch("https://id.twitch.tv/oauth2/validate", {
    headers: { Authorization: `OAuth ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Token validation failed: ${res.status}`);
  return (await res.json()) as ValidateResponse;
}

// The login token is only needed to learn who signed in, so it's thrown away
// straight after rather than left valid for its full lifetime.
function revoke(accessToken: string): void {
  fetch("https://id.twitch.tv/oauth2/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.TWITCH_CLIENT_ID, token: accessToken }),
  }).catch((err: unknown) => logger.debug({ err }, "Failed to revoke a portal login token"));
}

function messagePage(title: string, message: string) {
  return page(
    title,
    html`<main class="narrow">
      <h1>${title}</h1>
      <p>${message}</p>
      <p><a href="/auth/login">Try again</a></p>
    </main>`,
  );
}

export function registerAuthRoutes(app: FastifyInstance): void {
  app.get("/auth/login", async (_request, reply) => {
    const state = randomBytes(24).toString("base64url");
    reply.setCookie(STATE_COOKIE, state, cookieOptions(10 * 60));

    const url = new URL("https://id.twitch.tv/oauth2/authorize");
    url.searchParams.set("client_id", config.TWITCH_CLIENT_ID);
    url.searchParams.set("redirect_uri", redirectUri());
    url.searchParams.set("response_type", "code");
    // No scopes: signing in only proves who you are on Twitch.
    url.searchParams.set("scope", "");
    url.searchParams.set("state", state);
    return reply.redirect(url.toString());
  });

  app.get<{ Querystring: { code?: string; state?: string; error_description?: string } }>(
    "/auth/callback",
    async (request, reply) => {
      const expectedState = readSignedCookie(request, STATE_COOKIE);
      reply.clearCookie(STATE_COOKIE, { path: "/" });

      const { code, state, error_description: error } = request.query;
      reply.type("text/html");
      if (error) return reply.code(400).send(messagePage("Sign-in cancelled", error));
      if (!code || !state || !expectedState || state !== expectedState) {
        return reply.code(400).send(messagePage("Sign-in failed", "The sign-in link expired. Start again."));
      }

      let who: ValidateResponse;
      try {
        const token = await exchangeCode(code);
        who = await whoIs(token);
        revoke(token);
      } catch (err) {
        logger.error({ err }, "Portal sign-in failed");
        return reply.code(502).send(messagePage("Sign-in failed", "Twitch didn't confirm the sign-in."));
      }

      if (!config.ADMIN_TWITCH_USER_IDS.includes(who.user_id)) {
        logger.warn(
          { login: who.login, userId: who.user_id },
          "Refused portal sign-in, not on the allowlist",
        );
        return reply
          .code(403)
          .send(messagePage("Not allowed", `${who.login} isn't on this bot's admin list.`));
      }

      const payload: SessionPayload = {
        userId: who.user_id,
        login: who.login,
        exp: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000,
      };
      reply.setCookie(
        SESSION_COOKIE,
        Buffer.from(JSON.stringify(payload)).toString("base64url"),
        cookieOptions(SESSION_DAYS * 24 * 60 * 60),
      );
      logger.info({ login: who.login }, "Portal sign-in");
      return reply.redirect("/admin");
    },
  );

  app.post("/auth/logout", { preHandler: requireAdmin }, async (_request, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    // Not straight to /auth/login: Twitch still remembers the browser and
    // would sign it back in without asking.
    return reply.redirect("/auth/signed-out");
  });

  app.get("/auth/signed-out", async (_request, reply) => {
    return reply.type("text/html").send(
      page(
        "Signed out",
        html`<main class="narrow">
          <h1>Signed out</h1>
          <p><a href="/auth/login">Sign in with Twitch</a></p>
        </main>`,
      ),
    );
  });
}
