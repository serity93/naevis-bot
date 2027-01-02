import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Guild } from "discord.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { commandStore, type CustomCommand } from "../core/commands/commandStore.js";
import {
  COMMAND_LEVELS,
  CUSTOM_COMMAND_LIMITS,
  DEFAULT_CUSTOM_COMMAND,
  levelLabel,
  parseCustomCommand,
  type CustomCommandFields,
  type CustomCommandInput,
} from "../core/commands/customCommand.js";
import { fillResponse, findGroupProblems } from "../core/commands/respond.js";
import { aiAvailable } from "../core/ai/chatService.js";
import { NoAiAnswerError, parseTemplate, TOKEN_GROUPS, usesToken } from "../core/commands/tokens.js";
import type { Platform } from "../core/commands/types.js";
import type { DiscordCommandRoles } from "../core/settings/settingsService.js";
import { allDiscordCommands, allDiscordMessageCommands } from "../discord/registry.js";
import { allTwitchCommands, twitchCommandMap } from "../twitch/registry.js";
import type { AdminDeps } from "./admin.js";
import { requireAdmin } from "./auth.js";
import { html, type SafeHtml } from "./html.js";
import { adminPage, redirectTo, type Flash } from "./adminLayout.js";

const PAGE = "/admin/commands";
const PREFIX = config.TWITCH_COMMAND_PREFIX;
const PLATFORM_LABELS: Record<Platform, string> = { discord: "Discord", twitch: "Twitch" };

const reservedNames: ReadonlySet<string> = new Set(twitchCommandMap.keys());

// --- Built-in commands -------------------------------------------------------

interface BuiltInCommand {
  name: string;
  description: string;
  platforms: Set<Platform>;
}

// Every built-in command once, by name, with the platforms that have it. Read
// from the lists the bots themselves run, so a new command shows up here
// without being added anywhere else.
const builtInCommands: BuiltInCommand[] = (() => {
  const byName = new Map<string, BuiltInCommand>();
  const add = (platform: Platform, name: string, description: string) => {
    const known = byName.get(name);
    if (known) known.platforms.add(platform);
    else byName.set(name, { name, description, platforms: new Set([platform]) });
  };
  for (const { data } of allDiscordCommands) {
    add("discord", data.name, data.description);
  }
  for (const { data } of allDiscordMessageCommands) {
    add("discord", data.name, "In a message's right-click Apps menu.");
  }
  for (const c of allTwitchCommands) add("twitch", c.name, c.description);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
})();

function findBuiltIn(platform: unknown, name: unknown): { platform: Platform; name: string } | null {
  if (platform !== "discord" && platform !== "twitch") return null;
  const command = builtInCommands.find((c) => c.name === name);
  return command?.platforms.has(platform) ? { platform, name: command.name } : null;
}

// public/admin-commands.js saves a switch as soon as it's flipped, by posting
// its state to data-url along with the other data fields.
function builtInSwitch(command: BuiltInCommand, platform: Platform): SafeHtml {
  if (!command.platforms.has(platform)) {
    return html`<span class="hint" title="Not available on ${PLATFORM_LABELS[platform]}">—</span>`;
  }
  return html`<input
    type="checkbox"
    role="switch"
    class="switch"
    autocomplete="off"
    data-url="${PAGE}/built-in"
    data-platform="${platform}"
    data-name="${command.name}"
    aria-label="${command.name} on ${PLATFORM_LABELS[platform]}"
    ${commandStore.isBuiltInEnabled(platform, command.name) ? html`checked` : ""}
  />`;
}

function builtInSection(): SafeHtml {
  return html`<section>
    <h2>Built-in commands</h2>
    <p class="hint">
      A command that's off is ignored on Twitch. On Discord it stays in the slash menu, but answers that it's
      turned off.
    </p>
    <table class="commands">
      <thead>
        <tr>
          <th>Command</th>
          <th>Description</th>
          <th>Discord</th>
          <th>Twitch</th>
        </tr>
      </thead>
      <tbody>
        ${builtInCommands.map(
          (c) =>
            html`<tr>
              <td><strong>${c.name}</strong></td>
              <td>${c.description}</td>
              <td>${builtInSwitch(c, "discord")}</td>
              <td>${builtInSwitch(c, "twitch")}</td>
            </tr>`,
        )}
      </tbody>
    </table>
  </section>`;
}

