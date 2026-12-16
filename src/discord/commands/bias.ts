import { GuildMember, MessageFlags, SlashCommandBuilder, escapeMarkdown, type User } from "discord.js";
import type { DiscordCommand } from "./types.js";
import { recordUserSeen } from "../../core/users/userService.js";
import {
  findLinkedAccountId,
  getBiasPicks,
  isAccountLinked,
  loadBiasActs,
  renderBiasList,
} from "../../core/biases/biasService.js";
import { createBiasDraft } from "../biases/drafts.js";
import { renderBiasPanel } from "../biases/panel.js";

// Discord's cap on one message's content.
const MAX_MESSAGE_LENGTH = 2000;
const USER_OPTION = "user";

const LINK_FIRST =
  "Bias lists belong to your linked account, so link your Twitch and Discord accounts first: run `/link` to get started.";

// What the server calls them: their nickname here, else their Discord display
// name. The resolved member can be a raw API object when the bot hasn't
// cached the member, which carries the nickname but no displayName.
function displayNameOf(member: unknown, user: User): string {
  if (member instanceof GuildMember) return member.displayName;
  if (
    member &&
    typeof member === "object" &&
    "nick" in member &&
    typeof member.nick === "string" &&
    member.nick
  ) {
    return member.nick;
  }
  return user.displayName;
}

export const bias: DiscordCommand = {
  data: new SlashCommandBuilder().setName("bias").setDescription("Pick or change your biases."),
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const identity = await recordUserSeen("DISCORD", interaction.user.id, interaction.user.username);
    if (!(await isAccountLinked(identity.accountId))) {
      await interaction.editReply(LINK_FIRST);
      return;
    }

    const [acts, picks] = await Promise.all([loadBiasActs(), getBiasPicks(identity.accountId)]);
    if (acts.length === 0) {
      await interaction.editReply("There are no idols to pick yet.");
      return;
    }

    const draft = createBiasDraft(interaction.user.id, identity.accountId, acts, picks);
    await interaction.editReply(renderBiasPanel(draft));
  },
};

export const biaslist: DiscordCommand = {
  data: new SlashCommandBuilder()
    .setName("biaslist")
    .setDescription("Show your bias list, or someone else's.")
    .addUserOption((o) =>
      o
        .setName(USER_OPTION)
        .setDescription("Whose list to show. Leave empty for your own.")
        .setRequired(false),
    ),
  async execute(interaction) {
    const tagged = interaction.options.getUser(USER_OPTION);
    const self = !tagged || tagged.id === interaction.user.id;
    const target = tagged ?? interaction.user;
    const name = escapeMarkdown(
      displayNameOf(self ? interaction.member : interaction.options.getMember(USER_OPTION), target),
    );

    let accountId: string | null;
    if (self) {
      const identity = await recordUserSeen("DISCORD", interaction.user.id, interaction.user.username);
      if (!(await isAccountLinked(identity.accountId))) {
        await interaction.reply({ content: LINK_FIRST, flags: MessageFlags.Ephemeral });
        return;
      }
      accountId = identity.accountId;
    } else {
      accountId = await findLinkedAccountId("DISCORD", target.id);
    }

    const messages = accountId
      ? await renderBiasList(accountId, {
          header: `${name}'s biases: `,
          maxLength: MAX_MESSAGE_LENGTH,
          escape: escapeMarkdown,
        })
      : null;

    // Names only, never pings: someone looking up a friend's list shouldn't
    // notify them.
    const allowedMentions = { parse: [] };
    if (!messages) {
      await interaction.reply({
        content: self
          ? `${name}, you have not picked any biases yet! Pick some with \`/bias\`.`
          : `${name} has not picked any biases yet!`,
        allowedMentions,
      });
      return;
    }

    const [first, ...rest] = messages;
    await interaction.reply({ content: first, allowedMentions });
    for (const content of rest) await interaction.followUp({ content, allowedMentions });
  },
};

export const biasCommands: DiscordCommand[] = [bias, biaslist];
