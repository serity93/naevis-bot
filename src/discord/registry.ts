import type { DiscordCommand, DiscordMessageCommand } from "./commands/types.js";
import { basicCommands } from "./commands/basic.js";
import { linkCommands } from "./commands/link.js";
import { reactionRoleCommands } from "./commands/reactionRoles.js";
import { autoRoleCommands } from "./commands/autoRole.js";
import { biasCommands } from "./commands/bias.js";
import { submitCommands, submitMessageCommands } from "./commands/submit.js";

export const allDiscordCommands: DiscordCommand[] = [
  ...basicCommands,
  ...linkCommands,
  ...biasCommands,
  ...submitCommands,
  ...reactionRoleCommands,
  ...autoRoleCommands,
];

// Entries in a message's right-click "Apps" menu.
export const allDiscordMessageCommands: DiscordMessageCommand[] = [...submitMessageCommands];

export const discordMessageCommandMap = new Map<string, DiscordMessageCommand>(
  allDiscordMessageCommands.map((c) => [c.data.name, c]),
);

export const discordCommandMap = new Map<string, DiscordCommand>(
  allDiscordCommands.map((c) => [c.data.name, c]),
);
