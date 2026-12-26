/**
 * The live connection. It keeps the seq of the last ball it applied and sends it as `since`
 * on every reconnect, so the server replays exactly what was missed. The reducer is the last
 * line of defence: it drops repeats, and if it ever sees a jump it reconnects from its cursor.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, messageOf, RequestError, type BallMessage, type ChatMessage, type Match, type MatchView } from './api';
import { store } from './store';

const FIRST_LOAD = 60;
const KEEP = 400;

/** `polling` means the network blocks WebSockets, so the same balls arrive over plain requests instead. */
export type Connection = 'connecting' | 'live' | 'polling' | 'reconnecting' | 'offline';
export interface MatchData {
  state: MatchView | null;
  balls: BallMessage[];
  viewers: number;
  /** Balls recovered by the last reconnect, shown briefly to the fan. */
  caughtUp: number;
  savedAt: number | null;
}
type Action =
  | { type: 'snapshot'; state: MatchView; viewers?: number; savedAt?: number; balls?: BallMessage[] }
  | { type: 'ball'; ball: BallMessage }
  | { type: 'earlier'; balls: BallMessage[] }
  | { type: 'commentary'; lines: { ballSeq: number; text: string }[] }
  | { type: 'viewers'; viewers: number }
  | { type: 'caughtUp'; count: number };

function reduce(d: MatchData, a: Action): MatchData {
  switch (a.type) {
    // The server leaves `first` out while it has not changed.
    case 'snapshot': return { ...d, state: a.state.first === undefined ? { ...a.state, first: d.state?.first ?? null } : a.state, viewers: a.viewers ?? d.viewers, balls: a.balls ?? d.balls, savedAt: a.savedAt ?? null };
    case 'ball': {
      const last = d.balls.at(-1)?.seq ?? 0;
      return a.ball.seq <= last ? d : { ...d, balls: [...d.balls, a.ball].slice(-KEEP) };
    }
    case 'earlier': return { ...d, balls: [...a.balls.filter((b) => b.seq < (d.balls[0]?.seq ?? Infinity)), ...d.balls] };
    case 'commentary': {
      const lines = new Map(a.lines.map((l) => [l.ballSeq, l.text]));
      return { ...d, balls: d.balls.map((b) => (lines.has(b.seq) ? { ...b, commentary: lines.get(b.seq)!, commentarySource: 'ai' } : b)) };
    }
    case 'viewers': return { ...d, viewers: a.viewers };
    case 'caughtUp': return { ...d, caughtUp: a.count };
  }
}

export type MatchEvent = { type: 'chat'; message: ChatMessage } | { type: 'chat_deleted'; id: number } | { type: 'over_end' } | { type: 'summary' };

