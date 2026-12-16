// Turns a bias list into the text /biaslist sends. Pure, with no database
// access, so the ordering and OTx rules can be tested on their own.

export interface BiasActMember {
  idolId: string;
  stageName: string;
  birthDate: Date | null;
  // In the act now: an open membership in an act that hasn't disbanded.
  current: boolean;
}

export interface BiasAct {
  id: string;
  name: string;
  kind: "GROUP" | "SOLO";
  disbanded: boolean;
  parentActName: string | null;
  // Everyone who has ever been in the act, once each even if they left and
  // rejoined, oldest first.
  members: BiasActMember[];
}

export interface BiasPick {
  actId: string;
  idolId: string;
}

export function biasKey(pick: BiasPick): string {
  return `${pick.actId}:${pick.idolId}`;
}

// The picks both lists hold: the same idol in the same act. The same idol in
// two different acts (IZ*ONE Chaewon, LE SSERAFIM Chaewon) isn't shared.
export function sharedBiasPicks(a: readonly BiasPick[], b: readonly BiasPick[]): BiasPick[] {
  const keys = new Set(b.map(biasKey));
  return a.filter((pick) => keys.has(biasKey(pick)));
}

// Oldest first. An unknown birthday can't be placed, so those go last, and
// the stage name settles ties so the order is the same every time.
export function compareSeniority(a: BiasActMember, b: BiasActMember): number {
  if (a.birthDate && b.birthDate) {
    const diff = a.birthDate.getTime() - b.birthDate.getTime();
    if (diff !== 0) return diff;
  } else if (a.birthDate) {
    return -1;
  } else if (b.birthDate) {
    return 1;
  }
  return compareNames(a.stageName, b.stageName);
}

export function compareNames(a: string, b: string): number {
  return a.localeCompare(b, "en", { sensitivity: "base" });
}

const GROUP_SEPARATOR = " | ";
// Between members of one group, and between soloists.
const MEMBER_SEPARATOR = ", ";
const SOLOIST_LABEL = "SOLOISTS: ";

// How one group's picks read: "OT6" when every member the group has ever had
// is picked, "OT5" (plus any former members picked) when every current member
// is, and the names otherwise. An OT needs at least two people behind it, so
// a group down to one member never reads "OT1".
export function describeGroupPicks(act: BiasAct, pickedIds: ReadonlySet<string>, escape = identity): string {
  const picked = act.members.filter((m) => pickedIds.has(m.idolId)).sort(compareSeniority);
  const names = (members: BiasActMember[]) => members.map((m) => escape(m.stageName));

  const everyone = act.members.length;
  if (everyone >= 2 && picked.length === everyone) return `OT${everyone}`;

  const current = act.members.filter((m) => m.current);
  if (current.length >= 2 && current.every((m) => pickedIds.has(m.idolId))) {
    const former = picked.filter((m) => !m.current);
    return [`OT${current.length}`, ...names(former)].join(MEMBER_SEPARATOR);
  }

  return names(picked).join(MEMBER_SEPARATOR);
}

export interface BiasListParts {
  // "aespa Karina, Winter", one per group, A to Z by group.
  groups: string[];
  // Solo act names, oldest first.
  soloists: string[];
}

// Picks whose idol is no longer in that act (a membership corrected away by
// the idol import) are left out rather than shown against the wrong act.
export function buildBiasListParts(
  acts: readonly BiasAct[],
  picks: readonly BiasPick[],
  escape = identity,
): BiasListParts {
  const pickedByAct = new Map<string, Set<string>>();
  for (const pick of picks) {
    let ids = pickedByAct.get(pick.actId);
    if (!ids) pickedByAct.set(pick.actId, (ids = new Set()));
    ids.add(pick.idolId);
  }

  const groups: { name: string; text: string }[] = [];
  const soloists: { name: string; member: BiasActMember }[] = [];
  for (const act of acts) {
    const ids = pickedByAct.get(act.id);
    const member = ids && act.members.find((m) => ids.has(m.idolId));
    if (!ids || !member) continue;
    if (act.kind === "SOLO") {
      soloists.push({ name: act.name, member });
    } else {
      groups.push({ name: act.name, text: `${escape(act.name)} ${describeGroupPicks(act, ids, escape)}` });
    }
  }

  groups.sort((a, b) => compareNames(a.name, b.name));
  // A solo act's name can differ from the stage name, so that settles ties
  // between same-day birthdays rather than the stage name alone.
  soloists.sort((a, b) => compareSeniority(a.member, b.member) || compareNames(a.name, b.name));
  return { groups: groups.map((g) => g.text), soloists: soloists.map((s) => escape(s.name)) };
}

export function isEmptyBiasList(parts: BiasListParts): boolean {
  return parts.groups.length === 0 && parts.soloists.length === 0;
}

// Lays the list out as one or more messages of at most maxLength characters,
// the first starting with the header. Breaks only between groups, or between
// soloists (repeating the label), so no group's members are split across two
// messages unless that one group is too long for a message by itself.
export function formatBiasMessages(header: string, parts: BiasListParts, maxLength: number): string[] {
  const messages: string[] = [];
  let current = header;
  // Whether `current` holds any list text yet, as opposed to just the header.
  let started = false;

  const flush = () => {
    if (current.length > 0) messages.push(current);
    current = "";
    started = false;
  };

  const append = (piece: string, separator: string) => {
    const joined = started ? current + separator + piece : current + piece;
    if (joined.length <= maxLength) {
      current = joined;
      started = true;
      return true;
    }
    return false;
  };

  for (const group of parts.groups) {
    if (append(group, GROUP_SEPARATOR)) continue;
    flush();
    if (append(group, GROUP_SEPARATOR)) continue;
    // A single group longer than a whole message: fall back to breaking it
    // between members.
    for (const piece of splitLong(group, MEMBER_SEPARATOR, maxLength)) {
      if (!append(piece, MEMBER_SEPARATOR)) {
        flush();
        append(piece, MEMBER_SEPARATOR);
      }
    }
  }

  let soloistsStarted = false;
  for (const name of parts.soloists) {
    if (!soloistsStarted) {
      const labelled = SOLOIST_LABEL + name;
      if (!append(labelled, GROUP_SEPARATOR)) {
        flush();
        append(labelled, GROUP_SEPARATOR);
      }
      soloistsStarted = true;
      continue;
    }
    if (append(name, MEMBER_SEPARATOR)) continue;
    flush();
    append(SOLOIST_LABEL + name, GROUP_SEPARATOR);
  }

  flush();
  return messages;
}

// Splits text at separators into pieces that fit, cutting mid-word only when
// a single piece is still too long.
function splitLong(text: string, separator: string, maxLength: number): string[] {
  const pieces: string[] = [];
  for (const part of text.split(separator)) {
    for (let i = 0; i < part.length; i += maxLength) pieces.push(part.slice(i, i + maxLength));
  }
  return pieces;
}

function identity(s: string): string {
  return s;
}
