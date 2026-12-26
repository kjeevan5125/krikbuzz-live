import pg from 'pg';
import { WebSocket } from 'ws';
import { buildServer } from '../src/app.js';
import type { Config } from '../src/config.js';
import { seeded } from './engine-rng.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
export const TEST_REDIS = process.env.TEST_REDIS_URL ?? '';

/** Every test file gets its own empty database. */
export async function freshDatabase() {
  const name = `krik_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}

export const ADMIN = { email: 'admin@test.dev', password: 'admin-pass-1' };
const noAi = { key: undefined, models: [], daily: 0 };

export async function startServer(databaseUrl: string, over: Partial<Config> = {}, options: Parameters<typeof buildServer>[1] = {}) {
  const s = await buildServer(
    {
      production: false, port: 0, databaseUrl, databaseSsl: false, redisUrl: null, jwtSecret: 'test-secret', simulator: false,
      ballIntervalMs: 200, publicUrl: null, admin: ADMIN, testFan: { email: undefined, password: undefined },
      ai: { gemini: noAi, groq: noAi, openrouter: noAi }, ...over,
    },
    { rng: seeded(7), ...options });
  const port = await s.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any, headers: res.headers };
  };
  let users = 0;
  return {
    ...s, port, call,
    ws: (query: string) => new Fan(`ws://127.0.0.1:${port}/ws?${query}`),
    fan: async () => (await call('POST', '/api/auth/signup', { email: `fan${port}-${++users}@test.dev`, password: 'secret-pass', name: `Fan ${users}` })).body.token as string,
    adminToken: async () => (await call('POST', '/api/auth/login', ADMIN)).body.token as string,
  };
}
export type TestServer = Awaited<ReturnType<typeof startServer>>;

export class Fan {
  ws: WebSocket;
  messages: any[] = [];
  arrivals: number[] = [];
  closed: number | null = null;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (raw) => { this.messages.push(JSON.parse(String(raw))); this.arrivals.push(Date.now()); });
    this.ws.on('close', (code) => (this.closed = code));
    this.ws.on('error', () => {});
  }
  get seqs(): number[] { return this.messages.filter((m) => m.type === 'ball').map((m) => m.seq); }
  of(type: string) { return this.messages.filter((m) => m.type === type); }
  until(done: () => boolean, ms = 8000) { return until(done, ms); }
  close() { this.ws.terminate(); }
}

export async function until(done: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}
export const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
