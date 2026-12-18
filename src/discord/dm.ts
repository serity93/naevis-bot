import type { Client } from "discord.js";

// A direct message from the bot. Throws when it can't be delivered, which is
// common: anyone can close their DMs to server members.
export async function sendDm(client: Client, userId: string, content: string): Promise<void> {
  const user = await client.users.fetch(userId);
  await user.send({ content, allowedMentions: { parse: [] } });
}
