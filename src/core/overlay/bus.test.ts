import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { overlayBus, PULL_TIMING, type OverlayEvent, type OverlayPullEvent } from "./bus.js";

const pull = (text: string): OverlayPullEvent => ({
  type: "pull",
  text,
  pulledBy: "viewer",
  mediaUrl: null,
  mimeType: null,
  note: null,
  rarity: { key: "COMMON", label: "COMMON", stars: 1, color: "#fff" },
  ...PULL_TIMING,
});

test("pulls wait while a game holds the overlay, then play in order", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const seen: OverlayEvent[] = [];
  const unsubscribe = overlayBus.subscribe((e) => seen.push(e));
  try {
    const release = overlayBus.holdPulls();
    const first = overlayBus.queuePull(pull("first"));
    const second = overlayBus.queuePull(pull("second"));
    assert.equal(first.deferred, true);
    assert.equal(seen.length, 0, "nothing reaches the overlay during the game");

    let revealed = 0;
    void first.revealed.then(() => revealed++);
    void second.revealed.then(() => revealed++);

    release();
    assert.deepEqual(
      seen.map((e) => (e.type === "pull" ? e.text : e.type)),
      ["first", "second"],
    );

    // The first reveals after one drum roll, the second a whole pull later.
    mock.timers.tick(PULL_TIMING.drumrollMs);
    await Promise.resolve();
    assert.equal(revealed, 1);
    mock.timers.tick(PULL_TIMING.revealMs + PULL_TIMING.exitMs + PULL_TIMING.drumrollMs - 1);
    await Promise.resolve();
    assert.equal(revealed, 1);
    mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(revealed, 2);

    // With the hold gone, pulls go straight out again.
    const later = overlayBus.queuePull(pull("later"));
    assert.equal(later.deferred, false);
    assert.equal(seen.length, 3);
  } finally {
    unsubscribe();
    mock.timers.reset();
  }
});

test("a newly connected overlay catches up on the game screen", () => {
  assert.deepEqual(overlayBus.catchUp(), [{ type: "game", state: null }]);
});
