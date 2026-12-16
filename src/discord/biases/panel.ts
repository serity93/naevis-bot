import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  escapeMarkdown,
  type ButtonInteraction,
  type MessageActionRowComponentBuilder,
  type MessageComponentInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import {
  biasKey,
  buildBiasListParts,
  compareNames,
  compareSeniority,
  formatBiasMessages,
  isEmptyBiasList,
  type BiasAct,
  type BiasActMember,
  type BiasPick,
} from "../../core/biases/format.js";
import { saveBiasChanges } from "../../core/biases/biasService.js";
import { SOLOISTS, discardBiasDraft, getBiasDraft, type BiasDraft } from "./drafts.js";

// Every component this module owns carries this prefix, which is how
// client.ts knows to route an interaction here.
export const BIAS_CUSTOM_ID_PREFIX = "bias:";

// Discord's cap on options in one dropdown.
const PAGE_SIZE = 25;
const EMBED_COLOR = 0xf47fff;
// How many names each of "Adding" and "Removing" spells out before "and N more".
const MAX_CHANGE_NAMES = 15;

type Action =
  | "group"
  | "members"
  | "gprev"
  | "gnext"
  | "mprev"
  | "mnext"
  | "allcur"
  | "allever"
  | "clear"
  | "save"
  | "removeview"
  | "remove"
  | "rprev"
  | "rnext"
  | "back"
  | "close";

function customId(action: Action, draftId: string): string {
  return `${BIAS_CUSTOM_ID_PREFIX}${action}:${draftId}`;
}

function parseCustomId(raw: string): { action: Action; draftId: string } | null {
  const [prefix, action, draftId] = raw.split(":");
  if (`${prefix}:` !== BIAS_CUSTOM_ID_PREFIX || !action || !draftId) return null;
  return { action: action as Action, draftId };
}

// --- What the dropdowns list ---------------------------------------------------

interface GroupEntry {
  value: string;
  label: string;
  description?: string;
}

interface PickOption {
  key: string;
  label: string;
  description?: string;
}

interface PickEntry {
  key: string;
  act: BiasAct;
  member: BiasActMember;
}

function soloActs(draft: BiasDraft): BiasAct[] {
  return draft.acts.filter((a) => a.kind === "SOLO").sort((a, b) => compareNames(a.name, b.name));
}

function pickedCount(draft: BiasDraft, acts: readonly BiasAct[]): number {
  let n = 0;
  for (const act of acts) {
    for (const m of act.members) if (draft.picks.has(biasKey({ actId: act.id, idolId: m.idolId }))) n++;
  }
  return n;
}

// Groups A to Z, then Soloists as one more entry at the end.
function groupEntries(draft: BiasDraft): GroupEntry[] {
  const groups = draft.acts.filter((a) => a.kind === "GROUP").sort((a, b) => compareNames(a.name, b.name));
  const entries: GroupEntry[] = groups.map((act) => {
    const notes: string[] = [];
    if (act.parentActName) notes.push(`Sub-unit of ${act.parentActName}`);
    if (act.disbanded) notes.push("Disbanded");
    const picked = pickedCount(draft, [act]);
    if (picked > 0) notes.push(`${picked} picked`);
    return { value: act.id, label: act.name, description: notes.join(" · ") || undefined };
  });

  const solos = soloActs(draft);
  if (solos.length > 0) {
    const picked = pickedCount(draft, solos);
    entries.push({
      value: SOLOISTS,
      label: "Soloists",
      description: picked > 0 ? `${picked} picked` : undefined,
    });
  }
  return entries;
}

// The idols the second dropdown offers for the chosen group, oldest first, or
// every soloist A to Z.
function memberOptions(draft: BiasDraft): PickOption[] {
  if (draft.selected === SOLOISTS) {
    return soloActs(draft).flatMap((act) => {
      const member = act.members[0];
      if (!member) return [];
      return [
        {
          key: biasKey({ actId: act.id, idolId: member.idolId }),
          label: act.name,
          // A solo act releases under its own name, which isn't always the
          // stage name people know.
          description: member.stageName !== act.name ? member.stageName : undefined,
        },
      ];
    });
  }

  const act = selectedGroup(draft);
  if (!act) return [];
  return act.members.map((m) => ({
    key: biasKey({ actId: act.id, idolId: m.idolId }),
    label: m.stageName,
    // In a disbanded group everyone is a former member, so it says nothing.
    description: !m.current && !act.disbanded ? "Former member" : undefined,
  }));
}

