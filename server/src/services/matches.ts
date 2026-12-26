/**
 * The only code that writes balls. One transaction per delivery does everything:
 * lock the match row, take the next sequence number, store the ball, save the new
 * state and score finished predictions. Either all of it happens or none of it does.
 */
import type { Db, Tx } from '../db.js';
import { transaction } from '../db.js';
import { applyDelivery, scorePrediction, type Bucket, type Teams } from '../cricket/engine.js';
import { generateDelivery } from '../cricket/generate.js';
import type { ApplyResult, BallRow, MatchState } from '../cricket/types.js';
import { ballMessage, inningsView, matchView, type MatchRecord } from '../cricket/view.js';
import { templateHighlights } from '../ai/highlights.js';
import type { Bus } from '../realtime/bus.js';
import { ApiError } from '../errors.js';

const LEASE_MS = 8000;
const BALL_COLUMNS = `seq, round, bowled_at, innings, over_no, ball_no, batter_runs, extras, batter_id, non_striker_id, bowler_id,
  out_id, fielder_id, score_runs, score_wickets, score_legal_balls, target, is_legal, extra_type, wicket_kind, length, shot, zone, ai_commentary`;

const toBall = (r: any): BallRow => ({
  seq: r.seq, round: r.round, bowledAt: r.bowled_at, innings: r.innings, over: r.over_no, ball: r.ball_no,
  batterRuns: r.batter_runs, extras: r.extras, batterId: r.batter_id, nonStrikerId: r.non_striker_id, bowlerId: r.bowler_id,
  outId: r.out_id, fielderId: r.fielder_id, scoreRuns: r.score_runs, scoreWickets: r.score_wickets, scoreLegalBalls: r.score_legal_balls,
  target: r.target, isLegal: r.is_legal, extraType: r.extra_type, wicketKind: r.wicket_kind,
  length: r.length, shot: r.shot, zone: r.zone, aiCommentary: r.ai_commentary,
});

const toMatch = (r: any): MatchRecord => ({
  id: r.id, title: r.title, venue: r.venue, teams: r.teams, oversLimit: r.overs_limit, permanent: r.permanent,
  live: r.live, lastSeq: r.last_seq, lastBallAt: r.last_ball_at, state: { ...r.state, first: r.first_innings },
});

export interface BowledBall extends ApplyResult {
  match: MatchRecord;
  row: BallRow;
}

/** Recent durations, kept small, for the admin page. */
export class Timings {
  private recent: number[] = [];
  worst = 0;
  add(ms: number) {
    this.recent.push(ms);
    if (this.recent.length > 1000) this.recent.shift();
    this.worst = Math.max(this.worst, ms);
  }
  view() {
    const s = [...this.recent].sort((a, b) => a - b);
    const at = (p: number) => Math.round(s[Math.floor((s.length - 1) * p)] ?? 0);
    return { median: at(0.5), p99: at(0.99), worst: Math.round(this.worst) };
  }
}

export class Matches {
  /** How long each ball took to be stored, and to be stored and written to every local socket. */
  timings = { store: new Timings(), storeAndSend: new Timings() };
  private listeners: ((b: BowledBall) => void)[] = [];
  /** Squads never change, so they are read once. */
  private teams = new Map<string, Teams>();
  /** The match as this instance last wrote it. Used only when its seq still equals the locked row's. */
  private written = new Map<string, MatchRecord>();

  constructor(private db: Db, private bus: Bus, private rng: () => number = Math.random) {}

  /** For slow follow-up work such as AI and push. Runs after commit and after the broadcast. */
  onBowled(listener: (b: BowledBall) => void) {
    this.listeners.push(listener);
  }

  async list(): Promise<MatchRecord[]> {
    const { rows } = await this.db.query('SELECT * FROM matches ORDER BY permanent DESC, id');
    return rows.map(toMatch);
  }

  async liveIds(): Promise<string[]> {
    const { rows } = await this.db.query({ name: 'live-ids', text: 'SELECT id FROM matches WHERE live' });
    return rows.map((r) => r.id);
  }

  async get(id: string): Promise<MatchRecord> {
    const { rows } = await this.db.query('SELECT * FROM matches WHERE id = $1', [id]);
    if (!rows[0]) throw new ApiError(404, 'MATCH_NOT_FOUND', 'There is no match with that id.');
    return toMatch(rows[0]);
  }

