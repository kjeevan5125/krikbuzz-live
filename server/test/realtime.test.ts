import { connect, createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, range, startServer, TEST_REDIS, until, type Fan, type TestServer } from './helpers.js';

let s: TestServer;
let database: Awaited<ReturnType<typeof freshDatabase>>;
beforeAll(async () => { database = await freshDatabase(); s = await startServer(database.url); });
afterAll(async () => { await s.close(); await database.drop(); });
const bowl = async (n: number) => { for (let i = 0; i < n; i++) await s.matches.bowl('demo'); };
const last = () => s.matches.lastSeq('demo');

describe('websocket hub', () => {
  it('sends every ball to 50 fans, in order, within a second', async () => {
    const start = await last();
    const fans = Array.from({ length: 50 }, () => s.ws(`matchId=demo&since=${start}`));
    await until(() => fans.every((f) => f.of('hello').length === 1));
    await bowl(40);
    await until(() => fans.every((f) => f.seqs.length === 40));
    for (const f of fans) {
      expect(f.seqs).toEqual(range(start + 1, start + 40));
      f.messages.forEach((m, i) => { if (m.type === 'ball') expect(f.arrivals[i] - Date.parse(m.ts)).toBeLessThan(1000); });
      f.close();
    }
  });

  it('replays what was missed, then carries on live', async () => {
    const start = await last();
    const a = s.ws(`matchId=demo&since=${start}`);
    await bowl(5);
    await until(() => a.seqs.length === 5);
    const seen = a.seqs.at(-1)!;
    a.close();
    await bowl(20);
    const b = s.ws(`matchId=demo&since=${seen}`);
    await until(() => b.seqs.length === 20);
    await bowl(5);
    await until(() => b.seqs.length === 25);
    expect([...a.seqs, ...b.seqs]).toEqual(range(start + 1, start + 30));
    b.close();
  });

  it('has no gap or repeat when fans reconnect at random while balls are flying', async () => {
    const start = await last();
    let bowling = true;
    const work = bowl(300).finally(() => (bowling = false));
    const journeys = await Promise.all(Array.from({ length: 15 }, async (_, n) => {
      const seen: number[] = [];
      let cursor = start;
      do {
        const f = s.ws(`matchId=demo&since=${cursor}`);
        await new Promise((r) => setTimeout(r, 5 + ((n * 37 + seen.length) % 60)));
        f.close();
        seen.push(...f.seqs);
        cursor = seen.at(-1) ?? start;
      } while (bowling);
      const f = s.ws(`matchId=demo&since=${cursor}`);
      await until(() => cursor + f.seqs.length >= start + 300);
      f.close();
      return [...seen, ...f.seqs];
    }));
    await work;
    for (const j of journeys) expect(j).toEqual(range(start + 1, start + 300));
  });

  it('reads cursors older than the memory cache from the database', async () => {
    while ((await last()) < 1700) await bowl(100);
    const end = await last();
    const f = s.ws('matchId=demo&since=3');
    await until(() => f.seqs.at(-1) === end);
    expect(f.seqs).toEqual(range(4, end));
    await bowl(1);
    await until(() => f.seqs.at(-1) === end + 1);
    f.close();
    // A brand new visitor gets the latest 1000 balls, not the whole history.
    const fresh = s.ws('matchId=demo&since=0');
    await until(() => fresh.seqs.at(-1) === end + 1);
    expect(fresh.seqs).toEqual(range(end + 1 - 999, end + 1));
    fresh.close();
    expect((await s.call('GET', '/api/matches/demo/balls?since=3')).body.balls.map((b: any) => b.seq)).toEqual(range(4, end + 1));
  });

  it('refuses unknown matches and bad cursors, and survives a cursor from the future', async () => {
    const bad = [s.ws('matchId=nope&since=0'), s.ws('matchId=demo&since=-4')];
    await until(() => bad.every((f) => f.closed !== null));
    expect(bad.map((f) => f.closed)).toEqual([4404, 4400]);
    const future = s.ws('matchId=demo&since=99999999');
    await until(() => future.of('hello').length === 1);
    await bowl(1);
    await until(() => future.seqs.length === 1);
    expect(future.seqs).toEqual([await last()]);
    future.close();
  });

  it('repairs a lost pub/sub message from the database', async () => {
    const start = await last();
    const f = s.ws(`matchId=demo&since=${start}`);
    await until(() => f.of('hello').length === 1);
    const publish = s.bus.publish.bind(s.bus);
    s.bus.publish = (e) => { if (e.kind !== 'ball') publish(e); };
    await bowl(3);
    s.bus.publish = publish;
    await bowl(1);
    await until(() => f.seqs.length === 4);
    expect(f.seqs).toEqual(range(start + 1, start + 4));
    f.close();
  });

  it('sends a finished first innings once, not on every ball', async () => {
    const f = s.ws('matchId=demo');
    await until(() => f.of('hello').length === 1);
    let changed = 0;
    while (!changed) if ((await s.matches.bowl('demo'))!.inningsEnded) changed = await last();
    await bowl(2);
    await until(() => f.of('state').some((m) => m.state.seq === changed + 2));
    const first = (seq: number) => 'first' in f.of('state').find((m) => m.state.seq === seq).state;
    expect([first(changed), first(changed + 1), first(changed + 2)]).toEqual([true, false, false]);
    f.close();
  });

  it('chat reaches fans of that match only', async () => {
    const a = s.ws('matchId=demo');
    const b = s.ws('matchId=exhibition');
    await until(() => a.of('hello').length === 1 && b.of('hello').length === 1);
    await s.call('POST', '/api/matches/demo/chat', { text: 'Chak de!' }, await s.fan());
    await until(() => a.of('chat').length === 1);
    expect(a.of('chat')[0].message.text).toBe('Chak de!');
    expect(b.of('chat')).toEqual([]);
    a.close(); b.close();
  });
});

