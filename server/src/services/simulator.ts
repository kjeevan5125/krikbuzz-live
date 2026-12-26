/**
 * Keeps live matches moving for as long as the server process runs. No browser is
 * involved. Every instance runs this loop, but only the lease holder bowls; the
 * others keep asking and take over within a few seconds if the holder dies.
 */
import type { Matches } from './matches.js';

export class Simulator {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private running: Promise<void> = Promise.resolve();
  status = { ballsBowled: 0, lastBallAt: null as string | null, lastError: null as string | null, holdsLease: false };

  constructor(private matches: Matches, private holder: string, private intervalMs: number) {}

  start() {
    this.schedule(Date.now());
  }

  /** Targets fixed points in time, so a slow transaction does not push every later ball back. */
  private schedule(due: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.tick().finally(() => {
        const next = due + this.intervalMs;
        this.schedule(next < Date.now() ? Date.now() : next);
      });
    }, Math.max(0, due - Date.now()));
  }

  private async tick() {
    try {
      const live = (await this.matches.list()).filter((m) => m.live);
      // The small gap guard stops a new leader from bowling on top of the old one's last ball.
      const results = await Promise.allSettled(live.map((m) => this.matches.bowl(m.id, this.holder, this.intervalMs * 0.5)));
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
      const bowled = results.filter((r) => r.status === 'fulfilled' && r.value).length;
      this.status.holdsLease = bowled > 0;
      if (bowled) {
        this.status.ballsBowled += bowled;
        this.status.lastBallAt = new Date().toISOString();
        this.status.lastError = null;
      }
    } catch (err) {
      // Never let one failure end the loop. The next tick is the retry.
      this.status.lastError = (err as Error).message;
      console.error('[simulator]', (err as Error).message);
    }
  }

  /** Hands the lease over at once, so a deploy does not leave an 8 second hole in the match. */
  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
    await this.matches.releaseLeases(this.holder).catch(() => {});
  }
}