export function useMatch(id: string, onEvent: (e: MatchEvent) => void) {
  const [data, dispatch] = useReducer(reduce, { state: null, balls: [], viewers: 0, caughtUp: 0, savedAt: null });
  const [connection, setConnection] = useState<Connection>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  const cursor = useRef<number | null>(null);
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const latest = useRef(data);
  latest.current = data;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer = 0;
    let failures = 0;
    let stopped = false;
    let lastMessage = Date.now();
    let target = 0;
    let recovered = 0;
    let opened = false;
    let polling = 0;
    setError(null);

    // Some offices, colleges and mobile networks block WebSockets. After two failed tries the feed
    // switches to requests with the same `since` cursor, and keeps trying the socket behind it.
    const poll = async () => {
      if (stopped || !polling || document.hidden || cursor.current === null) return;
      try {
        const [{ balls }, { match }] = await Promise.all([
          api<{ balls: BallMessage[] }>(`/matches/${id}/balls?since=${cursor.current}&limit=500`),
          api<{ match: Match }>(`/matches/${id}`),
        ]);
        if (stopped || !polling) return;
        for (const ball of balls) {
          if (ball.seq <= cursor.current) continue;
          cursor.current = ball.seq;
          dispatch({ type: 'ball', ball });
        }
        dispatch({ type: 'snapshot', state: match, viewers: match.viewers });
        setConnection('polling');
      } catch { if (!stopped && polling) setConnection(navigator.onLine ? 'reconnecting' : 'offline'); }
    };
    const stopPolling = () => { window.clearInterval(polling); polling = 0; };

    const connect = () => {
      if (stopped) return;
      window.clearTimeout(timer);
      const from = cursor.current!;
      const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=${encodeURIComponent(id)}&since=${from}`);
      ws = socket;
      lastMessage = Date.now();
      recovered = 0;
      const resuming = opened;
      socket.onmessage = (event) => {
        if (socket !== ws) return;
        lastMessage = Date.now();
        const m = JSON.parse(event.data);
        switch (m.type) {
          case 'hello':
            failures = 0;
            stopPolling();
            opened = true;
            target = m.lastSeq;
            // A cursor ahead of the server means its data was reset, so what we hold is from another life.
            dispatch({ type: 'snapshot', state: m.state, viewers: m.viewers, ...(m.lastSeq < cursor.current! ? { balls: [] } : {}) });
            cursor.current = Math.min(cursor.current!, m.lastSeq);
            setConnection('live');
            break;
          case 'ball':
            if (m.seq <= cursor.current!) return;
            if (cursor.current! > 0 && m.seq !== cursor.current! + 1) return socket.close();
            cursor.current = m.seq;
            dispatch({ type: 'ball', ball: m });
            if (resuming && m.seq <= target) {
              recovered++;
              if (m.seq === target) dispatch({ type: 'caughtUp', count: recovered });
            }
            break;
          case 'state': dispatch({ type: 'snapshot', state: m.state }); break;
          case 'commentary': dispatch({ type: 'commentary', lines: m.lines }); break;
          case 'presence': dispatch({ type: 'viewers', viewers: m.viewers }); break;
          case 'error': setError(m.message); break;
          default: handler.current(m);
        }
      };
      socket.onclose = () => {
        if (stopped || socket !== ws) return;
        if (!polling) setConnection(navigator.onLine ? 'reconnecting' : 'offline');
        if (failures >= 1 && !polling && navigator.onLine) {
          polling = window.setInterval(() => void poll(), 2500);
          void poll();
        }
        // Growing waits with jitter, so thousands of fans do not all return in the same second.
        const wait = Math.min(10_000, 400 * 2 ** failures++) * (0.6 + Math.random() * 0.6);
        timer = window.setTimeout(connect, wait);
      };
    };

    const start = async () => {
      try {
        const { match } = await api<{ match: Match }>(`/matches/${id}`);
        if (stopped) return;
        if (cursor.current === null) cursor.current = Math.max(0, match.seq - FIRST_LOAD);
        dispatch({ type: 'snapshot', state: match, viewers: match.viewers });
        connect();
      } catch (err) {
        if (stopped) return;
        const saved = store.get<{ state: MatchView; balls: BallMessage[]; savedAt: number }>(`match:${id}`);
        if (saved && err instanceof RequestError && err.status !== 404) {
          dispatch({ type: 'snapshot', state: saved.state, balls: saved.balls, savedAt: saved.savedAt });
          cursor.current = saved.balls.at(-1)?.seq ?? saved.state.seq;
          opened = true;
          setConnection('offline');
          timer = window.setTimeout(connect, 5000);
        } else setError(messageOf(err));
      }
    };
    void (cursor.current === null ? start() : connect());

    let hiddenTimer = 0;
    const wake = () => {
      window.clearTimeout(hiddenTimer);
      // A tab nobody has looked at for two minutes lets go. Coming back replays what it missed.
      if (document.hidden) hiddenTimer = window.setTimeout(() => { const old = ws; ws = null; old?.close(); }, 120_000);
      if (stopped || cursor.current === null || document.hidden) return;
      if (!ws || ws.readyState > WebSocket.OPEN) { failures = 0; connect(); }
    };
    const lost = () => { stopPolling(); setConnection('offline'); ws?.close(); };
    // Phones can leave a dead socket looking open. A live match is never quiet for this long.
    const stale = window.setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN && Date.now() - lastMessage > 15_000) ws.close();
    }, 3000);
    const save = () => {
      const d = latest.current;
      if (d.state && d.savedAt === null) store.set(`match:${id}`, { state: d.state, balls: d.balls.slice(-40), savedAt: Date.now() });
    };
    const saver = window.setInterval(save, 5000);
    addEventListener('online', wake);
    addEventListener('offline', lost);
    addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', wake);
    return () => {
      stopped = true;
      stopPolling();
      save();
      clearTimeout(timer);
      clearTimeout(hiddenTimer);
      clearInterval(stale);
      clearInterval(saver);
      removeEventListener('online', wake);
      removeEventListener('offline', lost);
      removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', wake);
      ws?.close();
    };
  }, [id, attempt]);

  useEffect(() => {
    if (!data.caughtUp) return;
    const t = setTimeout(() => dispatch({ type: 'caughtUp', count: 0 }), 5000);
    return () => clearTimeout(t);
  }, [data.caughtUp]);

  const loadEarlier = useCallback(async () => {
    const first = latest.current.balls[0]?.seq ?? 1;
    if (first <= 1) return;
    const since = Math.max(0, first - 61);
    const { balls } = await api<{ balls: BallMessage[] }>(`/matches/${id}/balls?since=${since}&limit=${first - 1 - since}`);
    dispatch({ type: 'earlier', balls });
  }, [id]);

  return { ...data, connection, error, retry, loadEarlier };
}
