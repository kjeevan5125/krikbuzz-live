/** Builds one complete server instance. Tests start several of these side by side. */
import { createServer } from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { Config } from './config.js';
import { createPool, migrate } from './db.js';
import { ApiError } from './errors.js';
import { CommentaryWorker } from './ai/commentary.js';
import { Llm } from './ai/llm.js';
import { Moderator } from './ai/moderation.js';
import { startSummaries } from './ai/summary.js';
import { Bus } from './realtime/bus.js';
import { Hub } from './realtime/hub.js';
import { apiRoutes } from './routes/api.js';
import { Auth } from './services/auth.js';
import { Matches } from './services/matches.js';
import { Predictions } from './services/predictions.js';
import { Push } from './services/push.js';
import { RateLimiter } from './services/rateLimit.js';
import { Simulator } from './services/simulator.js';

export async function buildServer(config: Config, options: { fetcher?: typeof fetch; rng?: () => number } = {}) {
  const db = createPool(config.databaseUrl, config.databaseSsl);
  await migrate(db);
  const bus = new Bus(config.redisUrl);
  const matches = new Matches(db, bus, options.rng);
  const hub = new Hub(matches, bus);
  const llm = new Llm(config.ai, options.fetcher);
  const auth = new Auth(db, config.jwtSecret);
  const push = new Push(db, matches, config.publicUrl?.startsWith('https://') ? config.publicUrl : 'https://krikbuzz.example');
  const matchIds = (await matches.list()).map((m) => m.id);
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();
  const services = {
    matchIds, db, loopDelay, bus, matches, hub, llm, auth, push,
    predictions: new Predictions(db),
    limiter: new RateLimiter(bus.redis),
    moderator: new Moderator(llm),
    commentary: new CommentaryWorker(llm, matches, hub),
    simulator: new Simulator(matches, bus.instance, config.ballIntervalMs),
  };

  if (config.admin.email && config.admin.password) await auth.ensureAccount(config.admin.email, config.admin.password, 'Match Admin', 'admin');
  if (config.testFan.email && config.testFan.password) await auth.ensureAccount(config.testFan.email, config.testFan.password, 'Test Fan', 'fan');
  await push.start();
  startSummaries(llm, matches, bus, hub);

  // Leaderboards change exactly when an over ends.
  matches.onBowled((b) => {
    if (b.overEnded) bus.publish({ kind: 'fanout', matchId: b.match.id, message: { type: 'over_end', matchId: b.match.id, ...b.overEnded } });
  });

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], connectSrc: ["'self'", 'ws:', 'wss:'], imgSrc: ["'self'", 'data:'], styleSrc: ["'self'", "'unsafe-inline'"], upgradeInsecureRequests: null } },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }));
  app.use(compression());
  app.use('/api', (_req, res, next) => {
    // Tokens travel in a header, never in cookies, so any origin may call the API safely.
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, authorization', 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Cache-Control': 'no-store' });
    _req.method === 'OPTIONS' ? res.sendStatus(204) : next();
  });
  app.use('/api', express.json({ limit: '16kb' }), apiRoutes(services));
  app.use('/api', () => { throw new ApiError(404, 'NOT_FOUND', 'There is no such endpoint.'); });

  const web = join(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (existsSync(web)) {
    app.use(express.static(web, { index: false, setHeaders: (res, path) => res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache') }));
    app.get('/{*path}', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(join(web, 'index.html')));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ApiError) return void res.status(err.status).set(err.headers).json({ error: { code: err.code, message: err.message } });
    const status = (err as { status?: number }).status;
    if (status && status >= 400 && status < 500) return void res.status(status).json({ error: { code: 'BAD_REQUEST', message: 'The request could not be read. Send valid JSON.' } });
    console.error('[api]', err);
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Something went wrong on the server. Try again.' } });
  });

  const server = createServer(app);
  hub.attach(server);
  await hub.preload(matchIds);
  if (config.simulator) services.simulator.start();

  return {
    app, server, ...services,
    listen: (port: number) => new Promise<number>((resolve) => server.listen(port, () => resolve((server.address() as { port: number }).port))),
    async close() {
      await services.simulator.stop();
      services.commentary.close();
      loopDelay.disable();
      hub.close();
      bus.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await db.end();
    },
  };
}
export type Services = Omit<Awaited<ReturnType<typeof buildServer>>, 'app' | 'server' | 'listen' | 'close'>;
