import {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import type { DiscordCommand, DiscordMessageCommand } from "./types.js";
import {
  loadIdolIndex,
  resolveTarget,
  suggestActs,
  suggestMembers,
} from "../../core/submissions/resolveIdol.js";
import {
  MAX_FILES_PER_SUBMISSION,
  SUBMITTABLE_TEXT,
  looksSubmittable,
} from "../../core/submissions/submissionService.js";
import { createDraft, proceed, submitModal } from "../submissions/flow.js";

const FILE_OPTION = "file";
const GROUP_OPTION = "group";
const IDOL_OPTION = "idol";

export const submit: DiscordCommand = {
  data: new SlashCommandBuilder()
    .setName("submit")
    .setDescription("Send in an image or clip of an idol for the bias pull.")
    .setContexts(InteractionContextType.Guild)
    .addAttachmentOption((o) =>
      o
        .setName(FILE_OPTION)
        .setDescription("A GIF, PNG, JPEG or WebP image, or an MP4 or WebM clip")
        .setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName(GROUP_OPTION)
        .setDescription("Their group, or a soloist's name")
        .setRequired(true)
        .setAutocomplete(true)
        .setMaxLength(80),
    )
    .addStringOption((o) =>
      o
        .setName(IDOL_OPTION)
        .setDescription("Who in the group (leave out for a soloist)")
        .setAutocomplete(true)
        .setMaxLength(80),
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const file = interaction.options.getAttachment(FILE_OPTION, true);
    const draft = createDraft({
      discordUserId: interaction.user.id,
      username: interaction.user.username,
      files: [{ url: file.url, name: file.name, size: file.size, contentType: file.contentType }],
      source: "COMMAND",
      messageUrl: null,
    });
    const resolution = resolveTarget(
      await loadIdolIndex(),
      interaction.options.getString(GROUP_OPTION),
      interaction.options.getString(IDOL_OPTION),
    );
    await proceed(interaction, draft, resolution);
  },

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    const index = await loadIdolIndex();
    const choices =
      focused.name === GROUP_OPTION
        ? suggestActs(index, focused.value)
        : suggestMembers(index, interaction.options.getString(GROUP_OPTION) ?? "", focused.value);
    await interaction.respond(choices);
  },
};

export const submitMessage: DiscordMessageCommand = {
  data: new ContextMenuCommandBuilder()
    .setName("Submit to Naevis")
    .setType(ApplicationCommandType.Message)
    .setContexts(InteractionContextType.Guild),

  async execute(interaction) {
    const files = [...interaction.targetMessage.attachments.values()]
      .filter((a) => looksSubmittable({ name: a.name, contentType: a.contentType }))
      .slice(0, MAX_FILES_PER_SUBMISSION)
      .map((a) => ({ url: a.url, name: a.name, size: a.size, contentType: a.contentType }));
    if (files.length === 0) {
      await interaction.reply({
        content: `That message has nothing to submit. Right-click one with ${SUBMITTABLE_TEXT} attached.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const draft = createDraft({
      discordUserId: interaction.user.id,
      username: interaction.user.username,
      files,
      source: "MESSAGE",
      messageUrl: interaction.targetMessage.url,
    });
    await interaction.showModal(submitModal(draft));
  },
};

export const submitCommands: DiscordCommand[] = [submit];
export const submitMessageCommands: DiscordMessageCommand[] = [submitMessage];
