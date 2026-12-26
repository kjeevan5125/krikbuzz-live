import { Router, type Request } from 'express';
import { z } from 'zod';
import { BUCKETS } from '../cricket/engine.js';
import { ballMessage, matchView } from '../cricket/view.js';
import { ask } from '../ai/ask.js';
import { ApiError } from '../errors.js';
import type { Services } from '../app.js';

const MAX_BALLS = 5000;
/** The server posts to this address, so only real browser push services are accepted. */
const PUSH_HOST = /^https:\/\/([\w-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)\//;

const email = z.string().trim().max(200).pipe(z.email('Enter a valid email address.'));
const schemas = {
  signup: z.object({
    email,
    password: z.string().min(6, 'Use at least 6 characters for the password.').max(200),
    name: z.string().trim().min(1, 'Enter your name.').max(40, 'Keep the name under 40 characters.'),
  }),
  login: z.object({ email: z.string().trim().min(1, 'Enter your email.').max(200), password: z.string().min(1, 'Enter your password.').max(200) }),
  prediction: z.object({
    innings: z.int('innings must be 1 or 2.'),
    over: z.int('over must be a whole number.'),
    bucket: z.enum(BUCKETS, `bucket must be one of ${BUCKETS.join(', ')}.`),
  }),
  chat: z.object({ text: z.string().trim().min(1, 'Write a message first.').max(300, 'Keep messages under 300 characters.') }),
  ask: z.object({ question: z.string().trim().min(1, 'Ask a question first.').max(300, 'Keep questions under 300 characters.') }),
  simulate: z.object({ action: z.enum(['ball', 'start', 'stop']).default('ball'), balls: z.int().min(1).max(36).default(1) }),
  push: z.object({ endpoint: z.string().max(1000).regex(PUSH_HOST, 'Unknown push service.'), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(200) }) }),
};

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    const issue = r.error.issues[0];
    const missing = issue.code === 'invalid_type' && issue.message.startsWith('Invalid input');
    throw new ApiError(400, 'INVALID_INPUT', missing ? `"${issue.path.join('.')}" is missing or has the wrong type.` : issue.message);
  }
  return r.data;
}

