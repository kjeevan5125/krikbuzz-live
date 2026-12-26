/**
 * Checks a deployed instance against the assignment's contract, from the outside.
 *   node scripts/verify-live.mjs https://your-app.onrender.com
 * Optional: ADMIN_EMAIL and ADMIN_PASSWORD to test the admin route as an admin.
 */
import { WebSocket } from 'ws';

const base = (process.argv[2] ?? 'http://localhost:4000').replace(/\/$/, '');
const CLIENTS = Number(process.env.CLIENTS ?? 50);
const SECONDS = Number(process.env.SECONDS ?? 30);
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (method, path, body, token) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const connect = (since) => {
  const c = { seqs: [], at: new Map(), sent: new Map(), ready: false };
  c.ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo&since=${since}`);
  c.ws.on('message', (raw) => { const now = Date.now(); const m = JSON.parse(raw); if (m.type === 'hello') c.ready = true; if (m.type === 'ball') { c.seqs.push(m.seq); c.at.set(m.seq, now); c.sent.set(m.seq, Date.parse(m.ts)); } });
  c.ws.on('error', (e) => console.error('ws error', e.message));
  return c;
};
const gapless = (list, from) => list.every((s, i) => s === from + 1 + i);

const health = await call('GET', '/api/health');
check('health is exactly {"status":"ok"}', JSON.stringify(health.body) === '{"status":"ok"}');
const email = `verify-${Date.now()}@example.com`;
const signup = await call('POST', '/api/auth/signup', { email, password: 'verify-pass-1', name: 'Verifier' });
check('signup returns token and user', !!signup.body?.token && !!signup.body?.user);
const login = await call('POST', '/api/auth/login', { email, password: 'verify-pass-1' });
check('login returns token and user', !!login.body?.token && login.body.user.role === 'fan');
const token = login.body.token;
check('simulate without a token is 401', (await call('POST', '/api/matches/demo/simulate', {})).status === 401);
check('simulate as a fan is 403', (await call('POST', '/api/matches/demo/simulate', {}, token)).status === 403);
let adminToken;
if (process.env.ADMIN_EMAIL) {
  const admin = await call('POST', '/api/auth/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  adminToken = admin.body?.token;
  check('simulate as an admin works', (await call('POST', '/api/matches/demo/simulate', {}, adminToken)).status === 200);
}

// A brand new deployment has almost no balls yet. Give it a few before checking replay.
for (let i = 0; i < 20 && (await call('GET', '/api/matches/demo')).body.match.seq < 12; i++) await wait(2000);
const matches = await call('GET', '/api/matches');
const demo = matches.body.matches.find((m) => m.id === 'demo');
check('demo match is live', demo?.status === 'live', `ball ${demo?.seq}`);
const all = (await call('GET', '/api/matches/demo/balls?since=0')).body.balls;
check('balls are ascending without gaps', gapless(all.map((b) => b.seq), all[0].seq - 1), `${all.length} balls`);
const tail = (await call('GET', `/api/matches/demo/balls?since=${demo.seq - 7}`)).body.balls;
check('since returns exactly the later balls', tail[0].seq === demo.seq - 6 && gapless(tail.map((b) => b.seq), demo.seq - 7));

const latest = (await call('GET', '/api/matches/demo')).body.match;
const inning = (await call('GET', '/api/matches/demo/balls?since=0')).body.balls.filter((b) => b.round === latest.round && b.innings === latest.innings && b.seq <= latest.seq);
const legal = inning.filter((b) => b.isLegal).length;
check('scoreboard equals a recount of the balls', inning.reduce((a, b) => a + b.runs, 0) === latest.score.runs && inning.filter((b) => b.isWicket).length === latest.score.wickets && `${Math.floor(legal / 6)}.${legal % 6}` === latest.score.overs, `${latest.score.runs}/${latest.score.wickets} in ${latest.score.overs}`);

let next = latest.nextOver;
while (!next) { await wait(3000); next = (await call('GET', '/api/matches/demo')).body.match.nextOver; }
const target = { innings: next.innings, over: Math.min(19, next.over + 1), bucket: '6-10' };
check('prediction for a future over is accepted', (await call('POST', '/api/matches/demo/predictions', target, token)).status === 201);
check('second prediction for it is refused', (await call('POST', '/api/matches/demo/predictions', { ...target, bucket: '0-5' }, token)).status === 409);
const now = (await call('GET', '/api/matches/demo')).body.match;
if (now.over > 0) check('prediction for a past over is refused', (await call('POST', '/api/matches/demo/predictions', { innings: now.innings, over: now.over - 1, bucket: '0-5' }, token)).status === 409);
check('leaderboard responds', Array.isArray((await call('GET', '/api/matches/demo/leaderboard')).body.leaderboard));

check('abusive chat is 422', (await call('POST', '/api/matches/demo/chat', { text: 'you are a stupid idiot' }, token)).status === 422);
await wait(10_500);
const codes = [];
for (let i = 0; i < 6; i++) codes.push((await call('POST', '/api/matches/demo/chat', { text: `Checking the chat, message ${i + 1}` }, token)).status);
check('sixth message in 10 seconds is 429', codes.slice(0, 5).every((c) => c === 201) && codes[5] === 429, codes.join(' '));

for (const [question, expected] of [['Who is the top scorer?', /\d/], ['What is the current run rate?', /\d/], ["What is Virat Kohli's career average?", /enough information/i]]) {
  const r = await call('POST', '/api/matches/demo/ask', { question });
  check(`ask: ${question}`, expected.test(r.body?.answer ?? ''), `${r.body?.source}: ${r.body?.answer}`);
}

console.log(`\nConnecting ${CLIENTS} clients for ${SECONDS} seconds...`);
const start = (await call('GET', '/api/matches/demo')).body.match.seq;
const fans = Array.from({ length: CLIENTS }, () => connect(start));
for (let i = 0; i < 100 && !fans.every((f) => f.ready); i++) await wait(100);
check('every client connected', fans.every((f) => f.ready));
const connectedAt = Date.now();
await wait((SECONDS * 1000) / 2);
const dropped = fans.splice(0, 5);
const cursors = dropped.map((d) => { d.ws.terminate(); return d.seqs.at(-1); });
await wait(9000);
const back = cursors.map(connect);
await wait((SECONDS * 1000) / 2);
[...fans, ...back].forEach((f) => f.ws.close());
await wait(500);
const seen = fans.map((f) => f.seqs.filter((s) => f.at.get(s) > connectedAt));
const common = seen[0].slice(0, -1);
check('every client got every ball, in order', fans.every((f) => gapless(f.seqs, start)) && seen.every((s) => common.every((x) => s.includes(x))), `${common.length} live balls`);
const spread = Math.max(...common.map((s) => { const t = fans.map((f) => f.at.get(s)); return Math.max(...t) - Math.min(...t); }));
check('all clients got each ball within 1 second of each other', spread < 1000, `widest ${spread} ms`);
const delays = common.flatMap((s) => fans.map((f) => f.at.get(s) - f.sent.get(s))).sort((a, b) => a - b);
check('delivery within 1 second of the server timestamp', delays[Math.floor(delays.length * 0.99)] < 1000, `median ${delays[delays.length >> 1]} ms, p99 ${delays[Math.floor(delays.length * 0.99)]} ms, includes clock difference`);
const slow = common.map((s) => ({ s, ms: Math.max(...fans.map((f) => f.at.get(s) - f.sent.get(s))) })).filter((b) => b.ms > 300);
if (slow.length) console.log(`      slow balls: ${slow.map((b) => `${b.s} took ${b.ms} ms`).join(', ')}`);
if (adminToken) {
  const t = (await call('GET', '/api/admin/overview', undefined, adminToken)).body?.timings;
  if (t) console.log(`      server's own timing, save and send: median ${t.storeAndSend.median} ms, p99 ${t.storeAndSend.p99} ms, worst ${t.storeAndSend.worst} ms since it started`);
}
const times = common.map((s) => fans[0].sent.get(s));
check('a ball at least every 3 seconds', Math.max(...times.slice(1).map((t, i) => t - times[i])) <= 3000, `longest gap ${Math.max(...times.slice(1).map((t, i) => t - times[i]))} ms`);
check('reconnected clients replayed what they missed, then went live', back.every((b, i) => gapless(b.seqs, cursors[i]) && b.seqs.length > 5), `${back[0].seqs.length} balls after the drop`);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
