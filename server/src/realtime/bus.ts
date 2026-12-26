/**
 * Carries events between server instances. With no REDIS_URL it is an in-process
 * emitter. With Redis, local handlers still run first and directly, so a Redis
 * outage can never stop the instance that bowled the ball from updating its own fans.
 */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { BallMessage, MatchView } from '../cricket/view.js';

export type BusEvent =
  | { kind: 'ball'; matchId: string; ball: BallMessage; state: MatchView }
  | { kind: 'commentary'; matchId: string; lines: { ballSeq: number; text: string }[] }
  /** Anything that is simply forwarded to every fan of the match. */
  | { kind: 'fanout'; matchId: string; message: { type: string } & Record<string, unknown> }
  | { kind: 'presence'; instance: string; counts: Record<string, number> };

const CHANNEL = 'krikbuzz:events';

export class Bus {
  readonly instance = randomUUID().slice(0, 8);
  private handlers: ((e: BusEvent) => void)[] = [];
  readonly redis: Redis | null = null;
  private sub: Redis | null = null;

  constructor(redisUrl: string | null) {
    if (!redisUrl) return;
    const options = { maxRetriesPerRequest: 1, enableOfflineQueue: true, retryStrategy: (n: number) => Math.min(n * 200, 3000) };
    this.redis = new Redis(redisUrl, options);
    this.sub = new Redis(redisUrl, { ...options, maxRetriesPerRequest: null });
    for (const c of [this.redis, this.sub]) c.on('error', (e) => console.error('[redis]', e.message));
    this.sub.subscribe(CHANNEL).catch((e) => console.error('[redis] subscribe failed:', e.message));
    this.sub.on('message', (_channel, raw) => {
      const { from, event } = JSON.parse(raw) as { from: string; event: BusEvent };
      if (from !== this.instance) this.emit(event);
    });
  }

  onEvent(handler: (e: BusEvent) => void) {
    this.handlers.push(handler);
  }

  publish(event: BusEvent) {
    this.emit(event);
    if (this.redis?.status === 'ready')
      this.redis.publish(CHANNEL, JSON.stringify({ from: this.instance, event })).catch((e) => console.error('[redis] publish failed:', e.message));
  }

  private emit(event: BusEvent) {
    for (const h of this.handlers) h(event);
  }

  close() {
    this.redis?.disconnect();
    this.sub?.disconnect();
  }
}