function selectedGroup(draft: BiasDraft): BiasAct | null {
  if (!draft.selected || draft.selected === SOLOISTS) return null;
  const act = draft.actsById.get(draft.selected);
  return act?.kind === "GROUP" ? act : null;
}

function pageCount(items: number): number {
  return Math.max(1, Math.ceil(items / PAGE_SIZE));
}

function clampPage(page: number, items: number): number {
  return Math.min(Math.max(page, 0), pageCount(items) - 1);
}

function pageOf<T>(items: readonly T[], page: number): T[] {
  return items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
}

function currentMemberPage(draft: BiasDraft): PickOption[] {
  const options = memberOptions(draft);
  draft.memberPage = clampPage(draft.memberPage, options.length);
  return pageOf(options, draft.memberPage);
}

// Picks in the order /biaslist shows them: groups A to Z, members oldest
// first, soloists last and oldest first. Keys that no longer match the idol
// data are dropped.
function pickEntries(draft: BiasDraft, keys: Iterable<string>): PickEntry[] {
  const entries: PickEntry[] = [];
  for (const key of keys) {
    const [actId, idolId] = key.split(":");
    const act = actId ? draft.actsById.get(actId) : undefined;
    const member = act?.members.find((m) => m.idolId === idolId);
    if (act && member) entries.push({ key, act, member });
  }
  return entries.sort((a, b) => {
    const aSolo = a.act.kind === "SOLO";
    const bSolo = b.act.kind === "SOLO";
    if (aSolo !== bSolo) return aSolo ? 1 : -1;
    if (aSolo) return compareSeniority(a.member, b.member) || compareNames(a.act.name, b.act.name);
    return compareNames(a.act.name, b.act.name) || compareSeniority(a.member, b.member);
  });
}

function pickLabel(entry: PickEntry): string {
  return entry.act.kind === "SOLO"
    ? `${entry.act.name} (soloist)`
    : `${entry.act.name} ${entry.member.stageName}`;
}

function toPicks(keys: Iterable<string>): BiasPick[] {
  const picks: BiasPick[] = [];
  for (const key of keys) {
    const [actId, idolId] = key.split(":");
    if (actId && idolId) picks.push({ actId, idolId });
  }
  return picks;
}

function changes(draft: BiasDraft) {
  const added = [...draft.picks].filter((k) => !draft.saved.has(k));
  const removed = [...draft.saved].filter((k) => !draft.picks.has(k));
  return { added, removed, any: added.length > 0 || removed.length > 0 };
}

// --- Rendering ---------------------------------------------------------------

function nameList(draft: BiasDraft, keys: string[]): string {
  const labels = pickEntries(draft, keys).map((e) => escapeMarkdown(pickLabel(e)));
  const shown = labels.slice(0, MAX_CHANGE_NAMES).join(", ");
  const more = labels.length - MAX_CHANGE_NAMES;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

function statusEmbed(draft: BiasDraft, notice?: string): EmbedBuilder {
  const parts = buildBiasListParts(draft.acts, toPicks(draft.picks), escapeMarkdown);
  let preview = isEmptyBiasList(parts) ? "*None yet.*" : formatBiasMessages("", parts, 3000).join(" | ");
  if (preview.length > 3000) preview = `${preview.slice(0, 2999)}…`;

  const lines = ["**Your list**", preview, ""];
  const diff = changes(draft);
  if (diff.any) {
    lines.push("**Unsaved changes** — press **Save** to keep them.");
    if (diff.added.length > 0) lines.push(`Adding: ${nameList(draft, diff.added)}`);
    if (diff.removed.length > 0) lines.push(`Removing: ${nameList(draft, diff.removed)}`);
  } else {
    lines.push("No unsaved changes.");
  }
  if (notice) lines.push("", notice);

  const help =
    draft.view === "edit"
      ? "Pick a group, then tick the idols you like. Tick every member to show the group as OT. Only you can see this."
      : "Pick biases to take off your list. Only you can see this.";

  return new EmbedBuilder()
    .setColor(EMBED_COLOR)
    .setTitle("Your biases")
    .setDescription(lines.join("\n").slice(0, 4096))
    .setFooter({ text: help });
}

function row(...components: MessageActionRowComponentBuilder[]) {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...components);
}

function button(action: Action, draft: BiasDraft, label: string, style = ButtonStyle.Secondary) {
  return new ButtonBuilder().setCustomId(customId(action, draft.id)).setLabel(label).setStyle(style);
}

