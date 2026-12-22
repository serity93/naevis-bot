// Characters chat apps add to get round Twitch's rule against sending the
// same message twice in a row (Chatterino and 7TV append U+E0000, others use
// zero-width or blank characters), plus other invisible ones. Stripped before
// a message is read as a vote or a guess.
const INVISIBLE = /[\u{E0000}-\u{E007F}\u034F\u180E\u200B-\u200F\u2060-\u2064\uFEFF\u2800]/gu;

export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, "");
}
