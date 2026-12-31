import { test } from "node:test";
import assert from "node:assert/strict";
import { distinctSongs, songKey } from "./titles.js";

test("lists a song once, whichever versions of it there are", () => {
  assert.deepEqual(
    distinctSongs([
      "SHEESH (Remix) (Live Version)",
      "SHEESH",
      "WA DA DA (Japanese version)",
      "Icarus (G-high Remix)",
      "NEMONEMO - Japanese Ver. -",
      "BATTER UP -JP Version",
      "2 Different Tears (Backing Track)",
      "It Hurts (아파) [slow]",
      "Hidden Song Inst.",
      "WA DA DA - From THE FIRST TAKE",
      "Icarus",
    ]),
    [
      "SHEESH",
      "WA DA DA",
      "Icarus",
      "NEMONEMO",
      "BATTER UP",
      "2 Different Tears",
      "It Hurts (아파)",
      "Hidden Song",
    ],
  );
});

test("leaves out intros and the like", () => {
  assert.deepEqual(distinctSongs(["Intro : Bouncy", "Outro", "Interlude: Dream"]), []);
});

test("keeps songs whose titles only look like versions", () => {
  const titles = [
    "깨어 (Are You Alive)",
    "Alcohol-Free",
    "Live My Life",
    "Roly-Poly in 코파카바나",
    "Remix",
    "f(x)",
  ];
  assert.deepEqual(distinctSongs(titles), titles);
});

test("leaves out credits, and lists a song once", () => {
  assert.deepEqual(
    distinctSongs([
      "Strategy",
      "Strategy (feat. Megan Thee Stallion)",
      "Flower Way (Prod. By ZICO)",
      "Barbie Dreams (feat. Kaliii) [From Barbie The Album]",
      "TAKEDOWN (JEONGYEON, JIHYO, CHAEYOUNG)",
      "Lovesick feat. Someone",
    ]),
    ["Strategy", "Flower Way", "Barbie Dreams", "TAKEDOWN (JEONGYEON, JIHYO, CHAEYOUNG)", "Lovesick"],
  );
});

test("never gives an empty title or key, and shortens very long ones", () => {
  assert.deepEqual(distinctSongs(["", "  ", "(feat. X)"]), ["(feat. X)"]);
  assert.equal(songKey("?!"), "?!");
  assert.equal(songKey("소원을말해봐 (Genie)"), songKey("소원을 말해봐"));
  assert.equal([...distinctSongs(["a".repeat(200)])[0]!].length, 60);
});