function saveButton(draft: BiasDraft) {
  return button("save", draft, "Save", ButtonStyle.Success).setDisabled(!changes(draft).any);
}

function closeButton(draft: BiasDraft) {
  return button("close", draft, changes(draft).any ? "Close without saving" : "Close");
}

function renderEdit(draft: BiasDraft, notice?: string) {
  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];

  const groups = groupEntries(draft);
  draft.groupPage = clampPage(draft.groupPage, groups.length);
  const groupPages = pageCount(groups.length);
  rows.push(
    row(
      new StringSelectMenuBuilder()
        .setCustomId(customId("group", draft.id))
        .setPlaceholder(
          groupPages > 1 ? `Pick a group (page ${draft.groupPage + 1} of ${groupPages})` : "Pick a group",
        )
        .addOptions(
          pageOf(groups, draft.groupPage).map((g) => ({
            label: g.label.slice(0, 100),
            value: g.value,
            description: g.description?.slice(0, 100),
            default: g.value === draft.selected,
          })),
        ),
    ),
  );

  const options = memberOptions(draft);
  const pageOptions = currentMemberPage(draft);
  const memberPages = pageCount(options.length);
  const group = selectedGroup(draft);
  if (pageOptions.length > 0) {
    const what = group ? `${group.name} biases` : "soloist biases";
    const pageNote = memberPages > 1 ? ` (page ${draft.memberPage + 1} of ${memberPages})` : "";
    rows.push(
      row(
        new StringSelectMenuBuilder()
          .setCustomId(customId("members", draft.id))
          .setPlaceholder(`Tick your ${what}${pageNote}`.slice(0, 150))
          .setMinValues(0)
          .setMaxValues(pageOptions.length)
          .addOptions(
            pageOptions.map((o) => ({
              label: o.label.slice(0, 100),
              value: o.key,
              description: o.description?.slice(0, 100),
              default: draft.picks.has(o.key),
            })),
          ),
      ),
    );
  }

  const paging: ButtonBuilder[] = [];
  if (groupPages > 1) {
    paging.push(
      button("gprev", draft, "◀ Groups").setDisabled(draft.groupPage === 0),
      button("gnext", draft, "Groups ▶").setDisabled(draft.groupPage >= groupPages - 1),
    );
  }
  if (memberPages > 1) {
    paging.push(
      button("mprev", draft, "◀ Idols").setDisabled(draft.memberPage === 0),
      button("mnext", draft, "Idols ▶").setDisabled(draft.memberPage >= memberPages - 1),
    );
  }
  if (paging.length > 0) rows.push(row(...paging));

  if (group) {
    const total = group.members.length;
    const current = group.members.filter((m) => m.current).length;
    const tools: ButtonBuilder[] =
      current > 0 && current < total
        ? [
            button("allcur", draft, `Select current members (${current})`, ButtonStyle.Primary),
            button("allever", draft, `Select everyone (${total})`, ButtonStyle.Primary),
          ]
        : [button("allever", draft, `Select all (${total})`, ButtonStyle.Primary)];
    tools.push(button("clear", draft, `Clear ${group.name}`.slice(0, 80)));
    rows.push(row(...tools));
  }

  rows.push(
    row(
      saveButton(draft),
      button("removeview", draft, "Remove from my list…").setDisabled(draft.picks.size === 0),
      closeButton(draft),
    ),
  );

  return { content: "", embeds: [statusEmbed(draft, notice)], components: rows };
}

function renderRemove(draft: BiasDraft, notice?: string) {
  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
  const entries = pickEntries(draft, draft.picks);
  draft.removePage = clampPage(draft.removePage, entries.length);
  const pages = pageCount(entries.length);
  const page = pageOf(entries, draft.removePage);

  if (page.length > 0) {
    const pageNote = pages > 1 ? ` (page ${draft.removePage + 1} of ${pages})` : "";
    rows.push(
      row(
        new StringSelectMenuBuilder()
          .setCustomId(customId("remove", draft.id))
          .setPlaceholder(`Pick biases to remove${pageNote}`)
          .setMinValues(1)
          .setMaxValues(page.length)
          .addOptions(page.map((e) => ({ label: pickLabel(e).slice(0, 100), value: e.key }))),
      ),
    );
  }
  if (pages > 1) {
    rows.push(
      row(
        button("rprev", draft, "◀ Previous").setDisabled(draft.removePage === 0),
        button("rnext", draft, "Next ▶").setDisabled(draft.removePage >= pages - 1),
      ),
    );
  }
  rows.push(row(button("back", draft, "◀ Back to groups"), saveButton(draft), closeButton(draft)));

  return {
    content: "",
    embeds: [statusEmbed(draft, notice ?? (entries.length === 0 ? "Your list is empty." : undefined))],
    components: rows,
  };
}

