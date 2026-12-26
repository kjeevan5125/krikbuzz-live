/**
 * Fans out every ball to every connected fan, exactly once and in order.
 *
 * The invariant: each client has a cursor, the seq of the last ball written to its
 * socket. A ball is only ever sent when ball.seq === cursor + 1. Replay moves the
 * cursor forward from stored balls; live delivery moves it by one. Because Node runs
 * one callback at a time, the check "cursor has reached the newest ball, so go live"
 * happens in the same tick as the last replay send, and no ball can slip in between.
 */
import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { ballMessage, matchView, type BallMessage, type MatchView } from '../cricket/view.js';
import type { Matches } from '../services/matches.js';
import { ApiError } from '../errors.js';
import type { Bus, BusEvent } from './bus.js';

/** Balls kept in memory per match as ready-to-send text. Two full games fit comfortably. */
const CACHE_SIZE = 1000;
/** A client with this much unsent data is not keeping up. It is dropped and can resume by seq. */
const MAX_BUFFERED = 2 * 1024 * 1024;
const PAGE = 500;
const HEARTBEAT_MS = 25_000;

interface Client {
  ws: WebSocket;
  cursor: number;
  live: boolean;
  alive: boolean;
}

interface Room {
  matchId: string;
  lastSeq: number;
  balls: BallMessage[];
  frames: string[];
  state: MatchView;
  clients: Set<Client>;
  lastBallAt: number;
}

