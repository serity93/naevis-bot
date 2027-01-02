import type { FastifyInstance } from "fastify";
import { prisma } from "../db/client.js";
import { logger } from "../logger.js";
import { games, type StartResult } from "../core/games/gameManager.js";
import { STREAM_VENUE } from "../core/games/types.js";
import {
  DEFAULT_SONGS_CONFIG,
  DEFAULT_THIS_OR_THAT_CONFIG,
  songsConfigSchema,
  THIS_OR_THAT_LIMITS,
  thisOrThatConfigSchema,
  type SongsConfig,
  type ThisOrThatConfig,
} from "../core/games/thisOrThat/config.js";
import {
  DEFAULT_GUESS_THE_IDOL_CONFIG,
  GUESS_THE_IDOL_LIMITS,
  guessTheIdolConfigSchema,
  type GuessTheIdolConfig,
} from "../core/games/guessTheIdol/config.js";
import { isMoving, standings, type Standing } from "../core/games/guessTheIdol/logic.js";
import { loadPictures, picturesIdols, type Picture } from "../core/games/guessTheIdol/pool.js";
import type { GuessRoundData } from "../core/games/guessTheIdol/store.js";
import {
  DEFAULT_NAME_SCRAMBLE_CONFIG,
  NAME_SCRAMBLE_LIMITS,
  nameScrambleConfigSchema,
  type NameScrambleConfig,
} from "../core/games/nameScramble/config.js";
import { canScramble } from "../core/games/nameScramble/logic.js";
import { allNames, loadScrambleData, type ScrambleData } from "../core/games/nameScramble/pool.js";
import { roundsWithoutRepeats } from "../core/games/thisOrThat/logic.js";
import {
  contestantText,
  distinctIdols,
  loadContestants,
  type Contestant,
} from "../core/games/thisOrThat/pool.js";
import { loadSongActs, type SongAct } from "../core/games/thisOrThat/songPool.js";
import type { SongRoundData } from "../core/games/thisOrThat/store.js";
import { overlayBus } from "../core/overlay/bus.js";
import { getSetting } from "../core/settings/settingsService.js";
import { requireAdmin } from "./auth.js";
import { html, type SafeHtml } from "./html.js";
import { adminPage, redirectTo, type Flash } from "./adminLayout.js";

const PAGE = "/admin/games";

function back(flash: Flash): string {
  return redirectTo(PAGE, flash);
}

// Games that are planned but not built, so the page shows where they'll go.
const COMING_SOON = [
  { title: "Guess the lyric", about: "A line from a song with a gap; first right answer wins." },
];

interface ActChoice {
  id: string;
  name: string;
  note: string; // after the name: how many idols it has, say
}

