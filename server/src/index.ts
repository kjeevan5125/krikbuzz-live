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

// Last resort. If the demo has not moved for two minutes, exit and let the host start a fresh process.
if (config.simulator) {
  const started = Date.now();
  setInterval(() => {
    const { lastBallAt, lastError } = instance.simulator.status;
    const quiet = Date.now() - Math.max(started, lastBallAt ? Date.parse(lastBallAt) : 0);
    // A standby instance never bowls, so only the match itself going quiet counts.
    if (quiet > 120_000 && instance.hub.quietFor('demo') > 120_000) {
      console.error(`[watchdog] no ball for ${Math.round(quiet / 1000)} s (${lastError ?? 'no error'}). Restarting.`);
      process.exit(1);
    }
  }, 15_000);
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