export function renderBiasPanel(draft: BiasDraft, notice?: string) {
  return draft.view === "edit" ? renderEdit(draft, notice) : renderRemove(draft, notice);
}

// --- Interaction handling ----------------------------------------------------

/** Handle any button or select whose customId starts with "bias:". */
export async function handleBiasInteraction(interaction: MessageComponentInteraction): Promise<void> {
  const parsed = parseCustomId(interaction.customId);
  if (!parsed) return;

  const draft = getBiasDraft(parsed.draftId);
  if (!draft) {
    await interaction.update({
      content: "This editor has expired. Run `/bias` again to pick up where your saved list left off.",
      embeds: [],
      components: [],
    });
    return;
  }
  // The editor is ephemeral, so this can't normally happen; it guards against
  // a replayed or hand-crafted interaction driving someone else's list.
  if (draft.ownerId !== interaction.user.id) {
    await interaction.reply({
      content: "This editor belongs to someone else.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.isStringSelectMenu()) {
    await onSelect(interaction, parsed.action, draft);
  } else if (interaction.isButton()) {
    await onButton(interaction, parsed.action, draft);
  }
}

async function onSelect(interaction: StringSelectMenuInteraction, action: Action, draft: BiasDraft) {
  switch (action) {
    case "group": {
      const value = interaction.values[0];
      const valid = value === SOLOISTS || (value && draft.actsById.get(value)?.kind === "GROUP");
      if (value && valid && value !== draft.selected) {
        draft.selected = value;
        draft.memberPage = 0;
      }
      break;
    }
    case "members": {
      // The dropdown only reports what's ticked on the page it shows, so only
      // that page's picks are replaced; the rest are left as they were.
      const page = currentMemberPage(draft);
      const ticked = new Set(interaction.values);
      for (const option of page) {
        if (ticked.has(option.key)) draft.picks.add(option.key);
        else draft.picks.delete(option.key);
      }
      break;
    }
    case "remove":
      for (const key of interaction.values) draft.picks.delete(key);
      break;
    default:
      return;
  }
  await interaction.update(renderBiasPanel(draft));
}

async function onButton(interaction: ButtonInteraction, action: Action, draft: BiasDraft) {
  const group = selectedGroup(draft);
  const groupKeys = (members: BiasActMember[]) =>
    group ? members.map((m) => biasKey({ actId: group.id, idolId: m.idolId })) : [];

  switch (action) {
    case "gprev":
    case "gnext":
      draft.groupPage += action === "gnext" ? 1 : -1;
      break;
    case "mprev":
    case "mnext":
      draft.memberPage += action === "mnext" ? 1 : -1;
      break;
    case "rprev":
    case "rnext":
      draft.removePage += action === "rnext" ? 1 : -1;
      break;
    case "allcur":
      if (group) for (const key of groupKeys(group.members.filter((m) => m.current))) draft.picks.add(key);
      break;
    case "allever":
      if (group) for (const key of groupKeys(group.members)) draft.picks.add(key);
      break;
    case "clear":
      if (group) for (const key of groupKeys(group.members)) draft.picks.delete(key);
      break;
    case "removeview":
      draft.view = "remove";
      draft.removePage = 0;
      break;
    case "back":
      draft.view = "edit";
      break;
    case "save": {
      const diff = changes(draft);
      // Acknowledge first: the write is quick, but Discord only waits three
      // seconds for a reply.
      await interaction.deferUpdate();
      await saveBiasChanges(draft.accountId, toPicks(diff.added), toPicks(diff.removed));
      draft.saved = new Set(draft.picks);
      await interaction.editReply(renderBiasPanel(draft, "✅ Saved! Show it off with `/biaslist`."));
      return;
    }
    case "close": {
      const unsaved = changes(draft).any;
      discardBiasDraft(draft.id);
      await interaction.update({
        content: unsaved ? "Closed — your unsaved changes were discarded." : "Closed.",
        embeds: [],
        components: [],
      });
      return;
    }
    default:
      return;
  }
  await interaction.update(renderBiasPanel(draft));
}