export function apiRoutes(s: Services) {
  const api = Router();
  const { auth, matches, hub, predictions, limiter } = s;
  const id = (req: Request) => String(req.params.id);
  const ip = (req: Request) => req.ip ?? 'unknown';

  api.get('/health', (_req, res) => void res.json({ status: 'ok' }));

  /* Auth */
  api.post('/auth/signup', async (req, res) => {
    await limiter.take(`signup:${ip(req)}`, 100, 60_000, 'Too many sign ups from this network.');
    const b = parse(schemas.signup, req.body);
    res.status(201).json(await auth.signup(b.email, b.password, b.name));
  });
  api.post('/auth/login', async (req, res) => {
    const b = parse(schemas.login, req.body);
    await limiter.take(`login:${ip(req)}:${b.email.toLowerCase()}`, 20, 60_000, 'Too many login attempts.');
    res.json(await auth.login(b.email, b.password));
  });
  api.get('/auth/me', auth.required, (req, res) => void res.json({ user: req.user }));

  /* Matches */
  api.get('/matches', async (_req, res) => {
    res.json({ matches: await Promise.all(s.matchIds.map((m) => hub.view(m))) });
  });
  api.get('/matches/:id', async (req, res) => {
    res.json({ match: await hub.view(id(req)) });
  });
  api.get('/matches/:id/balls', async (req, res) => {
    const raw = req.query.since;
    const since = raw === undefined || raw === '' ? 0 : Number(raw);
    if (!Number.isInteger(since) || since < 0) throw new ApiError(400, 'BAD_SINCE', '"since" must be a whole number, zero or more.');
    const limit = Math.min(MAX_BALLS, Math.max(1, Math.trunc(Number(req.query.limit)) || MAX_BALLS));
    res.json(await hub.ballsSince(id(req), since, limit));
  });
  api.get('/matches/:id/summaries', async (req, res) => {
    await matches.teamsOf(id(req));
    res.json({ summaries: await matches.summaries(id(req)) });
  });
  api.post('/matches/:id/simulate', auth.admin, async (req, res) => {
    const b = parse(schemas.simulate, req.body);
    if (b.action !== 'ball') return void res.json({ match: matchView(await matches.setLive(id(req), b.action === 'start')) });
    const balls = [];
    for (let i = 0; i < b.balls; i++) {
      const r = (await matches.bowl(id(req)))!;
      balls.push(ballMessage(r.match.id, r.match.teams, r.row));
    }
    res.json({ balls, match: matchView(await matches.get(id(req))) });
  });

  /* Predictions */
  api.post('/matches/:id/predictions', auth.required, async (req, res) => {
    res.status(201).json({ prediction: await predictions.place(id(req), req.user!.id, parse(schemas.prediction, req.body)) });
  });
  api.get('/matches/:id/predictions', auth.required, async (req, res) => {
    res.json({ predictions: await predictions.mine(id(req), req.user!.id) });
  });
  api.get('/matches/:id/leaderboard', async (req, res) => {
    const match = await hub.view(id(req));
    res.json({ leaderboard: await predictions.leaderboard(match.id, req.query.scope === 'game' ? match.round : null) });
  });

  /* Chat: rate limit, then moderation, then storage, then broadcast. */
  api.post('/matches/:id/chat', auth.required, async (req, res) => {
    const { text } = parse(schemas.chat, req.body);
    await matches.teamsOf(id(req));
    const sent = await limiter.take(`chat:${req.user!.id}`, 5, 10_000, 'You can send 5 messages every 10 seconds.');
    const remove = async (messageId: number) => {
      await s.db.query('DELETE FROM chat_messages WHERE id = $1', [messageId]);
      s.bus.publish({ kind: 'fanout', matchId: id(req), message: { type: 'chat_deleted', id: messageId } });
    };
    let stored: number | null = null;
    let rejectedLate = false;
    // The first message can wait for a slow AI. Quick follow-ups wait less, so that five of them
    // never take 10 seconds, which would let a sixth past the limit.
    const verdict = await s.moderator.check(text, sent === 1 ? 3000 : 1000, () => {
      rejectedLate = true;
      if (stored !== null) void remove(stored).catch((e) => console.error('[chat] late removal failed:', e.message));
    });
    if (!verdict.allowed)
      throw new ApiError(422, 'MESSAGE_REJECTED', verdict.category === 'link' ? 'Links are not allowed in chat.' : 'That message breaks the chat rules, so it was not sent. Keep it about the cricket.');
    const { rows } = await s.db.query(
      `INSERT INTO chat_messages (match_id, user_id, body) VALUES ($1,$2,$3) RETURNING id, created_at`, [id(req), req.user!.id, text]);
    stored = rows[0].id as number;
    if (rejectedLate) {
      await remove(stored);
      throw new ApiError(422, 'MESSAGE_REJECTED', 'That message breaks the chat rules, so it was not sent. Keep it about the cricket.');
    }
    const message = { id: rows[0].id, matchId: id(req), user: { id: req.user!.id, name: req.user!.name, role: req.user!.role }, text, createdAt: rows[0].created_at };
    s.bus.publish({ kind: 'fanout', matchId: id(req), message: { type: 'chat', message } });
    res.status(201).json({ message });
  });
  api.get('/matches/:id/chat', async (req, res) => {
    await matches.teamsOf(id(req));
    const { rows } = await s.db.query(
      `SELECT c.id, c.match_id AS "matchId", json_build_object('id', u.id, 'name', u.name, 'role', u.role) AS "user", c.body AS text, c.created_at AS "createdAt"
       FROM chat_messages c JOIN users u ON u.id = c.user_id WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 50`, [id(req)]);
    res.json({ messages: rows.reverse() });
  });
  api.delete('/matches/:id/chat/:messageId', auth.admin, async (req, res) => {
    const messageId = Number(req.params.messageId);
    const { rowCount } = await s.db.query('DELETE FROM chat_messages WHERE id = $1 AND match_id = $2', [Number.isInteger(messageId) ? messageId : -1, id(req)]);
    if (!rowCount) throw new ApiError(404, 'MESSAGE_NOT_FOUND', 'That message no longer exists.');
    s.bus.publish({ kind: 'fanout', matchId: id(req), message: { type: 'chat_deleted', id: messageId } });
    res.json({ deleted: messageId });
  });

  /* Ask the Match is open to everyone, like the scoreboard. */
  api.post('/matches/:id/ask', async (req, res) => {
    const { question } = parse(schemas.ask, req.body);
    await limiter.take(`ask:${ip(req)}`, 20, 60_000, 'That is a lot of questions.');
    const match = await matches.get(id(req));
    hub.touch(match.id);
    const st = match.state;
    const over = async (n: number) =>
      (await matches.overBalls(match.id, st.round, st.innings, n, match.lastSeq)).map((b) => ballMessage(match.id, match.teams, b));
    const [previous, current] = await Promise.all([st.over > 0 ? over(st.over - 1) : [], over(st.over)]);
    res.json(await ask(s.llm, question, {
      view: matchView(match),
      previousOver: previous.length ? { number: st.over, innings: st.innings, balls: previous } : null,
      thisOver: current,
    }));
  });

  /* Push notifications */
  api.get('/push/key', (_req, res) => void res.json({ publicKey: s.push.publicKey }));
  api.post('/matches/:id/push', async (req, res) => {
    await limiter.take(`push:${ip(req)}`, 20, 60_000, 'Too many notification changes.');
    res.status(201).json(await s.push.subscribe(id(req), parse(schemas.push, req.body)));
  });
  api.delete('/matches/:id/push', async (req, res) => {
    await s.push.unsubscribe(parse(z.object({ endpoint: z.string().max(1000) }), req.body).endpoint);
    res.json({ ok: true });
  });

  /* Admin */
  api.get('/admin/overview', auth.admin, async (_req, res) => {
    const { rows } = await s.db.query(`SELECT
      (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM predictions) AS predictions, (SELECT count(*)::int FROM chat_messages) AS "chatMessages",
      (SELECT coalesce(sum(last_seq), 0)::int FROM matches) AS balls, pg_total_relation_size('balls')::float8 AS "ballBytes",
      (SELECT json_agg(json_build_object('matchId', match_id, 'holder', holder, 'expiresAt', expires_at)) FROM sim_leases) AS leases`);
    res.json({
      totals: rows[0], instance: s.bus.instance, redis: s.bus.redis?.status ?? 'not configured', uptimeSeconds: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / 1048576), simulator: s.simulator.status, hub: s.hub.stats,
      timings: { store: matches.timings.store.view(), storeAndSend: matches.timings.storeAndSend.view(), eventLoopWorstMs: Math.round(s.loopDelay.max / 1e6) },
      commentary: s.commentary.stats, moderation: s.moderator.stats, ai: s.llm.status(),
      matches: await Promise.all(s.matchIds.map((m) => hub.view(m))),
    });
  });

  return api;
}
