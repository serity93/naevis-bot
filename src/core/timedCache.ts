// Keeps the result of a slow lookup for a while. Calls made while one is under
// way share it rather than starting another.
export class TimedCache<T> {
  private readonly entries = new Map<string, { value: Promise<T>; until: number }>();

  // load says how long its result may be kept, so a failure can be tried again
  // sooner than a success.
  get(key: string, load: () => Promise<{ value: T; ttlMs: number }>, now = Date.now()): Promise<T> {
    const known = this.entries.get(key);
    if (known && known.until > now) return known.value;

    const finish = ({ value, ttlMs }: { value: T; ttlMs: number }) => {
      entry.until = Date.now() + ttlMs;
      return value;
    };
    const fail = (err: unknown) => {
      this.entries.delete(key);
      throw err;
    };
    // Kept for as long as the lookup takes, then for as long as it says.
    const entry: { value: Promise<T>; until: number } = { value: load().then(finish, fail), until: Infinity };
    this.entries.set(key, entry);
    return entry.value;
  }
}
