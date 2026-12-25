/** Fixed-window counter held in process memory; sufficient for the single API replica in this release. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  blocked(key: string): boolean {
    const h = this.hits.get(key);
    return h !== undefined && h.resetAt > this.now() && h.count >= this.max;
  }

  /** Records a hit and returns false once the window is over budget. */
  hit(key: string): boolean {
    const now = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || h.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return this.max >= 1;
    }
    h.count += 1;
    return h.count <= this.max;
  }

  clear(key: string) {
    this.hits.delete(key);
  }
}
