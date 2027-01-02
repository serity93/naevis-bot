export interface TwitchCommandContext {
  channel: string; // login name, no leading "#"
  userId: string;
  userName: string;
  args: string[];
  // Looks a user up by login, or null when there's nobody by that name.
  findUser(login: string): Promise<{ id: string; displayName: string } | null>;
  reply(text: string): Promise<void>;
}

export interface TwitchCommand {
  name: string;
  description: string;
  run(ctx: TwitchCommandContext): Promise<void>;
}
