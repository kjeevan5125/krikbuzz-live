/** Sliding window limiter. Shared through Redis when there is one, otherwise held in this process. */
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { ApiError } from '../errors.js';

const SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1] - ARGV[2])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then
  return {redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2], 0}
end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return {'', redis.call('ZCARD', KEYS[1])}`;

export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private redis: Redis | null) {}

  /** Records one attempt and returns how many are now in the window, or throws 429 with the time until the oldest one leaves it. */
  async take(key: string, limit: number, windowMs: number, message: string): Promise<number> {
    const now = Date.now();
    let oldest: number | null = null;
    let count = 0;
    let decided = false;
    if (this.redis?.status === 'ready') {
      try {
        const [first, size] = (await this.redis.eval(SCRIPT, 1, `rl:${key}`, now, windowMs, limit, randomUUID())) as [string, number];
        oldest = first ? Number(first) : null;
        count = size;
        decided = true;
      } catch { /* fall back to local memory */ }
    }
    if (!decided) {
      const recent = (this.hits.get(key) ?? []).filter((t) => t > now - windowMs);
      if (recent.length >= limit) oldest = recent[0];
      else recent.push(now);
      count = recent.length;
      this.hits.set(key, recent);
      if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.at(-1)! < now - 600_000) this.hits.delete(k);
    }
    if (oldest !== null) {
      const wait = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      throw new ApiError(429, 'TOO_MANY_REQUESTS', `${message} Try again in ${wait} second${wait === 1 ? '' : 's'}.`, { 'Retry-After': String(wait) });
    }
    return count;
  }
}
