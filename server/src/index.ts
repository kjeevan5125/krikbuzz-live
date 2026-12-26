import { loadConfig } from './config.js';
import { buildServer } from './app.js';

const config = loadConfig();
const instance = await buildServer(config);
const port = await instance.listen(config.port);
console.log(`Krikbuzz Live on port ${port}. Simulator ${config.simulator ? `every ${config.ballIntervalMs} ms` : 'off'}. AI ${instance.llm.enabled ? 'on' : 'off, using fallbacks'}. Redis ${config.redisUrl ? 'on' : 'off'}.`);

// Hosts with a free plan stop a service that gets no inbound traffic. The demo must never stop.
if (config.publicUrl) {
  setInterval(() => void fetch(`${config.publicUrl}/api/health`).catch((e) => console.warn('[keepalive]', e.message)), 5 * 60_000);
}

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 8000).unref();
    void instance.close().then(() => process.exit(0));
  });
process.on('unhandledRejection', (err) => console.error('[unhandled]', err));
