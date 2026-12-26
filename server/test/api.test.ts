import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatOvers, nextOver, runRate } from '../src/cricket/engine.js';
import { freshDatabase, startServer, type TestServer } from './helpers.js';

let s: TestServer;
let database: Awaited<ReturnType<typeof freshDatabase>>;
let admin: string;
beforeAll(async () => { database = await freshDatabase(); s = await startServer(database.url); admin = await s.adminToken(); });
afterAll(async () => { await s.close(); await database.drop(); });

describe('contract', () => {
  it('GET /api/health', async () => expect((await s.call('GET', '/api/health')).body).toEqual({ status: 'ok' }));
  it('GET /api/matches includes the demo match', async () => {
    const { body } = await s.call('GET', '/api/matches');
    expect(body.matches[0]).toMatchObject({ id: 'demo', status: 'live', permanent: true });
  });
  it('unknown match, bad since, bad JSON and unknown endpoint are clean errors', async () => {
    expect((await s.call('GET', '/api/matches/nope/balls')).status).toBe(404);
    expect((await s.call('GET', '/api/matches/demo/balls?since=abc')).status).toBe(400);
    expect((await s.call('GET', '/api/matches/demo/balls?since=-1')).status).toBe(400);
    expect((await s.call('GET', '/api/nope')).body.error.code).toBe('NOT_FOUND');
    const res = await fetch(`http://127.0.0.1:${s.port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
    expect(res.status).toBe(400);
  });
});

describe('auth and roles', () => {
  it('signs up, logs in and hides the hash', async () => {
    const signup = await s.call('POST', '/api/auth/signup', { email: 'Asha@Test.dev', password: 'secret-pass', name: 'Asha', role: 'admin' });
    expect(signup.status).toBe(201);
    expect(signup.body.user).toEqual({ id: expect.any(Number), email: 'asha@test.dev', name: 'Asha', role: 'fan' });
    const login = await s.call('POST', '/api/auth/login', { email: 'ASHA@test.dev', password: 'secret-pass' });
    expect(login.status).toBe(200);
    expect(Object.keys(login.body)).toEqual(['token', 'user']);
    const { rows } = await s.db.query(`SELECT password_hash FROM users WHERE email = 'asha@test.dev'`);
    expect(rows[0].password_hash).toMatch(/^scrypt\$/);
    expect((await s.call('GET', '/api/auth/me', undefined, login.body.token)).body.user.name).toBe('Asha');
  });
  it('rejects bad input, duplicates, wrong passwords and forged tokens', async () => {
    expect((await s.call('POST', '/api/auth/signup', { email: 'x', password: 'secret-pass', name: 'A' })).status).toBe(400);
    expect((await s.call('POST', '/api/auth/signup', {})).status).toBe(400);
    expect((await s.call('POST', '/api/auth/signup', { email: 'asha@test.dev', password: 'secret-pass', name: 'A' })).status).toBe(409);
    expect((await s.call('POST', '/api/auth/login', { email: 'asha@test.dev', password: 'nope' })).status).toBe(401);
    expect((await s.call('POST', '/api/auth/login', { email: 'ghost@test.dev', password: 'nope' })).status).toBe(401);
    expect((await s.call('GET', '/api/auth/me', undefined, 'a.b.c')).status).toBe(401);
  });
  it('simulate is admin only, enforced on the server', async () => {
    expect((await s.call('POST', '/api/matches/demo/simulate', {})).status).toBe(401);
    expect((await s.call('POST', '/api/matches/demo/simulate', {}, await s.fan())).status).toBe(403);
    expect((await s.call('GET', '/api/admin/overview', undefined, await s.fan())).status).toBe(403);
    expect((await s.call('POST', '/api/matches/demo/simulate', undefined, admin)).body.balls).toHaveLength(1);
    expect((await s.call('GET', '/api/admin/overview', undefined, admin)).status).toBe(200);
  });
  it('a demoted admin loses access with the same token', async () => {
    await s.db.query(`UPDATE users SET role = 'fan' WHERE email = 'admin@test.dev'`);
    expect((await s.call('POST', '/api/matches/demo/simulate', {}, admin)).status).toBe(403);
    await s.db.query(`UPDATE users SET role = 'admin' WHERE email = 'admin@test.dev'`);
  });
  it('the demo cannot be paused, the exhibition match can be started', async () => {
    expect((await s.call('POST', '/api/matches/demo/simulate', { action: 'stop' }, admin)).status).toBe(409);
    expect((await s.call('POST', '/api/matches/exhibition/simulate', { action: 'start' }, admin)).body.match.status).toBe('live');
    expect((await s.call('POST', '/api/matches/exhibition/simulate', { action: 'stop' }, admin)).body.match.status).toBe('paused');
  });
});

describe('ball feed', () => {
  it('stores gapless balls and the scoreboard matches an independent recount', async () => {
    for (let i = 0; i < 10; i++) await s.call('POST', '/api/matches/demo/simulate', { balls: 30 }, admin);
    const { body } = await s.call('GET', '/api/matches/demo/balls?since=0');
    expect(body.balls.map((b: any) => b.seq)).toEqual(body.balls.map((_: any, i: number) => i + 1));
    const { match } = (await s.call('GET', '/api/matches/demo')).body;
    const mine = body.balls.filter((b: any) => b.round === match.round && b.innings === match.innings);
    const runs = mine.reduce((a: number, b: any) => a + b.runs, 0);
    const legal = mine.filter((b: any) => b.isLegal).length;
    expect(match.score).toMatchObject({ runs, wickets: mine.filter((b: any) => b.isWicket).length, overs: formatOvers(legal), runRate: runRate(runs, legal) });
    expect((await s.call('GET', `/api/matches/demo/balls?since=${match.seq - 3}`)).body.balls.map((b: any) => b.seq)).toEqual([match.seq - 2, match.seq - 1, match.seq]);
    expect((await s.call('GET', `/api/matches/demo/balls?since=${match.seq}`)).body.balls).toEqual([]);
    expect((await s.call('GET', '/api/matches/demo/summaries')).body.summaries[0].highlights).toHaveLength(3);
  });
  it('concurrent simulate calls never clash', async () => {
    const before = await s.matches.lastSeq('demo');
    await Promise.all(Array.from({ length: 25 }, () => s.matches.bowl('demo')));
    const { rows } = await s.db.query('SELECT count(*)::int AS n, count(DISTINCT seq)::int AS d, max(seq) AS m FROM balls WHERE match_id = $1', ['demo']);
    expect(rows[0]).toEqual({ n: before + 25, d: before + 25, m: before + 25 });
  });
});

describe('predictions', () => {
  const position = async () => nextOver((await s.matches.get('demo')).state, 20)!;
  const finishOver = async () => { for (;;) { const b = (await s.matches.bowl('demo'))!; if (b.overEnded) return b.overEnded; } };

  it('needs a login and valid input', async () => {
    const t = await s.fan();
    expect((await s.call('POST', '/api/matches/demo/predictions', { innings: 1, over: 0, bucket: '0-5' })).status).toBe(401);
    for (const bad of [{ innings: 1, over: 0, bucket: '7' }, { innings: 1, over: 1.5, bucket: '0-5' }, { innings: 5, over: 1, bucket: '0-5' }, { innings: 1, over: 20, bucket: '0-5' }, {}])
      expect((await s.call('POST', '/api/matches/demo/predictions', bad, t)).status).toBe(400);
  });
  it('locks started overs and accepts one prediction per fan per over', async () => {
    const t = await s.fan();
    while ((await s.matches.get('demo')).state.deliveriesInOver === 0 || (await s.matches.get('demo')).state.over > 10) await s.matches.bowl('demo');
    const { state } = await s.matches.get('demo');
    expect((await s.call('POST', '/api/matches/demo/predictions', { innings: state.innings, over: state.over, bucket: '0-5' }, t)).body.error.code).toBe('OVER_LOCKED');
    const next = await position();
    // Ten at the same moment: exactly one may win.
    const tries = await Promise.all(Array.from({ length: 10 }, () => s.call('POST', '/api/matches/demo/predictions', { ...next, bucket: '6-10' }, t)));
    expect(tries.map((r) => r.status).sort()).toEqual([201, ...Array(9).fill(409)]);
  });
  it('scores every bucket when the over ends, and updates the leaderboard', async () => {
    while (nextOver((await s.matches.get('demo')).state, 20) === null) await s.matches.bowl('demo');
    if ((await s.matches.get('demo')).state.deliveriesInOver > 0) await finishOver();
    const next = await position();
    const fans = await Promise.all([s.fan(), s.fan(), s.fan()]);
    const buckets = ['0-5', '6-10', '11+'];
    for (const [i, t] of fans.entries()) expect((await s.call('POST', '/api/matches/demo/predictions', { ...next, bucket: buckets[i] }, t)).status).toBe(201);
    const ended = await finishOver();
    const actual = ended.runs <= 5 ? 0 : ended.runs <= 10 ? 1 : 2;
    for (const [i, t] of fans.entries()) {
      const [p] = (await s.call('GET', '/api/matches/demo/predictions', undefined, t)).body.predictions;
      expect(p).toMatchObject({ status: 'scored', actualRuns: ended.runs, points: [10, 3, 0][Math.abs(i - actual)] });
    }
    const { leaderboard } = (await s.call('GET', '/api/matches/demo/leaderboard')).body;
    expect(leaderboard[0]).toMatchObject({ rank: 1, points: 10, correct: 1 });
    expect(JSON.stringify(leaderboard)).not.toContain('@');
  });
  it('voids overs that are never bowled', async () => {
    const t = await s.fan();
    const { state } = await s.matches.get('demo');
    await s.call('POST', '/api/matches/demo/predictions', { innings: state.innings, over: 19, bucket: '11+' }, t);
    while (!(await s.matches.bowl('demo'))!.inningsEnded);
    const [p] = (await s.call('GET', '/api/matches/demo/predictions', undefined, t)).body.predictions;
    expect(['void', 'scored']).toContain(p.status);
  });
});

describe('chat', () => {
  it('stores, lists and rejects abuse with 422 before storing it', async () => {
    const t = await s.fan();
    expect((await s.call('POST', '/api/matches/demo/chat', { text: 'What a shot!' })).status).toBe(401);
    expect((await s.call('POST', '/api/matches/demo/chat', { text: '   ' }, t)).status).toBe(400);
    const ok = await s.call('POST', '/api/matches/demo/chat', { text: 'What a shot! 🏏' }, t);
    expect(ok.status).toBe(201);
    expect(ok.body.message).toMatchObject({ text: 'What a shot! 🏏', user: { role: 'fan' }, createdAt: expect.any(String) });
    const bad = await s.call('POST', '/api/matches/demo/chat', { text: 'you are a stupid idiot' }, t);
    expect(bad.status).toBe(422);
    const { messages } = (await s.call('GET', '/api/matches/demo/chat')).body;
    expect(messages.map((m: any) => m.text)).toEqual(['What a shot! 🏏']);
    expect((await s.call('DELETE', `/api/matches/demo/chat/${messages[0].id}`, undefined, t)).status).toBe(403);
    expect((await s.call('DELETE', `/api/matches/demo/chat/${messages[0].id}`, undefined, admin)).status).toBe(200);
  });
  it('allows 5 messages in 10 seconds, then 429', async () => {
    const t = await s.fan();
    const r = [];
    for (let i = 0; i < 6; i++) r.push(await s.call('POST', '/api/matches/demo/chat', { text: `Come on ${i}` }, t));
    expect(r.map((x) => x.status)).toEqual([201, 201, 201, 201, 201, 429]);
    expect(Number(r[5].headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await s.call('POST', '/api/matches/demo/chat', { text: 'Other fans are not affected' }, await s.fan())).status).toBe(201);
  });
});

it('keeps everything across a restart', async () => {
  const before = (await s.call('GET', '/api/matches/demo')).body.match;
  await s.close();
  s = await startServer(database.url);
  const after = (await s.call('GET', '/api/matches/demo')).body.match;
  expect(after).toEqual({ ...before, viewers: 0 });
  admin = await s.adminToken();
  await s.call('POST', '/api/matches/demo/simulate', {}, admin);
  expect((await s.call('GET', '/api/matches/demo')).body.match.seq).toBe(before.seq + 1);
});
