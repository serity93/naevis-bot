// The Discord side of viewer submissions, shared by /submit and "Submit to
// Naevis" on a message: working out which idol was meant, asking when that's
// unclear, sending the files in, and the Withdraw button.
//
// Every reply is ephemeral. The draft only lives between the first step and
// the files being sent (a form or a dropdown in between); once they're sent,
// the Withdraw button carries the batch id itself, so it keeps working after
// a restart.

import { randomBytes } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  escapeMarkdown,
  type ButtonInteraction,
  type InteractionEditReplyOptions,
  type MessageActionRowComponentBuilder,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { SubmissionSource } from "@prisma/client";
import { prisma } from "../../db/client.js";
import { recordUserSeen } from "../../core/users/userService.js";
import {
  MAX_CHOICES,
  loadIdolIndex,
  resolveTarget,
  targetLabel,
  type Resolution,
  type Target,
} from "../../core/submissions/resolveIdol.js";
import {
  submitFiles,
  withdrawBatch,
  type IncomingFile,
  type SubmissionTarget,
} from "../../core/submissions/submissionService.js";

export const SUBMIT_CUSTOM_ID_PREFIX = "submit:";

type Action = "modal" | "pick" | "cancel" | "withdraw";

function customId(action: Action, id: string): string {
  return `${SUBMIT_CUSTOM_ID_PREFIX}${action}:${id}`;
}

function parseCustomId(raw: string): { action: Action; id: string } | null {
  const [prefix, action, id] = raw.split(":");
  if (`${prefix}:` !== SUBMIT_CUSTOM_ID_PREFIX || !action || !id) return null;
  return { action: action as Action, id };
}

// --- Drafts ------------------------------------------------------------------

interface Draft {
  id: string;
  discordUserId: string;
  username: string;
  files: IncomingFile[];
  source: SubmissionSource;
  messageUrl: string | null;
  // The choices last offered in the dropdown, by their value.
  options: Map<string, Target>;
  touchedAt: number;
}

const DRAFT_TTL_MS = 15 * 60 * 1000;
const drafts = new Map<string, Draft>();

function sweep(now: number) {
  for (const [id, draft] of drafts) if (now - draft.touchedAt >= DRAFT_TTL_MS) drafts.delete(id);
}

export function createDraft(input: Omit<Draft, "id" | "options" | "touchedAt">): Draft {
  const now = Date.now();
  sweep(now);
  const draft: Draft = { ...input, id: randomBytes(6).toString("hex"), options: new Map(), touchedAt: now };
  drafts.set(draft.id, draft);
  return draft;
}

function takeDraft(id: string, discordUserId: string): Draft | null {
  const now = Date.now();
  sweep(now);
  const draft = drafts.get(id);
  if (!draft || draft.discordUserId !== discordUserId) return null;
  draft.touchedAt = now;
  return draft;
}

const EXPIRED = "That has expired. Start again with `/submit`, or right-click the message again.";

// --- The form for "Submit to Naevis" -------------------------------------------

export function submitModal(draft: Draft): ModalBuilder {
  const idol = new TextInputBuilder()
    .setCustomId("idol")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(80)
    .setPlaceholder("e.g. Karina");
  const group = new TextInputBuilder()
    .setCustomId("group")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(80)
    .setPlaceholder("e.g. aespa");
  const count = draft.files.length;
  return new ModalBuilder()
    .setCustomId(customId("modal", draft.id))
    .setTitle(count === 1 ? "Submit this to Naevis" : `Submit these ${count} files to Naevis`)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("Idol")
        .setDescription("Who's in it. For a soloist, their name.")
        .setTextInputComponent(idol),
      new LabelBuilder()
        .setLabel("Group")
        .setDescription("Helps when the name is shared. Leave blank for a soloist.")
        .setTextInputComponent(group),
    );
}

// --- Working out the idol ------------------------------------------------------

function optionValue(target: Target): string {
  return `${target.act.slug}/${target.member.slug}`;
}

function chooser(draft: Draft, options: Target[], prompt: string): InteractionEditReplyOptions {
  draft.options = new Map(options.map((t) => [optionValue(t), t]));
  const menu = new StringSelectMenuBuilder()
    .setCustomId(customId("pick", draft.id))
    .setPlaceholder("Choose who it is")
    .addOptions(
      options.slice(0, MAX_CHOICES).map((t) => ({
        label: targetLabel(t).slice(0, 100),
        value: optionValue(t),
        description: t.act.kind === "SOLO" ? "Solo" : t.member.current ? undefined : "Former member",
      })),
    );
  const cancel = new ButtonBuilder()
    .setCustomId(customId("cancel", draft.id))
    .setLabel("Cancel")
    .setStyle(ButtonStyle.Secondary);
  return {
    content: prompt,
    components: [
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu),
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(cancel),
    ],
  };
}

function targetFor(resolution: Extract<Resolution, { kind: "match" | "request" }>): SubmissionTarget {
  if (resolution.kind === "match") {
    const { act, member } = resolution.target;
    return { actId: act.id, idolId: member.idolId, requestedActName: null, requestedIdolName: null };
  }
  return {
    actId: resolution.act?.id ?? null,
    idolId: null,
    requestedActName: resolution.act ? null : resolution.actName,
    requestedIdolName: resolution.idolName,
  };
}