// Acts with at least one idol who can play, with how many, for the group
// filter.
function actsInPool(pool: Contestant[]): ActChoice[] {
  const byAct = new Map<string, { id: string; name: string; idols: Set<string> }>();
  for (const c of pool) {
    const act = byAct.get(c.actId) ?? {
      id: c.actId,
      name: c.actKind === "SOLO" ? `${c.actName} (solo)` : c.actName,
      idols: new Set<string>(),
    };
    act.idols.add(c.idolId);
    byAct.set(c.actId, act);
  }
  return [...byAct.values()]
    .map((a) => ({ id: a.id, name: a.name, note: String(a.idols.size) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

async function lastThisOrThat(): Promise<ThisOrThatConfig> {
  const stored = await getSetting("games.thisOrThat.lastConfig");
  const parsed = thisOrThatConfigSchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_THIS_OR_THAT_CONFIG;
}

async function lastSongs(): Promise<SongsConfig> {
  const stored = await getSetting("games.thisOrThatSongs.lastConfig");
  // Options saved when pictures were a tick box, picturesOnly.
  const old = stored as { picturesOnly?: boolean } | null;
  const pictures = old?.picturesOnly === false ? "optional" : "required";
  const parsed = songsConfigSchema.safeParse({ pictures, ...stored });
  return parsed.success ? parsed.data : DEFAULT_SONGS_CONFIG;
}

async function lastGuessTheIdol(): Promise<GuessTheIdolConfig> {
  const stored = await getSetting("games.guessTheIdol.lastConfig");
  const parsed = guessTheIdolConfigSchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_GUESS_THE_IDOL_CONFIG;
}

async function lastNameScramble(): Promise<NameScrambleConfig> {
  const stored = await getSetting("games.nameScramble.lastConfig");
  const parsed = nameScrambleConfigSchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_NAME_SCRAMBLE_CONFIG;
}

function numberField(
  name: string,
  { min, max }: { min: number; max: number },
  label: string,
  value: number,
  suffix = "",
): SafeHtml {
  return html`<label>
    ${label}${suffix ? html` <span class="hint">(${suffix})</span>` : ""}
    <input name="${name}" type="number" min="${min}" max="${max}" step="1" value="${value}" required />
  </label>`;
}

// The "Only these groups" picker every game has.
function actFilter(acts: ActChoice[], actIds: string[], hint: string): SafeHtml {
  const selected = new Set(actIds);
  return html`<details class="act-filter" ${selected.size > 0 ? html`open` : ""}>
    <summary>
      Only these groups
      <span class="hint">${selected.size > 0 ? `${selected.size} picked` : "every group"}</span>
    </summary>
    <p class="hint">${hint}</p>
    <div class="act-grid">
      ${acts.map(
        (a) =>
          html`<label class="check">
            <input type="checkbox" name="actIds" value="${a.id}" ${selected.has(a.id) ? html`checked` : ""} />
            ${a.name} <span class="hint">${a.note}</span>
          </label>`,
      )}
    </div>
  </details>`;
}

function startButton(label: string, blocker: string | null): SafeHtml {
  return html`<div class="row">
    <button type="submit" ${blocker ? html`disabled` : ""}>${label}</button>
    ${blocker ? html`<span class="bad">${blocker}</span>` : ""}
  </div>`;
}

// The options This or That has whatever is being voted on.
function votingOptions(config: ThisOrThatConfig, noun: string): SafeHtml {
  return html`<div class="row game-options">
      <label>
        Mode
        <select name="mode">
          <option value="normal" ${config.mode === "normal" ? html`selected` : ""}>
            Normal: two new ${noun} a round
          </option>
          <option value="elimination" ${config.mode === "elimination" ? html`selected` : ""}>
            Elimination: winner stays
          </option>
        </select>
      </label>
      ${numberField("rounds", THIS_OR_THAT_LIMITS.rounds, "Rounds", config.rounds)}
      ${numberField(
        "roundSeconds",
        THIS_OR_THAT_LIMITS.roundSeconds,
        "Voting time",
        config.roundSeconds,
        "seconds",
      )}
      ${numberField(
        "pauseSeconds",
        THIS_OR_THAT_LIMITS.pauseSeconds,
        "Pause between rounds",
        config.pauseSeconds,
        "seconds",
      )}
    </div>
    <label class="check">
      <input
        type="checkbox"
        name="hidePercentages"
        value="1"
        ${config.hidePercentages ? html`checked` : ""}
      />
      Hide the vote split until each round ends (shows only how many have voted)
    </label>`;
}

function thisOrThatForm(config: ThisOrThatConfig, pool: Contestant[], canStart: string | null): SafeHtml {
  const idols = distinctIdols(pool);
  return html`<p>
      Two idols side by side; chat types <strong>1</strong> or <strong>2</strong> to vote, and can change its
      vote until the round ends. In <strong>elimination</strong> the winner stays on and the loser is
      replaced, until one champion is left.
    </p>
    <p class="hint">
      ${idols} idol${idols === 1 ? "" : "s"} have an image or clip and can play: enough for
      ${roundsWithoutRepeats(idols, "normal")} normal or ${roundsWithoutRepeats(idols, "elimination")}
      elimination rounds before anyone appears twice. Add files on the Media page to grow the pool.
    </p>
    <form method="post" action="${PAGE}/this-or-that/start">
      ${votingOptions(config, "idols")}
      ${actFilter(
        actsInPool(pool),
        config.actIds,
        'Tick none to use everyone. Ticking one group makes a "civil war" game.',
      )}
      ${startButton("Start This or That", canStart)}
    </form>`;
}

function songsForm(config: SongsConfig, acts: SongAct[], canStart: string | null): SafeHtml {
  const pictured = acts.filter((a) => a.pictures.length > 0).length;
  const option = (value: SongsConfig["pictures"], label: string) =>
    html`<option value="${value}" ${config.pictures === value ? html`selected` : ""}>${label}</option>`;
  return html`<p>
      The same game with two songs, with or without a picture of the act. Titles are looked up on Deezer as
      the game starts, from each act's most played songs, so starting can take a few seconds.
    </p>
    <p class="hint">
      ${acts.length} act${acts.length === 1 ? "" : "s"} can be looked up, and ${pictured} of them have an
      image or clip.
    </p>
    <form method="post" action="${PAGE}/this-or-that-songs/start">
      ${votingOptions(config, "songs")}
      <div class="row game-options">
        <label>
          Pictures
          <select name="pictures">
            ${option("required", "Only acts with a picture")}
            ${option("optional", "Every act, some just text")} ${option("none", "No pictures, just text")}
          </select>
        </label>
      </div>
      ${actFilter(
        acts.map((a) => ({ id: a.id, name: a.name, note: a.pictures.length > 0 ? "" : "no picture" })),
        config.actIds,
        "Tick none to use every act. Ticking one pits its songs against each other.",
      )}
      ${startButton("Start This or That (songs)", canStart)}
    </form>`;
}

// What the page needs to count, as options change, how many idols a game
// could draw from: for each idol in each act, whether they have a still image
// and whether they have a moving one. Idols are numbers, not ids.
function countingPool(pictures: Picture[]) {
  const numbers = new Map<string, number>();
  const pairs = new Map<string, { idol: number; act: string; image: boolean; gif: boolean }>();
  for (const { contestant: c, mimeType } of pictures) {
    if (!numbers.has(c.idolId)) numbers.set(c.idolId, numbers.size);
    const key = `${c.idolId}:${c.actId}`;
    const pair = pairs.get(key) ?? {
      idol: numbers.get(c.idolId)!,
      act: c.actId,
      image: false,
      gif: false,
    };
    pair[isMoving(mimeType) ? "gif" : "image"] = true;
    pairs.set(key, pair);
  }
  return [...pairs.values()];
}

function guessTheIdolForm(
  config: GuessTheIdolConfig,
  pictures: Picture[],
  canStart: string | null,
): SafeHtml {
  const option = (value: string, label: string, current: string) =>
    html`<option value="${value}" ${current === value ? html`selected` : ""}>${label}</option>`;
  return html`<p>
      A picture zoomed right in, which zooms out twice before the round ends. Chat types who it is, and the
      sooner the better.
    </p>
    <ul class="hint">
      <li>
        <strong>First right answer:</strong> wins and ends the round. 3 points at the first zoom, 2 at the
        second, 1 once it's all showing.
      </li>
      <li>
        <strong>Everyone who gets it:</strong> the round runs its full time, and names go up on the overlay as
        people get it. 5 points for the first and 4 for the rest at the first zoom, then 3 and 2, then 2 and
        1.
      </li>
    </ul>
    <form method="post" action="${PAGE}/guess-the-idol/start" id="guess-form">
      <div class="row game-options">
        <label>
          Who scores
          <select name="scoring">
            ${option("first", "First right answer", config.scoring)}
            ${option("everyone", "Everyone who gets it", config.scoring)}
          </select>
        </label>
        <label>
          Pictures
          <select name="media">
            ${option("any", "Images and gifs", config.media)} ${option("image", "Images only", config.media)}
            ${option("gif", "Gifs only", config.media)}
          </select>
        </label>
        ${numberField("rounds", GUESS_THE_IDOL_LIMITS.rounds, "Rounds", config.rounds)}
        ${numberField(
          "roundSeconds",
          GUESS_THE_IDOL_LIMITS.roundSeconds,
          "Round time",
          config.roundSeconds,
          "seconds, split between the 3 zooms",
        )}
        ${numberField(
          "pauseSeconds",
          GUESS_THE_IDOL_LIMITS.pauseSeconds,
          "Pause between rounds",
          config.pauseSeconds,
          "seconds",
        )}
      </div>
      <label class="check">
        <input type="checkbox" name="requireAct" value="1" ${config.requireAct ? html`checked` : ""} />
        Hard mode: guesses must name the group the picture is filed under too, so IZ*ONE Chaewon and LE
        SSERAFIM Chaewon are different answers
      </label>
      ${actFilter(actsInPool(pictures.map((p) => p.contestant)), config.actIds, "Tick none to use everyone.")}
      <p class="hint" id="guess-pool" data-pool="${JSON.stringify(countingPool(pictures))}">
        ${picturesIdols(pictures)} idols have a file and can come up.
      </p>
      ${startButton("Start Guess the Idol", canStart)}
    </form>`;
}

// What the page needs to count, as options change, how many names a game could
// draw from: for each kind of name, every name as its turn, whether it
// has a picture, whether it can be scrambled in normal mode and in hard (1 or
// 0 each), and its acts. Turns and acts are numbers, not ids.
function scrambleCountingPool(data: ScrambleData) {
  const actNumbers = new Map(data.acts.map((act, i) => [act.id, i]));
  const count = (kind: NameScrambleConfig["names"]) => {
    const turns = new Map<string, number>();
    return allNames(data, kind).map((name) => {
      if (!turns.has(name.turn)) turns.set(name.turn, turns.size);
      return [
        turns.get(name.turn)!,
        name.pictures.length > 0 ? 1 : 0,
        canScramble(name.parts, "normal") ? 1 : 0,
        canScramble(name.parts, "hard") ? 1 : 0,
        ...name.actIds.map((id) => actNumbers.get(id)!),
      ];
    });
  };
  return {
    acts: data.acts.map((act) => act.id),
    names: { group: count("group"), idol: count("idol"), both: count("both") },
  };
}

// Every act for the group filter, marking those with no picture to show.
function scrambleActs(data: ScrambleData): ActChoice[] {
  const pictured = new Set(
    [...allNames(data, "group"), ...allNames(data, "both")]
      .filter((name) => name.pictures.length > 0)
      .flatMap((name) => name.actIds),
  );
  return data.acts
    .map((act) => ({
      id: act.id,
      name: act.kind === "SOLO" ? `${act.name} (solo)` : act.name,
      note: pictured.has(act.id) ? "" : "no picture",
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

function nameScrambleForm(config: NameScrambleConfig, data: ScrambleData, canStart: string | null): SafeHtml {
  const option = (value: string, label: string, current: string) =>
    html`<option value="${value}" ${current === value ? html`selected` : ""}>${label}</option>`;
  return html`<p>
      A name with its letters jumbled up. The first to type it right in chat wins the round and a point, and a
      picture is revealed with the answer.
    </p>
    <ul class="hint">
      <li>
        <strong>Normal:</strong> the group and idol are scrambled separately, and spaces stay where they are.
      </li>
      <li><strong>Hard:</strong> all the letters are scrambled together, with no spaces.</li>
      <li>Symbols and numbers are scrambled like letters, but symbols don't have to be typed.</li>
    </ul>
    <form method="post" action="${PAGE}/name-scramble/start" id="scramble-form">
      <div class="row game-options">
        <label>
          Names
          <select name="names">
            ${option("both", "Group and idol", config.names)} ${option("group", "Group only", config.names)}
            ${option("idol", "Idol only", config.names)}
          </select>
        </label>
        <label>
          Mode
          <select name="mode">
            ${option("normal", "Normal", config.mode)} ${option("hard", "Hard", config.mode)}
          </select>
        </label>
        <label>
          Pictures
          <select name="pictures">
            ${option("required", "Only names with a picture", config.pictures)}
            ${option("optional", "Every name, picture or not", config.pictures)}
          </select>
        </label>
        ${numberField("rounds", NAME_SCRAMBLE_LIMITS.rounds, "Rounds", config.rounds)}
        ${numberField(
          "roundSeconds",
          NAME_SCRAMBLE_LIMITS.roundSeconds,
          "Round time",
          config.roundSeconds,
          "seconds",
        )}
        ${numberField(
          "pauseSeconds",
          NAME_SCRAMBLE_LIMITS.pauseSeconds,
          "Pause between rounds",
          config.pauseSeconds,
          "seconds",
        )}
      </div>
      ${actFilter(
        scrambleActs(data),
        config.actIds,
        "Tick none to use every act. Solo acts don't come up when it's the group only.",
      )}
      <p class="hint" id="scramble-pool" data-pool="${JSON.stringify(scrambleCountingPool(data))}"></p>
      ${startButton("Start Name Scramble", canStart)}
    </form>`;
}

// Filled in by /static/admin-games.js once a second while a game runs.
function livePanel(): SafeHtml {
  return html`<section id="live" data-running="1">
    <div class="row">
      <h2 id="live-title">Starting…</h2>
      <span class="spacer"></span>
      <form method="post" action="${PAGE}/stop" onsubmit="return confirm('Stop the game?')">
        <button type="submit" class="danger">Stop game</button>
      </form>
    </div>
    <p>
      <span id="live-phase"></span> <span id="live-round"></span> <span id="live-note"></span>
      <span id="live-time" class="hint"></span>
    </p>
    <ul id="live-sides" class="status"></ul>
    <p class="hint">
      <span id="live-total"></span> Started by <span id="live-by"></span>. Overlays open:
      <span id="live-overlays">${overlayBus.connectedCount()}</span>.
    </p>
  </section>`;
}

interface RecentGame {
  startedAt: Date;
  title: string;
  status: string;
  rounds: number;
  planned: number;
  result: string;
}

function recentRows() {
  return prisma.game.findMany({
    orderBy: { startedAt: "desc" },
    take: 10,
    select: {
      kind: true,
      startedAt: true,
      status: true,
      config: true,
      rounds: {
        orderBy: { number: "asc" },
        select: {
          outcome: true,
          data: true,
          idols: {
            where: { isWinner: true },
            select: {
              idolId: true,
              actId: true,
              idol: { select: { stageName: true } },
              act: { select: { name: true, kind: true } },
              media: { select: { displayName: true } },
            },
          },
          // Only for guessScores(). This or That's can be many.
          votes: { take: 1, select: { userId: true } },
        },
      },
    },
  });
}

type RecentRow = Awaited<ReturnType<typeof recentRows>>[number];

function thisOrThatResult(row: RecentRow, elimination: boolean): string {
  const winners = row.rounds.flatMap((r) => r.idols);
  const text = (w: (typeof winners)[number], displayName = w.media?.displayName) =>
    contestantText(
      {
        idolId: w.idolId,
        actId: w.actId,
        stageName: w.idol.stageName,
        actName: w.act.name,
        actKind: w.act.kind,
      },
      displayName,
    );
  if (elimination) {
    // The champion is whoever won the last round played.
    const last = winners.at(-1);
    return last ? `Champion: ${text(last)}` : "";
  }
  if (winners.length === 0) return "";
  const wins = new Map<string, { name: string; count: number }>();
  for (const w of winners) {
    const key = `${w.idolId}:${w.actId}`;
    const entry = wins.get(key) ?? { name: text(w), count: 0 };
    // An idol can win with different files. Only a custom name shared by
    // all of them describes the lot.
    if (entry.name !== text(w)) entry.name = text(w, null);
    entry.count++;
    wins.set(key, entry);
  }
  const best = [...wins.values()].sort((a, b) => b.count - a.count)[0]!;
  return best.count > 1 ? `Most wins: ${best.name} (${best.count})` : `${winners.length} winners`;
}

// Whose songs won a game of This or That with songs. Only the act is on
// record, not the song.
function songsResult(row: RecentRow, elimination: boolean, actNames: Map<string, string>): string {
  const winners = row.rounds.flatMap((r) => songSides(r).filter((s) => s.isWinner));
  const nameOf = (actId: string) => actNames.get(actId) ?? "a removed act";
  const last = winners.at(-1);
  if (!last) return "";
  if (elimination) return `Champion: a song by ${nameOf(last.actId)}`;
  const wins = new Map<string, number>();
  for (const w of winners) wins.set(w.actId, (wins.get(w.actId) ?? 0) + 1);
  const [actId, count] = [...wins].sort((a, b) => b[1] - a[1])[0]!;
  return count > 1 ? `Most wins: ${nameOf(actId)} (${count})` : `${winners.length} winners`;
}

function songSides(round: RecentRow["rounds"][number]): SongRoundData["sides"] {
  return (round.data as unknown as SongRoundData | null)?.sides ?? [];
}

// Who scored in a round of Guess the Idol or Name Scramble. Guess the Idol's first version kept one
// winner's points and time, with who they were only in their vote.
function guessScores(round: RecentRow["rounds"][number]): GuessRoundData["scores"] {
  const data = round.data as unknown as GuessRoundData | { points: number; ms: number } | null;
  if (!data) return [];
  if ("scores" in data) return data.scores;
  return round.votes.map((v) => ({ userId: v.userId, points: data.points, ms: data.ms }));
}

// Who came top of a game of Guess the Idol or Name Scramble.
function championOf(row: RecentRow): Standing | undefined {
  const scores = row.rounds.flatMap(guessScores);
  return standings(scores.map(({ userId, points, ms }) => ({ key: userId, name: "", points, ms })))[0];
}

async function recentGames(): Promise<RecentGame[]> {
  const rows = await recentRows();
  const champions = new Map(
    rows
      .filter((r) => r.kind === "GUESS_THE_IDOL" || r.kind === "NAME_SCRAMBLE")
      .map((r) => [r, championOf(r)]),
  );
  const users = await prisma.user.findMany({
    where: { id: { in: [...champions.values()].flatMap((c) => (c ? [c.key] : [])) } },
    select: { id: true, username: true },
  });
  const names = new Map(users.map((u) => [u.id, u.username]));
  const songRounds = rows.filter((r) => r.kind === "THIS_OR_THAT_SONG").flatMap((r) => r.rounds);
  const acts = await prisma.act.findMany({
    where: { id: { in: songRounds.flatMap((r) => songSides(r).map((s) => s.actId)) } },
    select: { id: true, name: true },
  });
  const actNames = new Map(acts.map((a) => [a.id, a.name]));

  const championText = (row: RecentRow) => {
    const champion = champions.get(row);
    if (!champion) return row.rounds.length > 0 ? "Nobody scored" : "";
    const points = `${champion.points} point${champion.points === 1 ? "" : "s"}`;
    return `Champion: ${names.get(champion.key) ?? "someone"} (${points})`;
  };

  return rows.map((row) => {
    const shared = {
      startedAt: row.startedAt,
      status: row.status.charAt(0) + row.status.slice(1).toLowerCase(),
      rounds: row.rounds.length,
    };
    if (row.kind === "GUESS_THE_IDOL") {
      const config = guessTheIdolConfigSchema.safeParse(row.config).data;
      const modes = [config?.scoring === "everyone" && "everyone", config?.requireAct && "hard"].filter(
        Boolean,
      );
      return {
        ...shared,
        title: `Guess the Idol${modes.length > 0 ? ` (${modes.join(", ")})` : ""}`,
        planned: config?.rounds ?? row.rounds.length,
        result: championText(row),
      };
    }
    if (row.kind === "NAME_SCRAMBLE") {
      const config = nameScrambleConfigSchema.safeParse(row.config).data;
      const modes = [
        config?.names === "group" && "groups",
        config?.names === "idol" && "idols",
        config?.mode === "hard" && "hard",
      ].filter(Boolean);
      return {
        ...shared,
        title: `Name Scramble${modes.length > 0 ? ` (${modes.join(", ")})` : ""}`,
        planned: config?.rounds ?? row.rounds.length,
        result: championText(row),
      };
    }
    const config = thisOrThatConfigSchema.safeParse(row.config).data;
    const elimination = config?.mode === "elimination";
    const songs = row.kind === "THIS_OR_THAT_SONG";
    const kinds = [songs && "songs", elimination && "elimination"].filter(Boolean);
    return {
      ...shared,
      title: `This or That${kinds.length > 0 ? ` (${kinds.join(", ")})` : ""}`,
      planned: config?.rounds ?? row.rounds.length,
      result: songs ? songsResult(row, elimination, actNames) : thisOrThatResult(row, elimination),
    };
  });
}

function recentSection(recent: RecentGame[]): SafeHtml {
  if (recent.length === 0) return html`<p class="hint">No games played yet.</p>`;
  return html`<table class="games">
    <thead>
      <tr>
        <th>Started</th>
        <th>Game</th>
        <th>Rounds</th>
        <th>Ended</th>
        <th>Result</th>
      </tr>
    </thead>
    <tbody>
      ${recent.map(
        (g) =>
          html`<tr>
            <td>${g.startedAt.toLocaleString()}</td>
            <td>${g.title}</td>
            <td>${g.rounds}/${g.planned}</td>
            <td>${g.status}</td>
            <td>${g.result}</td>
          </tr>`,
      )}
    </tbody>
  </table>`;
}

// The form posts strings; the config schema wants numbers, a boolean and a
// list.
function readActIds(ids: unknown): unknown[] {
  return Array.isArray(ids) ? ids : typeof ids === "string" ? [ids] : [];
}

function votingFields(body: Record<string, unknown>) {
  return {
    mode: body.mode,
    rounds: Number(body.rounds),
    roundSeconds: Number(body.roundSeconds),
    pauseSeconds: Number(body.pauseSeconds),
    hidePercentages: body.hidePercentages === "1",
    actIds: readActIds(body.actIds),
  };
}

function readThisOrThat(body: Record<string, unknown>) {
  return thisOrThatConfigSchema.safeParse(votingFields(body));
}

function readSongs(body: Record<string, unknown>) {
  return songsConfigSchema.safeParse({ ...votingFields(body), pictures: body.pictures });
}

function badThisOrThatOptions(): string {
  const { rounds, roundSeconds, pauseSeconds } = THIS_OR_THAT_LIMITS;
  return back({
    err: `Check the options: ${rounds.min}–${rounds.max} rounds, ${roundSeconds.min}–${roundSeconds.max} seconds of voting, ${pauseSeconds.min}–${pauseSeconds.max} seconds between rounds.`,
  });
}

function readGuessTheIdol(body: Record<string, unknown>) {
  return guessTheIdolConfigSchema.safeParse({
    media: body.media,
    scoring: body.scoring,
    rounds: Number(body.rounds),
    roundSeconds: Number(body.roundSeconds),
    pauseSeconds: Number(body.pauseSeconds),
    requireAct: body.requireAct === "1",
    actIds: readActIds(body.actIds),
  });
}

function readNameScramble(body: Record<string, unknown>) {
  return nameScrambleConfigSchema.safeParse({
    names: body.names,
    mode: body.mode,
    pictures: body.pictures,
    rounds: Number(body.rounds),
    roundSeconds: Number(body.roundSeconds),
    pauseSeconds: Number(body.pauseSeconds),
    actIds: readActIds(body.actIds),
  });
}

function badGuessingOptions(limits: typeof GUESS_THE_IDOL_LIMITS | typeof NAME_SCRAMBLE_LIMITS): string {
  const { rounds, roundSeconds, pauseSeconds } = limits;
  return back({
    err: `Check the options: ${rounds.min}–${rounds.max} rounds, ${roundSeconds.min}–${roundSeconds.max} seconds a round, ${pauseSeconds.min}–${pauseSeconds.max} seconds between rounds.`,
  });
}

// Starts a game and says on the Games page how that went.
async function startGame(title: string, start: () => Promise<StartResult>): Promise<string> {
  try {
    const result = await start();
    if (!result.ok) return back({ err: result.error });
  } catch (err) {
    logger.error({ err }, `Failed to start ${title}`);
    return back({ err: "The game couldn't start, see the bot's logs." });
  }
  return back({
    msg:
      overlayBus.connectedCount() === 0
        ? `${title} started, but no overlay is open to show it.`
        : `${title} started.`,
  });
}

export function registerAdminGameRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: Flash }>(PAGE, { preHandler: requireAdmin }, async (request, reply) => {
    const running = games.isRunning(STREAM_VENUE);
    const [config, pool, songsConfig, songActs, guessConfig, pictures, scrambleConfig, scrambleData, recent] =
      await Promise.all([
        lastThisOrThat(),
        loadContestants(),
        lastSongs(),
        loadSongActs(),
        lastGuessTheIdol(),
        loadPictures(),
        lastNameScramble(),
        loadScrambleData(),
        recentGames(),
      ]);
    const blocker = running
      ? "A game is running."
      : !games.hasAnnouncer(STREAM_VENUE)
        ? "Twitch chat isn't connected."
        : null;
    const thisOrThatBlocker =
      blocker ?? (distinctIdols(pool) < 2 ? "Needs at least two idols with an image or clip." : null);
    const songsBlocker = blocker ?? (songActs.length === 0 ? "Needs an act with a Deezer artist ID." : null);
    const guessBlocker = blocker ?? (pictures.length === 0 ? "Needs an idol with an image or clip." : null);
    const scrambleBlocker = blocker ?? (scrambleData.acts.length === 0 ? "Needs an act to name." : null);

    const body = html`${running ? livePanel() : ""}
      <section>
        <h2>This or That (idols)</h2>
        ${thisOrThatForm(config, pool, thisOrThatBlocker)}
      </section>
      <section>
        <h2>This or That (songs)</h2>
        ${songsForm(songsConfig, songActs, songsBlocker)}
      </section>
      <section>
        <h2>Guess the Idol</h2>
        ${guessTheIdolForm(guessConfig, pictures, guessBlocker)}
      </section>
      <section>
        <h2>Name Scramble</h2>
        ${nameScrambleForm(scrambleConfig, scrambleData, scrambleBlocker)}
      </section>
      <section>
        <h2>Coming soon</h2>
        <ul class="status">
          ${COMING_SOON.map((g) => html`<li><strong>${g.title}</strong> <span class="hint">${g.about}</span></li>`)}
        </ul>
      </section>
      <section>
        <h2>Recent games</h2>
        ${recentSection(recent)}
      </section>
      <script src="/static/admin-games.js"></script>`;

    return reply
      .type("text/html")
      .header("Cache-Control", "no-store")
      .send(adminPage(request, "Games", "games", body));
  });

  app.get(`${PAGE}/status.json`, { preHandler: requireAdmin }, async (_request, reply) => {
    return reply.header("Cache-Control", "no-store").send({
      now: Date.now(),
      overlays: overlayBus.connectedCount(),
      game: games.status(STREAM_VENUE),
    });
  });

  app.post<{ Body: Record<string, unknown> }>(
    `${PAGE}/this-or-that/start`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = readThisOrThat(request.body ?? {});
      if (!parsed.success) return reply.redirect(badThisOrThatOptions());
      return reply.redirect(
        await startGame("This or That", () => games.startThisOrThat(parsed.data, request.admin!.login)),
      );
    },
  );

  app.post<{ Body: Record<string, unknown> }>(
    `${PAGE}/this-or-that-songs/start`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = readSongs(request.body ?? {});
      if (!parsed.success) return reply.redirect(badThisOrThatOptions());
      return reply.redirect(
        await startGame("This or That (songs)", () =>
          games.startThisOrThatSongs(parsed.data, request.admin!.login),
        ),
      );
    },
  );

  app.post<{ Body: Record<string, unknown> }>(
    `${PAGE}/guess-the-idol/start`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = readGuessTheIdol(request.body ?? {});
      if (!parsed.success) return reply.redirect(badGuessingOptions(GUESS_THE_IDOL_LIMITS));
      return reply.redirect(
        await startGame("Guess the Idol", () => games.startGuessTheIdol(parsed.data, request.admin!.login)),
      );
    },
  );

  app.post<{ Body: Record<string, unknown> }>(
    `${PAGE}/name-scramble/start`,
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = readNameScramble(request.body ?? {});
      if (!parsed.success) return reply.redirect(badGuessingOptions(NAME_SCRAMBLE_LIMITS));
      return reply.redirect(
        await startGame("Name Scramble", () => games.startNameScramble(parsed.data, request.admin!.login)),
      );
    },
  );

  app.post(`${PAGE}/stop`, { preHandler: requireAdmin }, async (_request, reply) => {
    const stopped = await games.stop(STREAM_VENUE, "stop");
    return reply.redirect(back(stopped ? { msg: "Game stopped." } : { err: "No game was running." }));
  });
}
