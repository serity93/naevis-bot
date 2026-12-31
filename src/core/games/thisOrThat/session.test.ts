import { test } from "node:test";
import assert from "node:assert/strict";
import type { GameOverlayState, GameVotesUpdate, ThisOrThatOverlayState } from "../overlayState.js";
import type { ThisOrThatRound } from "./lineup.js";
import type { Contestant } from "./pool.js";

// The session's imports read the environment. None of it is used here.
for (const key of [
  "DISCORD_TOKEN",
  "DISCORD_CLIENT_ID",
  "TWITCH_CLIENT_ID",
  "TWITCH_CLIENT_SECRET",
  "TWITCH_CHANNELS",
  "DATABASE_URL",
]) {
  process.env[key] ??= "test";
}
const { ThisOrThatSession } = await import("./session.js");
const { IdolLineup } = await import("./idolLineup.js");

const contestant = (idol: string): Contestant => ({
  idolId: idol,
  actId: "Group",
  stageName: idol,
  actName: "Group",
  actKind: "GROUP",
});

const viewer = (name: string) => ({
  platform: "twitch" as const,
  externalId: name,
  displayName: name,
});

interface Options {
  mode?: "normal" | "elimination";
  hidePercentages?: boolean;
  onShow: (state: ThisOrThatOverlayState, vote: (name: string, text: string) => void) => void;
}

// Plays a one-round game, with onShow standing in for chat.
async function play(options: Options) {
  const shown: ThisOrThatOverlayState[] = [];
  const tallies: { phase: string; update: GameVotesUpdate }[] = [];
  const saved: ThisOrThatRound<Contestant>[] = [];
  const session = new ThisOrThatSession({
    gameId: "g",
    config: {
      mode: options.mode ?? "normal",
      rounds: 1,
      roundSeconds: 0.08,
      pauseSeconds: 0.01,
      hidePercentages: options.hidePercentages ?? false,
      actIds: [],
    },
    lineup: new IdolLineup([contestant("Karina"), contestant("Winter")], {
      saveRound: async (record) => void saved.push(record),
      pickFile: async () => null,
    }),
    announcer: { say: async () => {} },
    screen: {
      show: (state: GameOverlayState | null) => {
        if (state?.kind !== "thisOrThat") return;
        shown.push(state);
        // After the session has finished moving to this phase.
        setImmediate(() =>
          options.onShow(state, (name, text) =>
            assert.equal(session.handleMessage(viewer(name), text), true),
          ),
        );
      },
      votes: (update) => void tallies.push({ phase: shown.at(-1)!.phase, update }),
    },
    signal: new AbortController().signal,
    startedByLogin: "admin",
    timing: { introMs: 1, graceMs: 80, tiebreakMs: 1, gameOverMs: 1, stoppedMs: 1, votesEveryMs: 5 },
  });
  await session.run();
  const result = shown.find((s) => s.phase === "result")!;
  return { shown, tallies, saved, result, phases: shown.map((s) => s.phase) };
}

test("votes and changes of vote count in the grace period, but not after it", async () => {
  const { phases, result, tallies, saved } = await play({
    onShow: (s, vote) => {
      if (s.phase === "voting") {
        vote("a", "1");
        vote("b", "1");
      }
      if (s.phase === "timesup") {
        vote("b", "2");
        vote("late", "2");
      }
      if (s.phase === "result") {
        vote("a", "2");
        vote("too late", "1");
      }
    },
  });
  assert.deepEqual(phases, ["intro", "voting", "timesup", "result", "gameover"]);
  assert.deepEqual(result.votes, [1, 2]);
  assert.equal(result.winner, 1);
  // The overlay keeps up while late votes come in.
  assert.deepEqual(tallies.filter((t) => t.phase === "timesup").at(-1)!.update.votes, [1, 2]);
  assert.deepEqual(
    saved[0]!.votes.map((v) => [v.participant.displayName, v.choice]),
    [
      ["a", "1"],
      ["b", "2"],
      ["late", "2"],
    ],
  );
});

test("a change of vote alone is sent to the overlay", async () => {
  const { tallies } = await play({
    onShow: (s, vote) => {
      if (s.phase === "voting") vote("a", "1");
      if (s.phase === "timesup") vote("a", "2");
    },
  });
  assert.deepEqual(
    tallies.filter((t) => t.update.totalVotes > 0).map((t) => t.update.votes),
    [
      [1, 0],
      [0, 1],
    ],
  );
});

test("a hidden vote split stays hidden through the grace period", async () => {
  const { shown, tallies, result } = await play({
    hidePercentages: true,
    onShow: (s, vote) => void (s.phase === "voting" && vote("a", "1")),
  });
  const timesUp = shown.find((s) => s.phase === "timesup")!;
  assert.equal(timesUp.votes, null);
  assert.equal(timesUp.percents, null);
  assert.equal(timesUp.totalVotes, 1);
  assert.ok(tallies.every((t) => t.update.votes === null && t.update.percents === null));
  assert.deepEqual(result.votes, [1, 0]);
});

test("a tie is only settled once the grace period is over", async () => {
  const { phases } = await play({ mode: "elimination", onShow: () => {} });
  assert.deepEqual(phases, ["intro", "voting", "timesup", "tiebreak", "result", "gameover"]);
});