// Takes it from a resolution to either the files being sent, or a question.
// The interaction must already be deferred.
export async function proceed(
  interaction: { editReply(options: InteractionEditReplyOptions): Promise<unknown> },
  draft: Draft,
  resolution: Resolution,
): Promise<void> {
  switch (resolution.kind) {
    case "match":
    case "request":
      await interaction.editReply(await send(draft, resolution));
      return;
    case "choose":
      await interaction.editReply(
        chooser(draft, resolution.options, "More than one idol fits. Which one is it?"),
      );
      return;
    case "needIdol": {
      const members = resolution.act.members.map((member) => ({ act: resolution.act, member }));
      if (members.length > 0 && members.length <= MAX_CHOICES) {
        await interaction.editReply(
          chooser(draft, members, `Who in **${escapeMarkdown(resolution.act.name)}** is it?`),
        );
      } else {
        await interaction.editReply({
          content: `Say who in ${escapeMarkdown(resolution.act.name)} it is, too.`,
          components: [],
        });
      }
      return;
    }
    case "tooMany":
      await interaction.editReply({
        content: "That name fits too many idols. Add their group too.",
        components: [],
      });
      return;
    case "empty":
      await interaction.editReply({
        content: "Say who it is: the idol, and their group if they have one.",
        components: [],
      });
      return;
  }
}

async function send(
  draft: Draft,
  resolution: Extract<Resolution, { kind: "match" | "request" }>,
): Promise<InteractionEditReplyOptions> {
  drafts.delete(draft.id);
  const user = await recordUserSeen("DISCORD", draft.discordUserId, draft.username);
  const { batchId, outcomes } = await submitFiles({
    userId: user.id,
    files: draft.files,
    target: targetFor(resolution),
    source: draft.source,
    messageUrl: draft.messageUrl,
  });

  const sent = outcomes.filter((o) => o.ok).length;
  const lines: string[] = [];
  if (sent > 0) {
    const what = sent === 1 ? "your file" : `${sent} files`;
    if (resolution.kind === "match") {
      lines.push(`Thanks! Sent ${what} of **${escapeMarkdown(targetLabel(resolution.target))}** for review.`);
    } else {
      const who = [resolution.idolName, resolution.act ? `in ${resolution.act.name}` : resolution.actName]
        .filter(Boolean)
        .join(" ");
      lines.push(
        `Thanks! **${escapeMarkdown(who)}** isn't in the bot yet, so ${what} went in as a request.`,
        "Staff will add them before reviewing it.",
      );
    }
  }
  const refused = outcomes.filter((o): o is Extract<typeof o, { ok: false }> => !o.ok);
  if (refused.length > 0) {
    lines.push(sent > 0 ? "" : "Nothing was sent:");
    for (const o of refused) lines.push(`- \`${escapeMarkdown(o.name)}\` ${o.reason}.`);
  }

  const components =
    sent > 0
      ? [
          new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(customId("withdraw", batchId))
              .setLabel(sent === 1 ? "Withdraw it" : "Withdraw them")
              .setStyle(ButtonStyle.Secondary),
          ),
        ]
      : [];
  return { content: lines.join("\n").trim(), components };
}

// --- Component and form handling -----------------------------------------------

export async function handleSubmissionInteraction(
  interaction: MessageComponentInteraction | ModalSubmitInteraction,
): Promise<void> {
  const parsed = parseCustomId(interaction.customId);
  if (!parsed) return;

  if (parsed.action === "withdraw" && interaction.isButton()) {
    await withdraw(interaction, parsed.id);
    return;
  }

  const draft = takeDraft(parsed.id, interaction.user.id);
  if (!draft) {
    if (interaction.isModalSubmit()) await interaction.reply({ content: EXPIRED, flags: ["Ephemeral"] });
    else await interaction.update({ content: EXPIRED, components: [] });
    return;
  }

  if (parsed.action === "modal" && interaction.isModalSubmit()) {
    await interaction.deferReply({ flags: ["Ephemeral"] });
    const idol = interaction.fields.getTextInputValue("idol");
    const group = interaction.fields.getTextInputValue("group");
    await proceed(interaction, draft, resolveTarget(await loadIdolIndex(), group, idol));
    return;
  }

  if (parsed.action === "pick" && interaction.isStringSelectMenu()) {
    await pick(interaction, draft);
    return;
  }

  if (parsed.action === "cancel" && interaction.isButton()) {
    drafts.delete(draft.id);
    await interaction.update({ content: "Cancelled, nothing was sent.", components: [] });
  }
}

async function pick(interaction: StringSelectMenuInteraction, draft: Draft): Promise<void> {
  const target = draft.options.get(interaction.values[0] ?? "");
  if (!target) {
    await interaction.update({ content: EXPIRED, components: [] });
    return;
  }
  // Downloading can take longer than Discord waits for an answer.
  await interaction.update({ content: "Sending…", components: [] });
  await interaction.editReply(await send(draft, { kind: "match", target }));
}

async function withdraw(interaction: ButtonInteraction, batchId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { platform_externalId: { platform: "DISCORD", externalId: interaction.user.id } },
    select: { id: true },
  });
  const { withdrawn, reviewed } = user
    ? await withdrawBatch(user.id, batchId)
    : { withdrawn: 0, reviewed: 0 };
  const content =
    withdrawn > 0
      ? `Withdrawn${reviewed > 0 ? `, apart from ${reviewed} already reviewed` : ""}.`
      : reviewed > 0
        ? "Too late to withdraw: it's already been reviewed."
        : "There's nothing left to withdraw.";
  await interaction.update({ content, components: [] });
}
