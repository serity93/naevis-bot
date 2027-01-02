import type { TwitchCommand, TwitchCommandContext } from "./types.js";
import {
  pingCommand,
  uptimeCommand,
  pointsCommand,
  naevisbotCommand,
  forgetCommand,
  idolCommand,
  idolcrushCommand,
  sharedCommands,
} from "../../core/commands/shared.js";
import { commandStore } from "../../core/commands/commandStore.js";
import type { CommandContext } from "../../core/commands/types.js";

function toContext(ctx: TwitchCommandContext): CommandContext {
  return {
    platform: "twitch",
    args: ctx.args,
    channelId: ctx.channel,
    authorId: ctx.userId,
    authorName: ctx.userName,
    reply: ctx.reply,
  };
}

export const ping: TwitchCommand = {
  name: "ping",
  description: pingCommand.description,
  async run(ctx) {
    await pingCommand.run(toContext(ctx));
  },
};

export const uptime: TwitchCommand = {
  name: "uptime",
  description: uptimeCommand.description,
  async run(ctx) {
    await uptimeCommand.run(toContext(ctx));
  },
};

export const points: TwitchCommand = {
  name: "points",
  description: pointsCommand.description,
  async run(ctx) {
    await pointsCommand.run(toContext(ctx));
  },
};

export const naevisbot: TwitchCommand = {
  name: "naevisbot",
  description: naevisbotCommand.description,
  async run(ctx) {
    await naevisbotCommand.run(toContext(ctx));
  },
};

export const forget: TwitchCommand = {
  name: "forget",
  description: forgetCommand.description,
  async run(ctx) {
    await forgetCommand.run(toContext(ctx));
  },
};

export const idol: TwitchCommand = {
  name: "idol",
  description: idolCommand.description,
  async run(ctx) {
    await idolCommand.run(toContext(ctx));
  },
};

export const idolcrush: TwitchCommand = {
  name: "idolcrush",
  description: idolcrushCommand.description,
  async run(ctx) {
    await idolcrushCommand.run(toContext(ctx));
  },
};

export const help: TwitchCommand = {
  name: "help",
  description: "List available commands.",
  async run(ctx) {
    const names = [...sharedCommands.map((c) => c.name), "link", "biaslist", "sharedbiases", "help"].filter(
      (name) => commandStore.isBuiltInEnabled("twitch", name),
    );
    await ctx.reply(`Available commands: ${names.map((n) => `!${n}`).join(", ")}`);
  },
};

export const basicCommands: TwitchCommand[] = [
  ping,
  uptime,
  points,
  naevisbot,
  forget,
  idol,
  idolcrush,
  help,
];