// --- Custom commands ---------------------------------------------------------

function customRow(c: CustomCommand): SafeHtml {
  return html`<tr>
    <td>
      <input
        type="checkbox"
        role="switch"
        class="switch"
        autocomplete="off"
        data-url="${PAGE}/custom/${c.id}/enabled"
        aria-label="${PREFIX}${c.name} enabled"
        ${c.enabled ? html`checked` : ""}
      />
    </td>
    <td>
      <strong>${PREFIX}${c.name}</strong>
      ${
        c.aliases.length > 0
          ? html`<div class="hint">${c.aliases.map((a) => `${PREFIX}${a}`).join(", ")}</div>`
          : ""
      }
    </td>
    <td class="response">${c.response}</td>
    <td>${levelLabel(c.level)}</td>
    <td class="nowrap">
      ${c.userCooldownSeconds}s per user
      <div class="hint">${c.globalCooldownSeconds}s global</div>
    </td>
    <td class="actions">
      <a href="${PAGE}/custom/${c.id}">Edit</a>
      ${deleteForm(c, "link delete")}
    </td>
  </tr>`;
}

function deleteForm(c: CustomCommand, buttonClass: string): SafeHtml {
  return html`<form method="post" action="${PAGE}/custom/${c.id}/delete">
    <button
      type="submit"
      class="${buttonClass}"
      data-name="${PREFIX}${c.name}"
      onclick="return confirm('Delete ' + this.dataset.name + '? This can\\'t be undone.')"
    >
      Delete
    </button>
  </form>`;
}

function customSection(deps: AdminDeps): SafeHtml {
  const commands = commandStore.listCustom();
  const needsFollowers =
    deps.twitch !== null &&
    !deps.twitch.customCommands.canCheckFollowers &&
    commands.some((c) => c.level === "FOLLOWER" || usesToken(parseTemplate(c.response).nodes, "follower"));
  return html`<section>
    <div class="row">
      <h2>Custom commands</h2>
      <span class="spacer"></span>
      <a class="button" href="${PAGE}/custom/new">Add command</a>
    </div>
    <p class="hint">
      Called with <code>${PREFIX}</code> in Twitch chat and in Discord messages. The bot replies to the
      message. Someone who isn't allowed to use a command, or is on cooldown, gets no answer.
    </p>
    ${
      needsFollowers
        ? html`<p class="bad">
            The bot can't see who follows on Twitch yet. Until it can, follower commands only work for
            subscribers and up there, and <code>{follower}</code> picks from recent chatters. Re-run
            <code>npm run twitch:auth</code> as the bot account, then restart the bot.
          </p>`
        : ""
    }
    ${
      commands.length === 0
        ? html`<p>No custom commands yet.</p>`
        : html`<table class="commands">
            <thead>
              <tr>
                <th>On</th>
                <th>Command</th>
                <th>Response</th>
                <th>Who can use it</th>
                <th>Cooldowns</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${commands.map(customRow)}
            </tbody>
          </table>`
    }
  </section>`;
}

function toInput(fields: CustomCommandFields): CustomCommandInput {
  return {
    ...fields,
    aliases: fields.aliases.join(", "),
    userCooldownSeconds: String(fields.userCooldownSeconds),
    globalCooldownSeconds: String(fields.globalCooldownSeconds),
  };
}

function readInput(body: Record<string, unknown> | null): CustomCommandInput {
  const field = (name: string) => {
    const value = body?.[name];
    return typeof value === "string" ? value : "";
  };
  return {
    enabled: field("enabled") !== "",
    name: field("name"),
    aliases: field("aliases"),
    response: field("response"),
    level: field("level"),
    userCooldownSeconds: field("userCooldownSeconds"),
    globalCooldownSeconds: field("globalCooldownSeconds"),
  };
}

