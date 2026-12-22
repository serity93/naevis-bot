// Long enough for a joke, short enough that the overlay's one-line name stays
// readable once it's shrunk to fit.
export const DISPLAY_NAME_MAX = 60;

export type DisplayNameResult = { ok: true; value: string | null } | { ok: false; problem: string };

// Tidies a custom display name typed in the portal. An empty one is null,
// which puts the file back to showing its act and idol.
export function parseDisplayName(input: string): DisplayNameResult {
  const value = input.trim().replace(/\s+/g, " ");
  if (value.length > DISPLAY_NAME_MAX) {
    return { ok: false, problem: `Names can be at most ${DISPLAY_NAME_MAX} characters.` };
  }
  return { ok: true, value: value || null };
}
