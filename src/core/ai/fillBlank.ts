import { config } from "../../config.js";
import { logger } from "../../logger.js";
import { runModel } from "./chatService.js";
import { truncateAtBoundary } from "./sanitize.js";
import type { AiMessage } from "./types.js";

// Writes the {ai:…} part of a custom command: a few words that fit into a
// message, rather than a chat reply. No persona and no history.

export const BLANK = "___";

// Long enough for a model that has to be loaded first.
const MAX_WAIT_MS = 30_000;
const MAX_TOKENS = 80;
const MAX_CHARS = 200;
// The model is small, and now and then gives something that can't be used.
const ATTEMPTS = 3;

const SYSTEM = `You fill in one blank in a chat bot's message. You get the message, with the blank shown as ${BLANK}, and a description of what goes there. Make up one specific answer that fits the description, playful and a little unexpected, and suitable for everyone. Never repeat the description itself. Answer with only the words that replace ${BLANK}, so the message reads naturally: no quotes, no explanation, and not the rest of the message.`;

// Shown to the model as if it had answered these already. Without them, a small
// model tends to give a description like "a silly gift" straight back.
const EXAMPLES: readonly { message: string; description: string; answer: string }[] = [
  {
    message: `Look, there's ${BLANK} under the bed!`,
    description: "a strange object",
    answer: "a sock that hums lullabies",
  },
  {
    message: `The cat was seen ${BLANK} last night`,
    description: "something naughty",
    answer: "stealing an entire roast chicken",
  },
  {
    message: `The weather report: ${BLANK}`,
    description: "a funny one-sentence forecast",
    answer: "Cloudy with a strong chance of pancakes by noon.",
  },
];

const question = (message: string, description: string) =>
  `Message: ${message}\nWhat goes in the blank: ${description}`;

export function buildFillPrompt(description: string, message: string): AiMessage[] {
  return [
    { role: "system", content: SYSTEM },
    ...EXAMPLES.flatMap((e): AiMessage[] => [
      { role: "user", content: question(e.message, e.description) },
      { role: "assistant", content: e.answer },
    ]),
    { role: "user", content: question(message, description) },
  ];
}

// message is the whole message with BLANK in it. Null when the model is off,
// busy or too slow, or gave nothing usable.
export async function fillBlank(description: string, message: string): Promise<string | null> {
  const deadline = Date.now() + Math.min(config.AI_TIMEOUT_MS, MAX_WAIT_MS);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const outcome = await runModel(buildFillPrompt(description, message), MAX_TOKENS, deadline);
    if (outcome.status !== "ok") return null;
    const answer = cleanAnswer(outcome.result.text, description, message);
    if (answer) return answer;
    logger.debug({ description, text: outcome.result.text }, "Unusable AI answer for a custom command");
  }
  return null;
}

const OTHER = "[\\p{Script=Cyrillic}\\p{Script=Greek}\\p{Script=Han}]";
const MIXED_WORD = new RegExp(`\\p{Script=Latin}${OTHER}|${OTHER}\\p{Script=Latin}`, "u");

// What of the model's answer goes in the blank, or null if it's no use.
export function cleanAnswer(raw: string, description: string, message: string): string | null {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  // Only the first line: anything after it is an explanation or a second try.
  text = (text.split("\n").find((line) => line.trim()) ?? "").replace(/\s+/g, " ").trim();

  const [before = "", after = ""] = message.split(BLANK).map((part) => part.replace(/\s+/g, " ").trim());
  const unquote = () => (text = text.replace(/^["“](.*)["”]$/, "$1").trim());
  unquote();
  // Small models like to give the whole message back.
  if (before && text.toLowerCase().startsWith(before.toLowerCase())) text = text.slice(before.length).trim();
  if (after && text.toLowerCase().endsWith(after.toLowerCase())) text = text.slice(0, -after.length).trim();
  unquote();
  if (after) text = text.replace(/[.!]+$/, "");

  if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text) || text.includes("__")) return null;
  if (/\bas an ai\b|^i(?:'m|’m| am) sorry,? but\b/i.test(text)) return null;
  // Another alphabet in the middle of a word, which is the model stumbling.
  if (MIXED_WORD.test(text)) return null;
  if (repeats(text, description)) return null;
  return truncateAtBoundary(text, MAX_CHARS);
}

// Whether an answer is mostly the description given back.
function repeats(answer: string, description: string): boolean {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? [];
  const given = words(answer);
  const asked = words(description);
  if (given.join(" ") === asked.join(" ")) return true;
  let longest = 0;
  for (let i = 0; i < given.length; i++) {
    for (let j = 0; j < asked.length; j++) {
      let n = 0;
      while (i + n < given.length && given[i + n] === asked[j + n]) n++;
      longest = Math.max(longest, n);
    }
  }
  return longest >= 4 && longest >= given.length / 2;
}
