import { mkdirSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyBaseLogger } from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyFormbody from "@fastify/formbody";
import fastifyStatic from "@fastify/static";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { GIFS_FOLDER, mediaRoot, SOUNDS_FOLDER, syncMediaFolder } from "../core/idols/mediaService.js";
import type { Client } from "discord.js";
import type { TwitchBot } from "../twitch/client.js";
import { sendDm } from "../discord/dm.js";
import { stagingRoot } from "../core/submissions/submissionService.js";
import { registerAdminRoutes, type AdminDeps } from "./admin.js";
import { registerAuthRoutes } from "./auth.js";
import { registerOverlayRoutes } from "./overlay.js";

export interface WebServer {
  close(): Promise<void>;
}

// The overlay for OBS and the admin portal, in the bot's own process so the
// portal can act on the running Twitch client directly.
export async function startWebServer(twitch: TwitchBot | null, discord: Client | null): Promise<WebServer> {
  const deps: AdminDeps = {
    twitch,
    notifyDiscord: discord ? (userId, content) => sendDm(discord, userId, content) : null,
    lastSync: null,
  };

  // @fastify/static refuses a root that doesn't exist, and a fresh checkout or
  // volume has no media folder yet. The two subfolders are made too, so it's
  // clear where files go.
  const media = mediaRoot();
  for (const folder of [GIFS_FOLDER, SOUNDS_FOLDER]) {
    mkdirSync(path.join(media, folder), { recursive: true });
  }
  mkdirSync(stagingRoot(), { recursive: true });

  // Startup sync, so files copied in while the bot was down are picked up
  // without a trip to the portal. A failure here only costs the gifs.
  try {
    deps.lastSync = { at: new Date(), result: await syncMediaFolder() };
    const { added, disabled, unmatchedFolders } = deps.lastSync.result;
    logger.info({ added, disabled, unmatched: unmatchedFolders.length }, "Synced media folder");
  } catch (err) {
    logger.error({ err }, "Media sync at startup failed");
  }

  const app = Fastify({
    // Widened to Fastify's own logger type. Passed as the narrower pino type,
    // it makes the app's type incompatible with plain FastifyInstance, which
    // is what every route module takes.
    loggerInstance: logger.child({ module: "web" }) as FastifyBaseLogger,
    // The overlay's event stream and media files would otherwise log a line
    // per request.
    disableRequestLogging: true,
  });

  await app.register(fastifyCookie, { secret: config.WEB_SESSION_SECRET });
  await app.register(fastifyFormbody);
  // public/ lives at the repo root rather than under src/, because tsc only
  // copies .ts output into dist/.
  await app.register(fastifyStatic, { root: path.resolve("public"), prefix: "/static/" });
  // Deliberately without a login: OBS can't send one, and the files aren't
  // sensitive. The server is only reachable on the tailnet.
  await app.register(fastifyStatic, { root: media, prefix: "/media/", decorateReply: false });

  registerAuthRoutes(app);
  registerOverlayRoutes(app);
  registerAdminRoutes(app, deps);

  await app.listen({ host: config.WEB_HOST, port: config.WEB_PORT });
  logger.info({ url: config.WEB_PUBLIC_URL }, "Web server listening");

  return {
    close: () => app.close(),
  };
}
