import type { Db } from '../db.js';
import { transaction } from '../db.js';
import { overStatus, type Bucket } from '../cricket/engine.js';
import { ApiError } from '../errors.js';

const COLUMNS = `id, round, innings, over_no AS "over", bucket, status, actual_runs AS "actualRuns", points, created_at AS "createdAt"`;

export class Predictions {
  constructor(private db: Db) {}

  /**
   * FOR SHARE on the match row waits for a delivery that is being written and blocks the next
   * one until this commits. So "has the over begun?" and the insert see the same truth, and a
   * prediction can never slip in behind the first ball. The unique constraint stops duplicates.
   */
  async place(matchId: string, userId: number, p: { innings: number; over: number; bucket: Bucket }) {
    return transaction(this.db, async (tx) => {
      const { rows } = await tx.query('SELECT state, overs_limit FROM matches WHERE id = $1 FOR SHARE', [matchId]);
      if (!rows[0]) throw new ApiError(404, 'MATCH_NOT_FOUND', 'There is no match with that id.');
      const status = overStatus(rows[0].state, p.innings, p.over, rows[0].overs_limit);
      if (status === 'invalid') throw new ApiError(400, 'INVALID_OVER', `Overs run from 0 to ${rows[0].overs_limit - 1} in innings 1 and 2.`);
      if (status === 'locked') throw new ApiError(409, 'OVER_LOCKED', 'That over has already started, so predictions for it are locked.');
      const saved = await tx.query(
        `INSERT INTO predictions (match_id, user_id, round, innings, over_no, bucket) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT ON CONSTRAINT one_prediction_per_over DO NOTHING RETURNING ${COLUMNS}`,
        [matchId, userId, rows[0].state.round, p.innings, p.over, p.bucket]);
      if (!saved.rows[0]) throw new ApiError(409, 'ALREADY_PREDICTED', 'You have already predicted this over. Predictions cannot be changed.');
      return saved.rows[0];
    });
  }

  async mine(matchId: string, userId: number) {
    const { rows } = await this.db.query(
      `SELECT ${COLUMNS} FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 30`, [matchId, userId]);
    return rows;
  }

  /** `round` limits the table to one game. Without it, every game of the demo counts. */
  async leaderboard(matchId: string, round: number | null) {
    const { rows } = await this.db.query(
      `SELECT rank() OVER (ORDER BY sum(p.points) DESC)::int AS rank, u.id AS "userId", u.name, sum(p.points)::int AS points,
              count(*) FILTER (WHERE p.status = 'scored')::int AS predictions, count(*) FILTER (WHERE p.points = 10)::int AS correct
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1 AND ($2::int IS NULL OR p.round = $2)
       GROUP BY u.id HAVING count(*) FILTER (WHERE p.status <> 'void') > 0
       ORDER BY points DESC, correct DESC, u.name LIMIT 50`, [matchId, round]);
    return rows;
  }
}
