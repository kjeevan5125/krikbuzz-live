import { randomBytes } from 'node:crypto';

const num = (name: string, fallback: number) => {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number`);
  return value;
};
const list = (name: string, fallback: string) =>
  (process.env[name] || fallback).split(',').map((s) => s.trim()).filter(Boolean);

export function loadConfig() {
  const production = process.env.NODE_ENV === 'production';
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required. See .env.example.');
  if (production && !process.env.JWT_SECRET) throw new Error('JWT_SECRET is required in production.');
  return {
    production,
    port: num('PORT', 4000),
    databaseUrl,
    /** Managed Postgres usually needs TLS; local Postgres usually has none. */
    databaseSsl: process.env.DATABASE_SSL ? process.env.DATABASE_SSL === 'true' : !/localhost|127\.0\.0\.1|sslmode=disable/.test(databaseUrl),
    redisUrl: process.env.REDIS_URL || null,
    jwtSecret: process.env.JWT_SECRET || randomBytes(32).toString('hex'),
    simulator: process.env.SIMULATOR !== 'off',
    ballIntervalMs: num('BALL_INTERVAL_MS', 2500),
    publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || null,
    admin: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD },
    testFan: { email: process.env.TEST_FAN_EMAIL, password: process.env.TEST_FAN_PASSWORD },
    ai: {
      gemini: { key: process.env.GEMINI_API_KEY, models: list('GEMINI_MODELS', 'gemini-3.5-flash-lite,gemini-3.1-flash-lite'), daily: num('GEMINI_DAILY_LIMIT', 500) },
      groq: { key: process.env.GROQ_API_KEY, models: list('GROQ_MODELS', 'openai/gpt-oss-20b,openai/gpt-oss-120b'), daily: num('GROQ_DAILY_LIMIT', 100) },
      openrouter: { key: process.env.OPENROUTER_API_KEY, models: list('OPENROUTER_MODELS', 'openrouter/free'), daily: num('OPENROUTER_DAILY_LIMIT', 50) },
    },
  };
}
export type Config = ReturnType<typeof loadConfig>;