// What the token list doesn't say by itself. Closed to start with, and above the
// list, so it's seen without getting in the way.
function commandTips(): SafeHtml {
  const tips: [title: string, tip: SafeHtml][] = [
    [
      "Use the same pick again",
      html`Random tokens are rolled separately each time they appear. Add a number to reuse one:
        <code>{idol#1}</code> is the same idol everywhere in the message, and <code>{idol#2}</code> is a
        different one, as long as there are enough to pick from. Numbers go from 1 to 9 and work on
        <code>{idol}</code>, <code>{bias}</code>, <code>{group}</code>, <code>{groupidol}</code>,
        <code>{chatter}</code>, <code>{viewer}</code> and <code>{follower}</code>.
        <span class="example">{viewer#1} challenges {viewer#2} to a dance battle. {viewer#1} wins!</span>`,
    ],
    [
      "Give a fallback",
      html`Some tokens can come up empty, so you can say what to use instead. <code>{1:everyone}</code> is for
        when nothing was typed, <code>{bias:{idol}}</code> for someone without biases, and
        <code>{ai:a silly gift|a hug}</code>, with a <code>|</code>, for when the AI has no answer.
        <span class="example">{user} hugs {1:everyone}</span>`,
    ],
    [
      "Put tokens inside tokens",
      html`Anything after the <code>:</code> can be a token too, such as a fallback, a list item or a group.
        <span class="example">{user} hugs {1:{chatter}}</span>
        <span class="example">Today you're {daily:{pick:{idol}'s manager, a {group} trainee}}</span>
        <span class="example">{idol:{group#1}} is your favorite in {group#1}</span>`,
    ],
    [
      "Use what people type",
      html`<code>{1}</code> alone is everything after the command. With more than one, each is a word and the
        highest takes the rest: in <code>${PREFIX}give Winter a big hug</code>, <code>{1}</code> is Winter and
        <code>{2}</code> is "a big hug". Links become [link]. The bot repeats whatever it's given, so consider
        who can use the command. <span class="example">{user} gives {1:{chatter}} {2:a hug}</span>`,
    ],
    [
      "Ask the AI",
      html`It sees the rest of the message, so its words fit in. Ask for something short and specific, like "a
        cozy gift for a cold day". It can be told about idols and groups, but not about viewers or what they
        typed. If it hasn't been used for a while, the first answer can take up to 20 seconds.
        <span class="example">{idol#1} gifts you {ai:a gift {idol#1} might give|a hug}!</span>`,
    ],
    [
      "What gets sent",
      html`The bot replies to whoever used the command. Names never ping anyone. If the message comes out
      empty, nothing is sent. Someone who can't use the command, or is on cooldown, gets no answer.`,
    ],
  ];
  return html`<details class="help">
    <summary>Tips for writing commands</summary>
    ${tips.map(
      ([title, tip]) =>
        html`<h3>${title}</h3>
          <p>${tip}</p>`,
    )}
  </details>`;
}

// The tokens a response can hold. Clicking one adds it to the response, and
// Preview fills in the response as typed, both by admin-commands.js.
function tokenHelp(): SafeHtml {
  return html`<details class="help tokens" open>
    <summary>Tokens</summary>
    <p class="hint">
      Replaced each time the command is used. Click one to add it. The tips above show how to combine them.
    </p>
    ${
      aiAvailable()
        ? ""
        : html`<p class="hint">The AI is off right now, so <code>{ai}</code> only gives its backup.</p>`
    }
    ${TOKEN_GROUPS.map(
      (group) =>
        html`<h3>${group.title}</h3>
          <dl>
            ${group.tokens.map(
              (t) =>
                html`<dt>
                    <button type="button" class="token" data-insert="${t.insert}">${t.insert}</button>
                  </dt>
                  <dd>${t.description}</dd>`,
            )}
          </dl>`,
    )}
  </details>`;
}

function previewBox(existing: CustomCommand | null): SafeHtml {
  return html`<div class="preview" data-id="${existing?.id ?? ""}">
    <div class="row">
      <button type="button" class="secondary" id="preview">Preview</button>
      <label class="inline">
        as if you typed
        <input id="preview-typed" placeholder="text after the command" autocomplete="off" />
      </label>
    </div>
    <p id="preview-result" role="status" hidden></p>
  </div>`;
}

function usesForm(c: CustomCommand): SafeHtml {
  return html`<section>
    <h2>Times used</h2>
    <form method="post" action="${PAGE}/custom/${c.id}/uses" class="row">
      <input
        name="uses"
        type="number"
        min="0"
        max="${CUSTOM_COMMAND_LIMITS.uses}"
        step="1"
        value="${c.uses}"
        required
        aria-label="Times used"
      />
      <button type="submit" class="secondary">Set</button>
      <span class="hint">
        What <code>{count}</code> counts on from. The next use shows one more than this.
      </span>
    </form>
  </section>`;
}

