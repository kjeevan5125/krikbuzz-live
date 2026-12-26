import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loading, Notice } from '../components/ui';
import { api, messageOf, type BallMessage, type Match } from '../lib/api';
import { plural } from '../lib/format';
import { useSession } from '../lib/session';

interface Overview {
  totals: { users: number; predictions: number; chatMessages: number; balls: number; ballBytes: number; leases: { matchId: string; holder: string }[] | null };
  instance: string; redis: string; uptimeSeconds: number; memoryMb: number;
  simulator: { ballsBowled: number; lastBallAt: string | null; lastError: string | null };
  hub: { ballsBroadcast: number; replayed: number; slowClientsDropped: number; gapsFilled: number };
  timings: Record<'store' | 'storeAndSend', { median: number; p99: number; worst: number }> & { eventLoopWorstMs: number };
  commentary: { accepted: number; rejected: number; skipped: number };
  moderation: { checked: number; blocked: number; byAi: number; byRules: number; removedLate: number };
  ai: { lane: string; usedToday: number; dailyLimit: number; coolingDown: boolean; ok: number; failed: number }[];
  matches: Match[];
}

function Figures({ title, items }: { title: string; items: [string, string | number][] }) {
  return (
    <section className="rounded-lg bg-white p-4"><h2 className="font-board text-2xl font-extrabold">{title}</h2>
      <dl className="mt-1 divide-y divide-field">{items.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2"><dt className="text-muted">{k}</dt><dd className="nums text-right font-semibold">{v}</dd></div>)}</dl>
    </section>
  );
}

export function Admin() {
  const { user } = useSession();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isAdmin = user?.role === 'admin';
  const load = useCallback(() => api<Overview>('/admin/overview').then((d) => { setData(d); setError(null); }).catch((e) => setError(messageOf(e))), []);
  useEffect(() => { if (!isAdmin) return; void load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [isAdmin, load]);

  if (!isAdmin) return <div className="mx-auto max-w-md px-4 py-16 text-center"><h1 className="font-board text-4xl font-extrabold">Admins only</h1><p className="mt-2 text-muted">{user ? 'Your account does not have admin access.' : 'Log in with an admin account to manage matches.'}</p><Link to={user ? '/' : '/login'} state={{ from: '/admin' }} className="btn-primary mt-6">{user ? 'See all matches' : 'Log in'}</Link></div>;

  const run = async (m: Match, body: object) => {
    setBusy(true); setDone(null);
    try {
      const r = await api<{ balls?: BallMessage[] }>(`/matches/${m.id}/simulate`, { body });
      setDone(r.balls ? `Bowled ${plural(r.balls.length, 'ball')} in ${m.title}. Now ${r.balls.at(-1)!.score.runs}/${r.balls.at(-1)!.score.wickets}.` : `${m.title} updated.`);
      await load();
    } catch (e) { setError(messageOf(e)); } finally { setBusy(false); }
  };
  return (
    <div className="mx-auto max-w-[70rem] px-4 py-6 lg:py-10">
      <h1 className="font-board text-4xl font-extrabold sm:text-5xl">Match control</h1>
      <div className="mt-3 min-h-12" aria-live="polite">{error ? <Notice tone="error">{error}</Notice> : done && <Notice tone="good">{done}</Notice>}</div>
      {!data && !error && <Loading rows={5} label="Loading admin data" />}
      {data && <>
        <div className="mt-3 grid gap-4 md:grid-cols-2">{data.matches.map((m) => (
          <section key={m.id} className="rounded-lg bg-white p-4">
            <h2 className="font-board text-2xl font-extrabold">{m.title}</h2>
            <p className="nums text-muted">{m.status === 'live' ? 'Live' : 'Paused'}, game {m.round}. {m.score.team} {m.score.runs}/{m.score.wickets} in {m.score.overs}. Ball {m.seq}, {plural(m.viewers, 'viewer')}.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button className="btn-primary" disabled={busy} onClick={() => run(m, { action: 'ball' })}>Bowl a ball</button>
              <button className="btn-quiet" disabled={busy} onClick={() => run(m, { action: 'ball', balls: 6 })}>Bowl 6 balls</button>
              {!m.permanent && <button className="btn-quiet" disabled={busy} onClick={() => run(m, { action: m.status === 'live' ? 'stop' : 'start' })}>{m.status === 'live' ? 'Pause match' : 'Start match'}</button>}
              <Link className="btn-quiet" to={`/match/${m.id}`}>Open match</Link>
            </div>
            {m.permanent && <p className="mt-3 text-sm text-muted">This match always runs and can't be paused.</p>}
          </section>
        ))}</div>
        <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <Figures title="Totals" items={[['Accounts', data.totals.users], ['Balls stored', data.totals.balls.toLocaleString()], ['Ball storage', `${(data.totals.ballBytes / 1048576).toFixed(1)} MB`], ['Predictions', data.totals.predictions], ['Chat messages', data.totals.chatMessages]]} />
          <Figures title="Simulator and live feed" items={[['Balls bowled here', data.simulator.ballsBowled], ['Lease holder', data.totals.leases?.find((l) => l.matchId === 'demo')?.holder ?? 'none'], ['This instance', data.instance], ['Redis', data.redis], ['Balls replayed', data.hub.replayed], ['Gaps repaired', data.hub.gapsFilled], ['Slow fans dropped', data.hub.slowClientsDropped], ['Last error', data.simulator.lastError ?? 'none']]} />
          <Figures title="AI since restart" items={[['Commentary accepted', data.commentary.accepted], ['Rejected by fact check', data.commentary.rejected], ['Left on template', data.commentary.skipped], ['Chat checked by AI', data.moderation.byAi], ['Chat checked by rules', data.moderation.byRules], ['Chat blocked', data.moderation.blocked], ['Removed after sending', data.moderation.removedLate]]} />
        </div>
        <section className="mt-4 overflow-x-auto rounded-lg bg-white p-4"><h2 className="font-board text-2xl font-extrabold">Ball timing</h2>
          <table className="mt-2 w-full text-left"><thead className="text-sm text-muted"><tr>{['Milliseconds', 'Median', '99 in 100', 'Worst'].map((h) => <th key={h} scope="col" className="py-1.5 pr-4 font-medium">{h}</th>)}</tr></thead>
            <tbody>{([['Save the ball', data.timings.store], ['Save it and send it to every fan', data.timings.storeAndSend]] as const).map(([name, t]) => <tr key={name} className="nums border-t border-field"><th scope="row" className="py-2 pr-4 font-normal">{name}</th><td className="pr-4">{t.median}</td><td className="pr-4">{t.p99}</td><td>{t.worst}</td></tr>)}</tbody></table>
          <p className="nums mt-2 text-sm text-muted">Median and 99 in 100 cover the last 1,000 balls. Longest pause of the server itself since it started: {data.timings.eventLoopWorstMs} ms.</p>
        </section>
        <section className="mt-4 overflow-x-auto rounded-lg bg-white p-4"><h2 className="font-board text-2xl font-extrabold">AI providers</h2>
          {data.ai.length === 0 ? <p className="mt-1 text-muted">No AI key is set, so templates and rules are answering. Add GEMINI_API_KEY or GROQ_API_KEY to the server.</p> :
            <table className="mt-2 w-full text-left"><thead className="text-sm text-muted"><tr>{['Model', 'Used today', 'Worked', 'Failed', 'State'].map((h) => <th key={h} scope="col" className="py-1.5 pr-4 font-medium">{h}</th>)}</tr></thead>
              <tbody>{data.ai.map((l) => <tr key={l.lane} className="nums border-t border-field"><th scope="row" className="py-2 pr-4 font-normal">{l.lane}</th><td className="pr-4">{l.usedToday} of {l.dailyLimit}</td><td className="pr-4">{l.ok}</td><td className="pr-4">{l.failed}</td><td>{l.coolingDown ? 'Resting' : 'Ready'}</td></tr>)}</tbody></table>}
        </section>
      </>}
    </div>
  );
}
