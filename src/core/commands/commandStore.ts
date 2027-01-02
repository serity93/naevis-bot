import { prisma } from "../../db/client.js";
import { toDbPlatform } from "../platform.js";
import { getSetting, setSetting, type DiscordCommandRoles } from "../settings/settingsService.js";
import { Cooldowns, type CustomCommandFields } from "./customCommand.js";
import type { Platform } from "./types.js";

export interface CustomCommand extends CustomCommandFields {
  id: string;
  uses: number; // as of the last load
}

export type SaveResult = { ok: true } | { ok: false; problems: string[] };

// Which built-in commands are switched off, and the custom commands. The
// database is the record; a copy is kept in memory because every chat message
// that starts with the prefix is looked up here.
class CommandStore {
  readonly cooldowns = new Cooldowns();

  private disabled: Record<Platform, Set<string>> = { discord: new Set(), twitch: new Set() };
  private custom: CustomCommand[] = [];
  private byName = new Map<string, CustomCommand>();
  private roles: DiscordCommandRoles = {};
  private queue: Promise<unknown> = Promise.resolve();

  // Called at startup, and whenever the Commands page is opened, so a load
  // that failed at startup puts itself right.
  load(): Promise<void> {
    return this.serial(async () => {});
  }

  isBuiltInEnabled(platform: Platform, name: string): boolean {
    return !this.disabled[platform].has(name);
  }

  // The custom command a name or alias belongs to, unless it's switched off.
  findCustom(name: string): CustomCommand | null {
    const command = this.byName.get(name);
    return command?.enabled ? command : null;
  }

  // Every custom command, by name.
  listCustom(): readonly CustomCommand[] {
    return this.custom;
  }

  getCustom(id: string): CustomCommand | null {
    return this.custom.find((c) => c.id === id) ?? null;
  }

  // The roles that count as moderator, VIP and subscriber on each Discord server.
  discordRoles(): DiscordCommandRoles {
    return this.roles;
  }

  setBuiltInEnabled(platform: Platform, name: string, enabled: boolean): Promise<void> {
    const key = { platform: toDbPlatform(platform), name };
    return this.serial(async () => {
      if (enabled) await prisma.disabledCommand.deleteMany({ where: key });
      else await prisma.disabledCommand.upsert({ where: { platform_name: key }, create: key, update: {} });
    });
  }

  setDiscordRoles(roles: DiscordCommandRoles): Promise<void> {
    return this.serial(() => setSetting("commands.discordRoles", roles));
  }

  // Adds a command, or replaces everything about the one with this id.
  async saveCustom(id: string | null, fields: CustomCommandFields): Promise<SaveResult> {
    const { name, aliases, ...data } = fields;
    const names = [name, ...aliases];
    const saved = await this.serial(async () => {
      if (id && !(await prisma.customCommand.findUnique({ where: { id } }))) {
        return { problems: ["That command has been deleted."] };
      }
      const taken = await prisma.customCommandName.findMany({
        where: { name: { in: names }, ...(id ? { commandId: { not: id } } : {}) },
        include: { command: { include: { names: { where: { position: 0 } } } } },
      });
      if (taken.length > 0) {
        return {
          problems: taken.map((t) => {
            const owner = t.command.names[0]?.name;
            return owner === t.name
              ? `There's already a custom command called "${t.name}".`
              : `"${t.name}" is already an alias of "${owner}".`;
          }),
        };
      }

      const create = names.map((n, position) => ({ name: n, position }));
      if (id) {
        await prisma.customCommand.update({
          where: { id },
          data: { ...data, names: { deleteMany: {}, create } },
        });
      } else await prisma.customCommand.create({ data: { ...data, names: { create } } });
      return { problems: [] };
    });
    return saved.problems.length > 0 ? { ok: false, problems: saved.problems } : { ok: true };
  }

  // Adds one use, and gives the new total. Outside the queue, since nothing
  // kept in memory depends on it.
  async countUse(id: string): Promise<number> {
    const { uses } = await prisma.customCommand.update({
      where: { id },
      data: { uses: { increment: 1 } },
      select: { uses: true },
    });
    return uses;
  }

  setUses(id: string, uses: number): Promise<boolean> {
    return this.serial(async () => {
      const { count } = await prisma.customCommand.updateMany({ where: { id }, data: { uses } });
      return count > 0;
    });
  }

  // False when the command no longer exists.
  setCustomEnabled(id: string, enabled: boolean): Promise<boolean> {
    return this.serial(async () => {
      const { count } = await prisma.customCommand.updateMany({ where: { id }, data: { enabled } });
      return count > 0;
    });
  }

  deleteCustom(id: string): Promise<boolean> {
    return this.serial(async () => {
      const { count } = await prisma.customCommand.deleteMany({ where: { id } });
      return count > 0;
    });
  }

  // Runs one change at a time, each followed by a fresh read, so the copy in
  // memory can't end up older than the database.
  private serial<T>(change: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const result = await change();
      await this.refresh();
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private async refresh(): Promise<void> {
    const [disabled, rows, roles] = await Promise.all([
      prisma.disabledCommand.findMany(),
      prisma.customCommand.findMany({ include: { names: { orderBy: { position: "asc" } } } }),
      getSetting("commands.discordRoles"),
    ]);
    const disabledOn = (platform: Platform) =>
      new Set(disabled.filter((d) => d.platform === toDbPlatform(platform)).map((d) => d.name));
    this.disabled = { discord: disabledOn("discord"), twitch: disabledOn("twitch") };
    this.custom = rows
      .map((row) => {
        const [name = "", ...aliases] = row.names.map((n) => n.name);
        return {
          id: row.id,
          enabled: row.enabled,
          name,
          aliases,
          response: row.response,
          level: row.level,
          userCooldownSeconds: row.userCooldownSeconds,
          globalCooldownSeconds: row.globalCooldownSeconds,
          uses: row.uses,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    this.byName = new Map(this.custom.flatMap((c) => [c.name, ...c.aliases].map((n) => [n, c] as const)));
    this.roles = roles ?? {};
  }
}

export const commandStore = new CommandStore();