describe('simulator', () => {
  it('runs without any client and only one of two instances bowls', async () => {
    const other = await startServer(database.url);
    const start = await last();
    s.simulator.start();
    other.simulator.start();
    await until(() => s.simulator.status.ballsBowled + other.simulator.status.ballsBowled >= 12, 10_000);
    const counts = [s.simulator.status.ballsBowled, other.simulator.status.ballsBowled];
    expect(Math.min(...counts)).toBe(0);
    const { rows } = await s.db.query(`SELECT seq, bowled_at FROM balls WHERE match_id = 'demo' AND seq > $1 ORDER BY seq`, [start]);
    expect(rows.map((r) => r.seq)).toEqual(range(start + 1, start + rows.length));
    const gaps = rows.slice(1).map((r, i) => r.bowled_at - rows[i].bowled_at);
    expect(Math.min(...gaps)).toBeGreaterThan(90);
    // The leader shuts down cleanly; the other takes over and the sequence continues.
    const [leader, standby] = counts[0] > 0 ? [s, other] : [other, s];
    await leader.simulator.stop();
    await until(() => standby.simulator.status.ballsBowled >= 5, 4000);
    await standby.simulator.stop();
    if (other === standby || other === leader) await other.close();
    const all = await s.db.query(`SELECT count(*)::int AS n, max(seq) AS m FROM balls WHERE match_id = 'demo'`);
    expect(all.rows[0].n).toBe(all.rows[0].m);
  });
});

it('recovers when the database link goes silent without an error', async () => {
  const db2 = await freshDatabase();
  const target = new URL(db2.url);
  const upstream = { port: Number(target.port || 5432), host: target.hostname };
  const silent = new Set<object>();
  const links = new Set<object>();
  const relay = createServer((app) => {
    const link = {};
    links.add(link);
    const pg = connect(upstream);
    app.on('data', (d) => silent.has(link) || pg.write(d));
    pg.on('data', (d) => silent.has(link) || app.write(d));
    const end = () => { app.destroy(); pg.destroy(); };
    for (const s of [app, pg]) s.on('close', end).on('error', end);
  });
  await new Promise<void>((r) => relay.listen(0, r));
  target.port = String((relay.address() as { port: number }).port);
  target.hostname = '127.0.0.1';
  const a = await startServer(target.toString());
  a.simulator.start();
  await until(() => a.simulator.status.ballsBowled >= 5);
  links.forEach((l) => silent.add(l));
  const before = a.simulator.status.ballsBowled;
  await until(() => a.simulator.status.ballsBowled >= before + 5, 45_000);
  const { rows } = await a.db.query(`SELECT count(*)::int AS n, max(seq) AS m FROM balls WHERE match_id = 'demo'`);
  expect(rows[0].n).toBe(rows[0].m);
  await a.close();
  relay.close();
  await db2.drop();
}, 60_000);

describe.skipIf(!TEST_REDIS)('two instances with Redis', () => {
  it('fans on both instances get every ball and every chat message', async () => {
    const db2 = await freshDatabase();
    const [a, b] = [await startServer(db2.url, { redisUrl: TEST_REDIS }), await startServer(db2.url, { redisUrl: TEST_REDIS })];
    await until(() => a.bus.redis?.status === 'ready' && b.bus.redis?.status === 'ready');
    await new Promise((r) => setTimeout(r, 200));
    const fans: Fan[] = [...Array(25)].flatMap(() => [a.ws('matchId=demo&since=0'), b.ws('matchId=demo&since=0')]);
    await until(() => fans.every((f) => f.of('hello').length === 1));
    for (let i = 0; i < 30; i++) await (i % 2 ? a : b).matches.bowl('demo');
    await until(() => fans.every((f) => f.seqs.length >= 30));
    for (const f of fans) {
      expect(f.seqs).toEqual(range(1, 30));
      f.messages.forEach((m, i) => { if (m.type === 'ball') expect(f.arrivals[i] - Date.parse(m.ts)).toBeLessThan(1000); });
    }
    const t = await a.fan();
    await a.call('POST', '/api/matches/demo/chat', { text: 'Hello from A' }, t);
    await until(() => fans.every((f) => f.of('chat').length === 1));
    // The chat limit is shared, so hopping between instances does not help.
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await (i % 2 ? a : b).call('POST', '/api/matches/demo/chat', { text: `Again ${i}` }, t)).status);
    expect(codes).toEqual([201, 201, 201, 201, 429]);
    fans.forEach((f) => f.close());
    await a.close(); await b.close(); await db2.drop();
  });
});
