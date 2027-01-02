import { basicCommands } from "./commands/basic.js";
import { biasCommands } from "./commands/bias.js";
import { linkCommands } from "./commands/link.js";
import type { TwitchCommand } from "./commands/types.js";

export const allTwitchCommands: TwitchCommand[] = [...basicCommands, ...linkCommands, ...biasCommands];

export const twitchCommandMap = new Map<string, TwitchCommand>(allTwitchCommands.map((c) => [c.name, c]));