  async teamsOf(id: string): Promise<Teams> {
    let teams = this.teams.get(id);
    if (!teams) this.teams.set(id, (teams = (await this.get(id)).teams));
    return teams;
  }

  async ballsAfter(id: string, since: number, limit: number): Promise<BallRow[]> {
    const { rows } = await this.db.query(
      `SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`, [id, since, limit]);
    return rows.map(toBall);
  }

  async lastSeq(id: string): Promise<number> {
    const { rows } = await this.db.query('SELECT last_seq FROM matches WHERE id = $1', [id]);
    return rows[0]?.last_seq ?? 0;
  }

  async overBalls(id: string, round: number, innings: number, over: number, lastSeq: number): Promise<BallRow[]> {
    // The seq bound keeps this on the primary key instead of needing another index.
    const { rows } = await this.db.query(
      `SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND seq > $2 AND round = $3 AND innings = $4 AND over_no = $5 ORDER BY seq`,
      [id, lastSeq - 60, round, innings, over]);
    return rows.map(toBall);
  }

  /**
   * Bowls one ball. Automatic workers pass `holder`, and the lease is checked and renewed
   * inside the same transaction, so a worker that was paused and has lost its lease
   * cannot write. Returns null when another worker owns the match.
   */
  async bowl(id: string, holder?: string, minGapMs = 0): Promise<BowledBall | null> {
    const started = performance.now();
    const bowled = await transaction(this.db, async (tx) => {
      // Only small columns are read on every ball. The full record is about 5 KB, and at 34,000
      // balls a day re-reading and re-sending it would use up a free host's monthly traffic.
      const { rows } = await tx.query({
        name: 'lock-match', values: [id],
        text: 'SELECT live, last_seq, extract(epoch FROM clock_timestamp() - last_ball_at) * 1000 AS idle_ms FROM matches WHERE id = $1 FOR UPDATE',
      });
      if (!rows[0]) throw new ApiError(404, 'MATCH_NOT_FOUND', 'There is no match with that id.');
      if (holder !== undefined) {
        if (!rows[0].live || !(await this.takeLease(tx, id, holder))) return null;
        if (rows[0].idle_ms !== null && Number(rows[0].idle_ms) < minGapMs) return null;
      }
      const known = this.written.get(id);
      const match: MatchRecord = known?.lastSeq === rows[0].last_seq
        ? { ...known!, live: rows[0].live }
        : toMatch((await tx.query('SELECT * FROM matches WHERE id = $1', [id])).rows[0]);
      const delivery = generateDelivery(match.state, match.teams, match.oversLimit, this.rng);
      const result = applyDelivery(match.state, delivery, match.teams, match.oversLimit, this.rng);
      const row = await this.store(tx, match, result);
      return { ...result, match, row };
    });
    if (!bowled) return null;
    this.written.set(id, bowled.match); // After commit, so a rolled back ball is never remembered.
    this.timings.store.add(performance.now() - started);
    this.bus.publish({ kind: 'ball', matchId: id, ball: ballMessage(id, bowled.match.teams, bowled.row), state: matchView(bowled.match) });
    this.timings.storeAndSend.add(performance.now() - started);
    for (const listener of this.listeners) listener(bowled);
    return bowled;
  }

  private async takeLease(tx: Tx, id: string, holder: string) {
    const { rowCount } = await tx.query({
      name: 'take-lease', values: [id, holder, LEASE_MS],
      text: `INSERT INTO sim_leases (match_id, holder, expires_at) VALUES ($1, $2, clock_timestamp() + $3 * interval '1 millisecond')
       ON CONFLICT (match_id) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
       WHERE sim_leases.holder = excluded.holder OR sim_leases.expires_at < clock_timestamp()`,
    });
    return rowCount === 1;
  }

  releaseLeases(holder: string) {
    return this.db.query('DELETE FROM sim_leases WHERE holder = $1', [holder]);
  }

