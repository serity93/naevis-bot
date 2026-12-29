import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { mediaRoot, mediaUrl, SOUNDS_FOLDER } from "../core/idols/mediaService.js";
import { overlayBus, type OverlayEvent } from "../core/overlay/bus.js";

const HEARTBEAT_MS = 15_000;

// Optional replacements for the overlay's synthesized sounds, in
// MEDIA_DIR/sounds/. Paths relative to MEDIA_DIR.
const SOUND_FILES = {
  drumroll: `${SOUNDS_FOLDER}/drumroll.mp3`,
  celebrate: `${SOUNDS_FOLDER}/celebrate.mp3`,
  flash: `${SOUNDS_FOLDER}/flash.mp3`,
  sad: `${SOUNDS_FOLDER}/sad.mp3`,
} as const;

function tokenMatches(given: unknown): boolean {
  if (typeof given !== "string") return false;
  const expected = Buffer.from(config.OVERLAY_TOKEN ?? "");
  const actual = Buffer.from(given);
  // timingSafeEqual throws on a length mismatch, and the length is not the
  // secret part.
  return expected.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function requireOverlayToken(
  request: FastifyRequest<{ Querystring: { token?: string } }>,
  reply: FastifyReply,
): Promise<FastifyReply | void> {
  if (!tokenMatches(request.query.token)) {
    return reply.code(401).send("Bad or missing overlay token.");
  }
}

export function overlayUrl(): string {
  return `${config.WEB_PUBLIC_URL}/overlay?token=${encodeURIComponent(config.OVERLAY_TOKEN ?? "")}`;
}

// The OBS browser source. The page is static; what makes it private is the
// event stream, which needs the token.
export function registerOverlayRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { token?: string } }>(
    "/overlay",
    { preHandler: requireOverlayToken },
    async (_request, reply) => {
      return reply.header("Cache-Control", "no-store").sendFile("overlay/index.html");
    },
  );

  // Which sound files exist, so the overlay doesn't have to probe for them
  // and log a 404 for each one that's missing.
  app.get<{ Querystring: { token?: string } }>(
    "/overlay/sounds",
    { preHandler: requireOverlayToken },
    async (_request, reply) => {
      const sounds = Object.fromEntries(
        Object.entries(SOUND_FILES).map(([name, file]) => [
          name,
          existsSync(path.join(mediaRoot(), file)) ? mediaUrl(file) : null,
        ]),
      );
      return reply.header("Cache-Control", "no-store").send(sounds);
    },
  );

  // Server-sent events rather than a WebSocket: the overlay only ever listens,
  // and EventSource reconnects by itself when the bot restarts.
  app.get<{ Querystring: { token?: string } }>(
    "/overlay/events",
    { preHandler: requireOverlayToken },
    async (request, reply) => {
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        // Stops a reverse proxy from buffering the stream into silence.
        "X-Accel-Buffering": "no",
      });
      res.write("retry: 3000\n\n");

      const send = (event: OverlayEvent) => {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      };
      const unsubscribe = overlayBus.subscribe(send);
      // A source opened, or reloaded, mid-game draws the game straight away.
      for (const event of overlayBus.catchUp()) send(event);
      // A comment line every so often, so idle proxies and OBS don't decide
      // the connection is dead between pulls.
      const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);

      request.raw.on("close", () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
    },
  );
}
