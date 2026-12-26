/** Watches a live match with many sockets and lists the slowest balls. node scripts/slow-balls.mjs <url> [clients] [seconds] */
import { WebSocket } from 'ws';
const [base = 'http://localhost:4000', clients = '50', seconds = '60'] = process.argv.slice(2);
const balls = new Map();
let open = 0;
for (let i = 0; i < Number(clients); i++) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo`);
  ws.on('open', () => open++);
  ws.on('error', (e) => console.error(e.message));
  ws.on('message', (raw) => {
    const at = Date.now();
    const m = JSON.parse(raw);
    if (m.type !== 'ball') return;
    const b = balls.get(m.seq) ?? { seq: m.seq, ball: `${m.over}.${m.ball}`, first: Infinity, last: 0, got: 0 };
    const delay = at - Date.parse(m.ts);
    b.first = Math.min(b.first, delay); b.last = Math.max(b.last, delay); b.got++;
    balls.set(m.seq, b);
  });
}
setTimeout(() => {
  const list = [...balls.values()].sort((a, b) => b.last - a.last);
  const lasts = list.map((b) => b.last).sort((a, b) => a - b);
  console.log(`${open} of ${clients} clients, ${list.length} balls. Delay until every fan had the ball: median ${lasts[lasts.length >> 1]} ms, worst ${lasts.at(-1)} ms`);
  console.table(list.slice(0, 5));
  process.exit(0);
}, Number(seconds) * 1000);