  private async store(tx: Tx, match: MatchRecord, r: ApplyResult): Promise<BallRow> {
    const seq = match.lastSeq + 1;
    const b = r.ball;
    const { rows } = await tx.query({
      name: 'store-ball',
      text: `INSERT INTO balls (match_id, seq, round, innings, over_no, ball_no, batter_runs, extras, batter_id, non_striker_id, bowler_id,
         out_id, fielder_id, score_runs, score_wickets, score_legal_balls, target, is_legal, extra_type, wicket_kind, length, shot, zone, bowled_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23, clock_timestamp()) RETURNING bowled_at`,
      values: [match.id, seq, b.round, b.innings, b.over, b.ball, b.batterRuns, b.extras, b.batterId, b.nonStrikerId, b.bowlerId,
        b.outId, b.fielderId, b.scoreRuns, b.scoreWickets, b.scoreLegalBalls, b.target, b.isLegal, b.extraType, b.wicketKind, b.length, b.shot, b.zone],
    });
    const bowledAt: Date = rows[0].bowled_at;
    const { first, ...state } = r.state;
    await tx.query({
      name: 'save-state', text: 'UPDATE matches SET last_seq = $2, last_ball_at = $3, state = $4 WHERE id = $1',
      values: [match.id, seq, bowledAt, JSON.stringify(state)],
    });
    if (r.inningsEnded) await tx.query('UPDATE matches SET first_innings = $2 WHERE id = $1', [match.id, first && JSON.stringify(first)]);

    if (r.overEnded) await this.scoreOver(tx, match.id, r.overEnded);
    if (r.inningsEnded) {
      const { round, innings, score } = r.inningsEnded;
      // Overs that will now never be bowled cannot be won or lost.
      await tx.query(
        `UPDATE predictions SET status = 'void' WHERE match_id = $1 AND round = $2 AND innings = $3 AND status = 'pending'`,
        [match.id, round, innings]);
      const card = inningsView(score, match.teams);
      await tx.query(
        `INSERT INTO innings_summaries (match_id, round, innings, scorecard, result, highlights) VALUES ($1,$2,$3,$4,$5,$6)`,
        [match.id, round, innings, JSON.stringify(card), r.gameEnded?.text ?? null, JSON.stringify(templateHighlights(card))]);
    }
    match.lastSeq = seq;
    match.lastBallAt = bowledAt;
    match.state = r.state as MatchState;
    return { ...b, seq, bowledAt, aiCommentary: null };
  }

  private async scoreOver(tx: Tx, id: string, o: NonNullable<ApplyResult['overEnded']>) {
    const points = (b: Bucket) => scorePrediction(b, o.runs);
    await tx.query(
      `UPDATE predictions SET status = 'scored', actual_runs = $5,
         points = CASE bucket WHEN '0-5' THEN $6::int WHEN '6-10' THEN $7::int ELSE $8::int END
       WHERE match_id = $1 AND round = $2 AND innings = $3 AND over_no = $4 AND status = 'pending'`,
      [id, o.round, o.innings, o.over, o.runs, points('0-5'), points('6-10'), points('11+')]);
  }

  async setLive(id: string, live: boolean) {
    const match = await this.get(id);
    if (match.permanent && !live) throw new ApiError(409, 'PERMANENT_MATCH', 'The demo match always runs and cannot be paused.');
    await this.db.query('UPDATE matches SET live = $2 WHERE id = $1', [id, live]);
    match.live = live;
    this.bus.publish({ kind: 'fanout', matchId: id, message: { type: 'state', state: matchView(match) } });
    return match;
  }

  async saveCommentary(id: string, lines: { ballSeq: number; text: string }[]) {
    await this.db.query(
      `UPDATE balls SET ai_commentary = x.text FROM unnest($2::int[], $3::text[]) AS x(seq, text) WHERE match_id = $1 AND balls.seq = x.seq`,
      [id, lines.map((l) => l.ballSeq), lines.map((l) => l.text)]);
    this.bus.publish({ kind: 'commentary', matchId: id, lines });
  }

  async summaries(id: string, limit = 6) {
    const { rows } = await this.db.query(
      `SELECT round, innings, scorecard, result, highlights, source, created_at AS "createdAt"
       FROM innings_summaries WHERE match_id = $1 ORDER BY round DESC, innings DESC LIMIT $2`, [id, limit]);
    return rows;
  }

  async saveSummary(id: string, round: number, innings: number, highlights: string[]) {
    await this.db.query(
      `UPDATE innings_summaries SET highlights = $4, source = 'ai' WHERE match_id = $1 AND round = $2 AND innings = $3`,
      [id, round, innings, JSON.stringify(highlights)]);
  }
}