export class Hub {
  private rooms = new Map<string, Promise<Room>>();
  private ready = new Map<string, Room>();
  private wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096 });
  private timers: NodeJS.Timeout[];
  private remote = new Map<string, { counts: Record<string, number>; at: number }>();
  /** Set when fans last watched, so AI is only paid for while someone can read it. */
  private lastWatched = new Map<string, number>();
  stats = { ballsBroadcast: 0, replayed: 0, slowClientsDropped: 0, gapsFilled: 0 };

  constructor(private matches: Matches, private bus: Bus) {
    bus.onEvent((e) => this.handle(e));
    this.timers = [
      setInterval(() => this.heartbeat(), HEARTBEAT_MS),
      setInterval(() => this.watchdog(), 1000),
      setInterval(() => this.sharePresence(), 5000),
    ];
  }

  attach(server: Server) {
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') return socket.destroy();
      this.wss.handleUpgrade(req, socket, head, (ws) => void this.connect(ws, req, url));
    });
  }

  private async connect(ws: WebSocket, _req: IncomingMessage, url: URL) {
    ws.on('error', () => ws.terminate());
    const matchId = url.searchParams.get('matchId') ?? '';
    const rawSince = url.searchParams.get('since');
    const since = rawSince === null || rawSince === '' ? null : Number(rawSince);
    if (since !== null && (!Number.isInteger(since) || since < 0)) return this.refuse(ws, 4400, 'BAD_SINCE', '"since" must be a whole number, zero or more.');
    let room: Room;
    try {
      room = await this.room(matchId);
    } catch (err) {
      return err instanceof ApiError
        ? this.refuse(ws, 4404, err.code, err.message)
        : this.refuse(ws, 1011, 'UNAVAILABLE', 'The match could not be loaded. Try again shortly.');
    }
    if (ws.readyState !== WebSocket.OPEN) return;

    // No `since` means "from now on". A cursor from the future (a reset database) also starts from now.
    const cursor = since === null ? room.lastSeq : Math.min(this.clampStart(room, since), room.lastSeq);
    const client: Client = { ws, cursor, live: false, alive: true };
    room.clients.add(client);
    this.lastWatched.set(matchId, Date.now());
    ws.on('pong', () => (client.alive = true));
    ws.on('message', () => (client.alive = true));
    ws.on('close', () => room.clients.delete(client));
    const greeted = room.state;
    this.write(client, JSON.stringify({ type: 'hello', matchId, lastSeq: room.lastSeq, replayFrom: cursor, state: greeted, viewers: this.viewers(matchId) }));
    try {
      await this.replay(room, client);
      if (room.state !== greeted) this.write(client, JSON.stringify({ type: 'state', state: room.state }));
    } catch (err) {
      console.error('[hub] replay failed:', (err as Error).message);
      ws.close(1011, 'Replay failed, reconnect with your last seq');
    }
  }

  /**
   * since=0 means "I have nothing". The demo never ends, so sending its whole life to every new
   * visitor would be hundreds of megabytes; new visitors get the most recent balls instead.
   * Any real cursor (1 or more) is honoured in full, however old it is.
   */
  private clampStart(room: Room, since: number) {
    return since > 0 ? since : Math.max(0, room.lastSeq - CACHE_SIZE);
  }

  private async replay(room: Room, client: Client) {
    while (client.ws.readyState === WebSocket.OPEN) {
      if (client.cursor >= room.lastSeq) {
        client.live = true; // Same tick as the check. Nothing can be missed or repeated.
        return;
      }
      const cacheStart = room.lastSeq - room.frames.length;
      if (client.cursor >= cacheStart) {
        const frames = room.frames.slice(client.cursor - cacheStart);
        for (const frame of frames) this.write(client, frame);
        client.cursor += frames.length;
        this.stats.replayed += frames.length;
      } else {
        const teams = await this.matches.teamsOf(room.matchId);
        const rows = await this.matches.ballsAfter(room.matchId, client.cursor, PAGE);
        if (rows.length === 0) throw new Error(`no stored balls after ${client.cursor}`);
        for (const row of rows) {
          this.write(client, JSON.stringify(ballMessage(room.matchId, teams, row)));
          client.cursor = row.seq;
        }
        this.stats.replayed += rows.length;
        while (client.ws.bufferedAmount > MAX_BUFFERED / 4 && client.ws.readyState === WebSocket.OPEN) await sleep(20);
      }
    }
  }

  private room(matchId: string): Promise<Room> {
    let loading = this.rooms.get(matchId);
    if (!loading) {
      loading = this.loadRoom(matchId);
      this.rooms.set(matchId, loading);
      loading.catch(() => this.rooms.delete(matchId));
    }
    return loading;
  }

  private async loadRoom(matchId: string): Promise<Room> {
    const match = await this.matches.get(matchId);
    const rows = await this.matches.ballsAfter(matchId, Math.max(0, match.lastSeq - CACHE_SIZE), CACHE_SIZE);
    const balls = rows.filter((r) => r.seq <= match.lastSeq).map((r) => ballMessage(matchId, match.teams, r));
    const room: Room = {
      matchId, lastSeq: match.lastSeq, balls, frames: balls.map((b) => JSON.stringify(b)), state: matchView(match),
      clients: new Set(), lastBallAt: Date.now(),
    };
    this.ready.set(matchId, room);
    return room;
  }

  preload(ids: string[]) {
    return Promise.all(ids.map((id) => this.room(id)));
  }

  private handle(e: BusEvent) {
    if (e.kind === 'presence') {
      this.remote.set(e.instance, { counts: e.counts, at: Date.now() });
      return;
    }
    const room = this.ready.get(e.matchId);
    if (!room) return;
    if (e.kind === 'ball') this.accept(room, e.ball, e.state);
    else if (e.kind === 'commentary') {
      const start = room.lastSeq - room.balls.length + 1;
      for (const line of e.lines) {
        const i = line.ballSeq - start;
        if (!room.balls[i]) continue;
        room.balls[i] = { ...room.balls[i], commentary: line.text, commentarySource: 'ai' };
        room.frames[i] = JSON.stringify(room.balls[i]);
      }
      this.toAll(room, { type: 'commentary', matchId: e.matchId, lines: e.lines });
    } else {
      if (e.message.type === 'state') room.state = e.message.state as MatchView;
      this.toAll(room, e.message);
    }
  }

  private accept(room: Room, ball: BallMessage, state: MatchView) {
    if (ball.seq === room.lastSeq + 1 && !this.filling.has(room.matchId)) return this.deliver(room, ball, state);
    if (ball.seq <= room.lastSeq) return;
    // Pub/Sub is at most once, so a jump in seq means a message was lost. The database has it.
    void this.fill(room);
  }

  private filling = new Set<string>();
  private async fill(room: Room) {
    if (this.filling.has(room.matchId)) return;
    this.filling.add(room.matchId);
    try {
      for (;;) {
        const match = await this.matches.get(room.matchId);
        if (match.lastSeq <= room.lastSeq) break;
        const view = matchView(match);
        for (const row of await this.matches.ballsAfter(room.matchId, room.lastSeq, PAGE)) {
          if (row.seq !== room.lastSeq + 1) continue;
          this.stats.gapsFilled++;
          this.deliver(room, ballMessage(room.matchId, match.teams, row), view);
        }
      }
    } catch (err) {
      console.error('[hub] gap fill failed:', (err as Error).message); // The watchdog tries again.
    } finally {
      this.filling.delete(room.matchId);
    }
  }

  private deliver(room: Room, ball: BallMessage, state: MatchView) {
    const text = JSON.stringify(ball);
    // Encoded once here, not once per fan inside the send loop.
    const frame = Buffer.from(text);
    // A finished first innings never changes, so it is only sent when the innings changes. This halves the bytes per ball.
    const sameInnings = room.state.round === state.round && room.state.innings === state.innings;
    const stateFrame = Buffer.from(JSON.stringify({ type: 'state', state: sameInnings ? { ...state, first: undefined } : state }));
    room.lastSeq = ball.seq;
    room.state = state;
    room.lastBallAt = Date.now();
    room.balls.push(ball);
    room.frames.push(text);
    if (room.frames.length > CACHE_SIZE) {
      room.frames.shift();
      room.balls.shift();
    }
    // Every fan gets the ball before anyone gets the larger scorecard update.
    const received: Client[] = [];
    for (const c of room.clients) {
      if (!c.live || ball.seq !== c.cursor + 1) continue;
      this.write(c, frame);
      c.cursor = ball.seq;
      received.push(c);
    }
    for (const c of received) this.write(c, stateFrame);
    if (room.clients.size) this.lastWatched.set(room.matchId, Date.now());
    this.stats.ballsBroadcast++;
  }

  /** If a match goes quiet here, ask the database. Keeps extra instances correct even with Redis down. */
  private watchdog() {
    for (const room of this.ready.values())
      if (room.state.status === 'live' && Date.now() - room.lastBallAt > 3500) void this.fill(room);
  }

  private toAll(room: Room, message: object) {
    const frame = JSON.stringify(message);
    for (const c of room.clients) this.write(c, frame);
  }

  private write(c: Client, frame: string | Buffer) {
    if (c.ws.readyState !== WebSocket.OPEN) return;
    if (c.live && c.ws.bufferedAmount > MAX_BUFFERED) {
      this.stats.slowClientsDropped++;
      c.ws.terminate();
      return;
    }
    c.ws.send(frame, { binary: false });
  }

  private refuse(ws: WebSocket, closeCode: number, code: string, message: string) {
    ws.send(JSON.stringify({ type: 'error', code, message }));
    ws.close(closeCode, code);
  }

  private heartbeat() {
    for (const room of this.ready.values())
      for (const c of room.clients) {
        if (!c.alive) { c.ws.terminate(); continue; }
        c.alive = false;
        c.ws.ping();
      }
  }

  private sharePresence() {
    const counts = Object.fromEntries([...this.ready.values()].map((r) => [r.matchId, r.clients.size]));
    this.bus.publish({ kind: 'presence', instance: this.bus.instance, counts });
    for (const room of this.ready.values())
      if (room.clients.size) this.toAll(room, { type: 'presence', matchId: room.matchId, viewers: this.viewers(room.matchId) });
  }

  /** The current scoreboard from memory, so reading it never costs a database query. */
  async view(matchId: string) {
    return { ...(await this.room(matchId)).state, viewers: this.viewers(matchId) };
  }

  /** Milliseconds since this instance last saw a ball. */
  quietFor(matchId: string) {
    const room = this.ready.get(matchId);
    return room ? Date.now() - room.lastBallAt : 0;
  }

  viewers(matchId: string) {
    let total = this.ready.get(matchId)?.clients.size ?? 0;
    for (const [instance, r] of this.remote)
      if (instance !== this.bus.instance && Date.now() - r.at < 15_000) total += r.counts[matchId] ?? 0;
    return total;
  }

  /** Reading the feed over REST counts as watching too. */
  touch(matchId: string) {
    this.lastWatched.set(matchId, Date.now());
  }
  isWatched(matchId: string) {
    return this.viewers(matchId) > 0 || Date.now() - (this.lastWatched.get(matchId) ?? 0) < 60_000;
  }

  /** Balls for the REST endpoint, using the same cache and the same rules as replay. */
  async ballsSince(matchId: string, since: number, limit: number) {
    const room = await this.room(matchId);
    this.touch(matchId);
    const from = this.clampStart(room, since);
    const cacheStart = room.lastSeq - room.balls.length;
    let balls: BallMessage[];
    if (from >= cacheStart) balls = room.balls.slice(from - cacheStart, from - cacheStart + limit);
    else {
      const teams = await this.matches.teamsOf(matchId);
      balls = (await this.matches.ballsAfter(matchId, from, limit)).map((r) => ballMessage(matchId, teams, r));
    }
    const next = balls.at(-1)?.seq ?? Math.min(from, room.lastSeq);
    return { balls, lastSeq: room.lastSeq, hasMore: next < room.lastSeq };
  }

  close() {
    this.timers.forEach(clearInterval);
    for (const room of this.ready.values()) for (const c of room.clients) c.ws.close(1012, 'Server restarting');
    this.wss.close();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
