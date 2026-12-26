/** Opens many sockets and reports delivery delay. node scripts/load.mjs ws://localhost:4000 5000 20 */
import { WebSocket } from 'ws';
const [url = 'ws://localhost:4000', count = '1000', seconds = '20'] = process.argv.slice(2);
const n = Number(count);
const delays = [];
let open = 0, bytes = 0, measuring = false;
for (let i = 0; i < n; i++) {
  const ws = new WebSocket(`${url}/ws?matchId=demo`);
  ws.on('open', () => open++);
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    if (!measuring) return;
    bytes += raw.length;
    if (raw.subarray(0, 14).toString() !== '{"type":"ball"') return;
    delays.push(Date.now() - Date.parse(/"ts":"([^"]+)"/.exec(raw.toString())[1]));
  });
  if (i % 200 === 199) await new Promise((r) => setTimeout(r, 60));
}
await new Promise((r) => setTimeout(r, 2000));
measuring = true;
await new Promise((r) => setTimeout(r, Number(seconds) * 1000));
delays.sort((a, b) => a - b);
const at = (p) => delays[Math.min(delays.length - 1, Math.floor(delays.length * p))];
console.log(JSON.stringify({ clients: n, open, deliveries: delays.length, medianMs: at(0.5), p99Ms: at(0.99), maxMs: at(1), mbPerSecond: +(bytes / 1e6 / Number(seconds)).toFixed(2) }));
process.exit(0);
