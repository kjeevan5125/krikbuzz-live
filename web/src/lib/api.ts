import type { BallMessage, MatchView, InningsView } from '../../../server/src/cricket/view';
export type { BallMessage, MatchView, InningsView };

export interface User { id: number; email: string; name: string; role: 'fan' | 'admin' }
export type Match = MatchView & { viewers: number };
export type Bucket = '0-5' | '6-10' | '11+';
export interface Prediction { id: number; round: number; innings: number; over: number; bucket: Bucket; status: 'pending' | 'scored' | 'void'; actualRuns: number | null; points: number }
export interface Leader { rank: number; userId: number; name: string; points: number; predictions: number; correct: number }
export interface ChatMessage { id: number; user: { id: number; name: string; role: string }; text: string; createdAt: string }
export interface Summary { round: number; innings: number; scorecard: InningsView; result: string | null; highlights: string[]; source: 'ai' | 'template' }

export class RequestError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

let token: string | null = null;
export const setToken = (value: string | null) => { token = value; };
let onExpired: () => void = () => {};
export const whenSessionExpires = (fn: () => void) => { onExpired = fn; };

export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: { ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new RequestError(0, 'OFFLINE', "You're offline or the server can't be reached. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && data?.error?.code === 'BAD_TOKEN') onExpired();
    throw new RequestError(res.status, data?.error?.code ?? 'ERROR', data?.error?.message ?? 'The server is not responding. Try again in a minute.');
  }
  return data as T;
}
export const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Try again.');
