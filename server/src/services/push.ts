/** Web push for wickets. A subscription covers one game, so nobody is buzzed all night by a match that never ends. */
import * as webpush from 'web-push';
import type { Db } from '../db.js';
import { ballMessage } from '../cricket/view.js';
import type { Matches } from './matches.js';

export class Push {
  publicKey: string | null = null;
  constructor(private db: Db, private matches: Matches) {}

  async start() {
    // Keys are made once and shared by all instances through the database.
    await this.db.query(`INSERT INTO app_settings (key, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING`, [JSON.stringify(webpush.generateVAPIDKeys())]);
    const { rows } = await this.db.query(`SELECT value FROM app_settings WHERE key = 'vapid'`);
    webpush.setVapidDetails('https://github.com/kjeevan5125/krikbuzz-live', rows[0].value.publicKey, rows[0].value.privateKey);
    this.publicKey = rows[0].value.publicKey;
    this.matches.onBowled((b) => {
      if (b.row.wicketKind) {
        const m = ballMessage(b.match.id, b.match.teams, b.row);
        void this.send(b.match.id, b.row.round, {
          title: `Wicket! ${m.battingTeam} ${m.score.runs}/${m.score.wickets} (${m.score.overs})`, body: m.commentary, url: `/match/${b.match.id}`,
        }).catch((e) => console.error('[push]', e.message));
      }
      if (b.gameEnded) void this.db.query('DELETE FROM push_subscriptions WHERE match_id = $1 AND round <= $2', [b.match.id, b.gameEnded.round]).catch(() => {});
    });
  }

  async subscribe(matchId: string, subscription: { endpoint: string }) {
    const match = await this.matches.get(matchId);
    await this.db.query(
      `INSERT INTO push_subscriptions (endpoint, match_id, round, subscription) VALUES ($1,$2,$3,$4)
       ON CONFLICT (endpoint) DO UPDATE SET match_id = excluded.match_id, round = excluded.round, subscription = excluded.subscription`,
      [subscription.endpoint, matchId, match.state.round, JSON.stringify(subscription)]);
    return { round: match.state.round };
  }
  async unsubscribe(endpoint: string) {
    await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
  }

  private async send(matchId: string, round: number, payload: object) {
    const { rows } = await this.db.query('SELECT endpoint, subscription FROM push_subscriptions WHERE match_id = $1 AND round = $2 LIMIT 500', [matchId, round]);
    await Promise.allSettled(rows.map(async (r) => {
      try {
        await webpush.sendNotification(r.subscription, JSON.stringify(payload), { TTL: 60, urgency: 'high', timeout: 5000 });
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await this.unsubscribe(r.endpoint);
      }
    }));
  }
}
