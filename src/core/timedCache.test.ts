import assert from "node:assert/strict";
import { test } from "node:test";
import { TimedCache } from "./timedCache.js";

test("keeps a result for its time, per key, and shares a lookup under way", async () => {
  const cache = new TimedCache<number>();
  let loads = 0;
  const load = async () => ({ value: ++loads, ttlMs: 60_000 });
  const both = await Promise.all([cache.get("a", load), cache.get("a", load)]);
  assert.deepEqual(both, [1, 1]);
  assert.equal(await cache.get("b", load), 2);
  assert.equal(await cache.get("a", load), 1);
  assert.equal(await cache.get("a", load, Date.now() + 61_000), 3);
});

test("doesn't keep a lookup that failed", async () => {
  const cache = new TimedCache<number>();
  await assert.rejects(cache.get("a", () => Promise.reject(new Error("no"))));
  assert.equal(await cache.get("a", async () => ({ value: 1, ttlMs: 1000 })), 1);
});
