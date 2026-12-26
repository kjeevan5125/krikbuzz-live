import pg from 'pg';
import { newGame, type Teams } from './cricket/engine.js';
import { buildTeam } from './cricket/squads.js';
import { SCHEMA } from './schema.js';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function createPool(url: string, ssl: boolean): Db {
  const pool = new pg.Pool({
    connectionString: url.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, ''),
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
    max: 6,
    connectionTimeoutMillis: 8000,
    // Connections stay open. Making a new one to a managed database takes several encrypted
    // round trips, and that must never happen in the middle of a ball.
    idleTimeoutMillis: 0,
    keepAlive: true,
    statement_timeout: 10000,
    // statement_timeout is enforced by the database, so it cannot help when the network goes silent.
    // This one is enforced here. Without it, one lost reply would stop the simulator for good.
    query_timeout: 5000,
  });
  // An idle connection dropping must not crash the process; the pool replaces it.
  pool.on('error', (err) => console.error('[db] idle client error:', err.message));
  return pool;
}

export async function transaction<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  let broken: Error | undefined;
  try {
    await tx.query('BEGIN');
    const result = await work(tx);
    await tx.query('COMMIT');
    return result;
  } catch (err) {
    // After a timeout the connection is not coming back. Postgres rolls back when it is dropped.
    if (/timeout/i.test((err as Error).message)) broken = err as Error;
    else await tx.query('ROLLBACK').catch((e) => (broken = e));
    throw err;
  } finally {
    tx.release(broken);
  }
}

export async function migrate(db: Db) {
  await transaction(db, async (tx) => {
    // Two instances booting together must not race each other through the DDL.
    await tx.query('SELECT pg_advisory_xact_lock(727274)');
    await tx.query(SCHEMA);
    const seeds = [
      { id: 'demo', title: 'Always live demo match', venue: 'Rock Garden Stadium, Hyderabad', teams: [buildTeam('DEC', 0), buildTeam('KNK', 1)] as Teams, permanent: true },
      { id: 'exhibition', title: 'Exhibition match', venue: 'Backwater Oval, Kochi', teams: [buildTeam('MLB', 0), buildTeam('THR', 1)] as Teams, permanent: false },
    ];
    for (const m of seeds) {
      await tx.query(
        `INSERT INTO matches (id, title, venue, teams, overs_limit, permanent, live, state)
         VALUES ($1, $2, $3, $4, 20, $5, $5, $6) ON CONFLICT (id) DO NOTHING`,
        [m.id, m.title, m.venue, JSON.stringify(m.teams), m.permanent, JSON.stringify(newGame(1, m.teams, 20, Math.random))],
      );
    }
  });
}