// The add and edit page. After a refused save it's drawn again with what was
// typed and what was wrong with it.
function sendEditor(
  request: FastifyRequest,
  reply: FastifyReply,
  existing: CustomCommand | null,
  values: CustomCommandInput,
  problems: string[] = [],
) {
  const limits = CUSTOM_COMMAND_LIMITS;
  const title = existing ? `Edit ${PREFIX}${existing.name}` : "Add a custom command";
  const cooldownInput = (name: "userCooldownSeconds" | "globalCooldownSeconds", label: string) =>
    html`<label>
      ${label}
      <input
        name="${name}"
        type="number"
        min="0"
        max="${limits.cooldownSeconds}"
        step="1"
        value="${values[name]}"
        required
      />
    </label>`;
  const content = html`<p><a href="${PAGE}">← All commands</a></p>
    <section>
      <h2>${title}</h2>
      ${
        problems.length > 0
          ? html`<div class="flash bad">
              <p>Not saved:</p>
              <ul>
                ${problems.map((p) => html`<li>${p}</li>`)}
              </ul>
            </div>`
          : ""
      }
      <form method="post" action="${PAGE}/custom/${existing?.id ?? "new"}" class="command-form">
        <label class="check">
          <input
            type="checkbox"
            role="switch"
            class="switch"
            name="enabled"
            value="1"
            ${values.enabled ? html`checked` : ""}
          />
          Enabled
        </label>
        <label>
          Command name
          <input
            name="name"
            value="${values.name}"
            placeholder="${PREFIX}socials"
            autocomplete="off"
            required
          />
        </label>
        <label>
          Aliases
          <input name="aliases" value="${values.aliases}" placeholder="links, twitter" autocomplete="off" />
          <span class="hint">Other names for the same command, separated by commas or spaces.</span>
        </label>
        <label>
          Response
          <textarea name="response" rows="4" maxlength="${limits.templateLength}" required>
${values.response}</textarea>
          <span class="hint">
            Replies are cut at ${limits.responseLength} characters. Twitch shows line breaks as spaces.
          </span>
        </label>
        ${previewBox(existing)} ${commandTips()} ${tokenHelp()}
        <label>
          Who can use it
          <select name="level">
            ${COMMAND_LEVELS.map(
              (l) =>
                html`<option value="${l.key}" ${l.key === values.level ? html`selected` : ""}>
                  ${l.label}${l.key === "EVERYONE" || l.key === "STREAMER" ? "" : " and up"}
                </option>`,
            )}
          </select>
          <span class="hint">Lowest to highest: ${COMMAND_LEVELS.map((l) => l.label).join(", ")}.</span>
        </label>
        <div class="form-grid">
          ${cooldownInput("userCooldownSeconds", "Per-user cooldown (seconds)")}
          ${cooldownInput("globalCooldownSeconds", "Global cooldown (seconds)")}
        </div>
        <span class="hint">
          0 for no cooldown. Twitch and Discord are counted separately. The streamer is never on cooldown.
        </span>
        <div class="row">
          <button type="submit">${existing ? "Save" : "Add command"}</button>
          <a class="button secondary" href="${PAGE}">Cancel</a>
        </div>
      </form>
    </section>
    ${existing ? html`${usesForm(existing)} ${deleteForm(existing, "danger")}` : ""}
    <script src="/static/admin-commands.js"></script>`;
  return reply
    .code(problems.length > 0 ? 400 : 200)
    .type("text/html")
    .header("Cache-Control", "no-store")
    .send(adminPage(request, title, "commands", content));
}

// --- Discord roles -----------------------------------------------------------

// The roles a server has to offer, highest first. Integration-managed ones are
// included, since Twitch's own subscriber role is one; the roles that come with
// each bot, and @everyone, aren't.
function pickableRoles(guild: Guild) {
  return [...guild.roles.cache.values()]
    .filter((r) => r.id !== guild.id && !r.tags?.botId)
    .sort((a, b) => b.position - a.position);
}

