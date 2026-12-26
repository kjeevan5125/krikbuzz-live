/**
 * One client for every provider. Gemini, Groq and OpenRouter all speak the OpenAI chat format.
 *
 * Each provider and model pair is a "lane" with its own daily budget and cooldown, because
 * free tier limits are per model. A call walks the lanes until one answers. If none does it
 * throws, and every caller has a non-AI fallback ready.
 */
import type { Config } from '../config.js';

export type Purpose = 'ask' | 'moderation' | 'commentary' | 'summary';

interface Lane {
  provider: string;
  url: string;
  key: string;
  model: string;
  daily: number;
  used: number;
  day: string;
  coolUntil: number;
  /** Set when a model refuses the "minimal" setting, so it is not sent again. */
  noMinimal?: boolean;
}

const URLS: Record<string, string> = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
};
/** Groq answers fastest, so people waiting for a reply get it first. Bulk work prefers Gemini's larger quota. */
const ORDER: Record<Purpose, string[]> = {
  ask: ['groq', 'gemini', 'openrouter'],
  moderation: ['groq', 'gemini', 'openrouter'],
  commentary: ['gemini', 'groq', 'openrouter'],
  summary: ['gemini', 'groq', 'openrouter'],
};
/** Commentary may not eat the last part of a lane's budget. That is kept for people asking and chatting. */
const COMMENTARY_SHARE = 0.75;

export interface LlmRequest {
  purpose: Purpose;
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs: number;
}

export class Llm {
  private lanes: Lane[];
  stats: Record<string, { ok: number; failed: number }> = {};

  constructor(ai: Config['ai'], private fetcher: typeof fetch = fetch) {
    this.lanes = Object.entries(ai).flatMap(([provider, p]) =>
      p.key ? p.models.map((model) => ({ provider, url: URLS[provider], key: p.key!, model, daily: p.daily, used: 0, day: '', coolUntil: 0 })) : []);
  }

  get enabled() {
    return this.lanes.length > 0;
  }

  private available(purpose: Purpose): Lane[] {
    const today = new Date().toISOString().slice(0, 10);
    for (const l of this.lanes) if (l.day !== today) Object.assign(l, { day: today, used: 0 });
    return this.lanes
      .filter((l) => l.coolUntil < Date.now() && l.used < l.daily * (purpose === 'commentary' ? COMMENTARY_SHARE : 1))
      .sort((a, b) => ORDER[purpose].indexOf(a.provider) - ORDER[purpose].indexOf(b.provider));
  }

  canServe(purpose: Purpose) {
    return this.available(purpose).length > 0;
  }

  /** Returns parsed JSON. `check` decides whether the answer is usable; if not, the next lane is tried. */
  async json<T>(req: LlmRequest, check: (raw: unknown) => T): Promise<T> {
    const deadline = Date.now() + req.timeoutMs;
    let last: Error = new Error('No AI provider is available');
    for (const lane of this.available(req.purpose)) {
      const left = deadline - Date.now();
      if (left < 300) break;
      const label = `${lane.provider}/${lane.model}`;
      const stat = (this.stats[label] ??= { ok: 0, failed: 0 });
      try {
        const result = check(await this.call(lane, req, left));
        stat.ok++;
        return result;
      } catch (err) {
        stat.failed++;
        last = err as Error;
        console.warn(`[ai] ${req.purpose} via ${label} failed: ${last.message.slice(0, 160)}`);
      }
    }
    throw last;
  }

  private async call(lane: Lane, req: LlmRequest, timeoutMs: number): Promise<unknown> {
    lane.used++;
    // Moderation is a quick yes or no with someone waiting, so it asks for the least thinking.
    const minimal = lane.provider === 'gemini' && req.purpose === 'moderation' && !lane.noMinimal;
    const res = await this.fetcher(lane.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${lane.key}` },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: lane.model,
        temperature: req.purpose === 'commentary' ? 0.8 : 0,
        max_tokens: req.maxTokens,
        response_format: { type: 'json_object' },
        ...(lane.model.includes('gpt-oss') || lane.provider === 'gemini' ? { reasoning_effort: minimal ? 'minimal' : 'low' } : {}),
        messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (res.status === 400 && minimal) {
        lane.noMinimal = true;
        throw new Error(`HTTP 400 ${body.slice(0, 120)}`);
      }
      const retryAfter = Number(res.headers.get('retry-after'));
      const seconds = res.status === 429 ? (retryAfter > 0 ? Math.min(retryAfter, 3600) : 60) : res.status === 401 || res.status === 403 || res.status === 404 ? 600 : 15;
      lane.coolUntil = Date.now() + seconds * 1000;
      throw new Error(`HTTP ${res.status} ${body.slice(0, 120)}`);
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content ?? '';
    const start = content.indexOf('{');
    const end = content.lastIndexOf('}');
    if (start < 0 || end < start) throw new Error('The model did not return JSON');
    return JSON.parse(content.slice(start, end + 1));
  }

  status() {
    this.available('ask');
    return this.lanes.map((l) => ({
      lane: `${l.provider}/${l.model}`, usedToday: l.used, dailyLimit: l.daily, coolingDown: l.coolUntil > Date.now(),
      ...(this.stats[`${l.provider}/${l.model}`] ?? { ok: 0, failed: 0 }),
    }));
  }
}