function rolesSection(deps: AdminDeps): SafeHtml {
  const guilds = [...(deps.discord?.guilds.cache.values() ?? [])];
  const saved = commandStore.discordRoles();
  const pick = (guild: Guild, kind: "moderator" | "vip" | "subscriber", label: string) => {
    const current = saved[guild.id]?.[kind];
    return html`<label>
      ${label}
      <select name="${kind}:${guild.id}">
        <option value="">None</option>
        ${pickableRoles(guild).map(
          (r) => html`<option value="${r.id}" ${r.id === current ? html`selected` : ""}>${r.name}</option>`,
        )}
      </select>
    </label>`;
  };
  return html`<section>
    <h2>Who's who on Discord</h2>
    <p class="hint">
      For custom commands. The server owner counts as the streamer, and every member as a follower. Pick the
      roles for moderators, VIPs and subscribers here. Only the role counts, not a member's permissions, so a
      level with no role picked is left to the levels above it.
    </p>
    ${
      guilds.length === 0
        ? html`<p class="bad">The Discord bot isn't connected, so its servers' roles can't be listed.</p>`
        : html`<form method="post" action="${PAGE}/discord-roles">
            ${guilds.map(
              (g) =>
                html`<h3>${g.name}</h3>
                  <div class="row">
                    ${pick(g, "moderator", "Moderator role")} ${pick(g, "vip", "VIP role")}
                    ${pick(g, "subscriber", "Subscriber role")}
                  </div>`,
            )}
            <div class="form-actions"><button type="submit">Save roles</button></div>
          </form>`
    }
  </section>`;
}

// --- Routes ------------------------------------------------------------------

export function registerAdminCommandRoutes(app: FastifyInstance, deps: AdminDeps): void {
  const back = (flash: Flash) => redirectTo(PAGE, flash);
  const gone = "That command has been deleted.";

  app.get(PAGE, { preHandler: requireAdmin }, async (request, reply) => {
    await commandStore.load();
    const content = html`${customSection(deps)} ${builtInSection()} ${rolesSection(deps)}
      <script src="/static/admin-commands.js"></script>`;
    return reply
      .type("text/html")
      .header("Cache-Control", "no-store")
      .send(adminPage(request, "Commands", "commands", content, { wide: true }));
  });

  // Both switches are called by admin-commands.js.
  app.post<{ Body: { platform?: unknown; name?: unknown; enabled?: unknown } | null }>(
    `${PAGE}/built-in`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { platform, name, enabled } = request.body ?? {};
      const command = findBuiltIn(platform, name);
      if (!command) return reply.code(404).send({ error: "There's no such command." });
      if (typeof enabled !== "boolean") return reply.code(400).send({ error: "Nothing to save." });
      await commandStore.setBuiltInEnabled(command.platform, command.name, enabled);
      logger.info({ ...command, enabled, by: request.admin!.login }, "Switched a built-in command");
      return reply.send({ enabled });
    },
  );

  app.post<{ Params: { id: string }; Body: { enabled?: unknown } | null }>(
    `${PAGE}/custom/:id/enabled`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const enabled = request.body?.enabled;
      if (typeof enabled !== "boolean") return reply.code(400).send({ error: "Nothing to save." });
      if (!(await commandStore.setCustomEnabled(request.params.id, enabled))) {
        return reply.code(404).send({ error: gone });
      }
      return reply.send({ enabled });
    },
  );

  app.get(`${PAGE}/custom/new`, { preHandler: requireAdmin }, async (request, reply) =>
    sendEditor(request, reply, null, toInput(DEFAULT_CUSTOM_COMMAND)),
  );

  app.get<{ Params: { id: string } }>(
    `${PAGE}/custom/:id`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      // For an up-to-date count of uses.
      await commandStore.load();
      const command = commandStore.getCustom(request.params.id);
      if (!command) return reply.redirect(back({ err: gone }));
      return sendEditor(request, reply, command, toInput(command));
    },
  );

  // Saves the add form ("new") or an edit.
  app.post<{ Params: { id: string }; Body: Record<string, unknown> | null }>(
    `${PAGE}/custom/:id`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { id } = request.params;
      const existing = id === "new" ? null : commandStore.getCustom(id);
      if (id !== "new" && !existing) return reply.redirect(back({ err: gone }));

      const input = readInput(request.body);
      const parsed = parseCustomCommand(input, PREFIX, reservedNames);
      if (!parsed.ok) return sendEditor(request, reply, existing, input, parsed.problems);
      const groupProblems = await findGroupProblems(parsed.fields.response);
      if (groupProblems.length > 0) return sendEditor(request, reply, existing, input, groupProblems);
      const saved = await commandStore.saveCustom(existing?.id ?? null, parsed.fields);
      if (!saved.ok) return sendEditor(request, reply, existing, input, saved.problems);

      const { name } = parsed.fields;
      logger.info({ command: name, by: request.admin!.login }, "Saved a custom command");
      return reply.redirect(back({ msg: `${existing ? "Saved" : "Added"} ${PREFIX}${name}.` }));
    },
  );

  // Fills in a response that may not be saved yet, as if the admin had used the
  // command in the stream's chat. Called by admin-commands.js.
  app.post<{ Body: { response?: unknown; typed?: unknown; id?: unknown } | null }>(
    `${PAGE}/preview`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { response, typed, id } = request.body ?? {};
      if (typeof response !== "string" || typeof typed !== "string") {
        return reply.code(400).send({ error: "Nothing to preview." });
      }
      if (response.length > CUSTOM_COMMAND_LIMITS.templateLength) {
        return reply.code(400).send({ error: "That response is too long." });
      }
      const problems = [...parseTemplate(response).problems, ...(await findGroupProblems(response))];
      if (problems.length > 0) return reply.code(400).send({ error: problems.join(" ") });
      const existing = typeof id === "string" ? commandStore.getCustom(id) : null;
      const channel = config.TWITCH_CHANNELS[0]!;
      try {
        const text = await fillResponse(
          response,
          existing?.id ?? "new",
          {
            platform: "twitch",
            channelId: channel,
            userId: request.admin!.userId,
            userName: request.admin!.login,
            args: typed.split(/\s+/).filter(Boolean),
            viewers: () => deps.twitch?.customCommands.audience.viewers(channel) ?? [],
            followers: () => deps.twitch?.customCommands.audience.followers(channel) ?? [],
          },
          async () => (existing?.uses ?? 0) + 1,
        );
        return reply.send({ text });
      } catch (err) {
        if (!(err instanceof NoAiAnswerError)) throw err;
        return reply.code(503).send({
          error:
            "The AI is off, busy or gave nothing usable. Try again, or add a backup, like {ai:a silly gift|a hug}.",
        });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { uses?: unknown } | null }>(
    `${PAGE}/custom/:id/uses`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { id } = request.params;
      const typed = request.body?.uses;
      const uses = typeof typed === "string" && /^\d+$/.test(typed) ? Number(typed) : NaN;
      if (!(uses <= CUSTOM_COMMAND_LIMITS.uses)) {
        return reply.redirect(back({ err: "Times used must be a whole number." }));
      }
      if (!(await commandStore.setUses(id, uses))) return reply.redirect(back({ err: gone }));
      const name = commandStore.getCustom(id)?.name ?? "";
      return reply.redirect(back({ msg: `${PREFIX}${name} now counts on from ${uses}.` }));
    },
  );

  app.post<{ Params: { id: string } }>(
    `${PAGE}/custom/:id/delete`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { id } = request.params;
      const name = commandStore.getCustom(id)?.name;
      if (!(await commandStore.deleteCustom(id))) return reply.redirect(back({ err: gone }));
      logger.info({ command: name, by: request.admin!.login }, "Deleted a custom command");
      return reply.redirect(back({ msg: `Deleted ${PREFIX}${name ?? ""}.` }));
    },
  );

  app.post<{ Body: Record<string, unknown> | null }>(
    `${PAGE}/discord-roles`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      // Servers the bot can't see right now keep what they had.
      const roles: DiscordCommandRoles = { ...commandStore.discordRoles() };
      for (const guild of deps.discord?.guilds.cache.values() ?? []) {
        const offered = new Set(pickableRoles(guild).map((r) => r.id));
        const picked = (kind: string) => {
          const value = request.body?.[`${kind}:${guild.id}`];
          return typeof value === "string" && offered.has(value) ? value : undefined;
        };
        roles[guild.id] = {
          moderator: picked("moderator"),
          vip: picked("vip"),
          subscriber: picked("subscriber"),
        };
      }
      await commandStore.setDiscordRoles(roles);
      return reply.redirect(back({ msg: "Saved the Discord roles." }));
    },
  );
}
