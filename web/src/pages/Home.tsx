import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loading, Notice } from '../components/ui';
import { api, messageOf, type Match, type Summary } from '../lib/api';
import { plural } from '../lib/format';

function Row({ team, line, batting }: { team: string; line: string; batting: boolean }) {
  return <p className={`flex items-baseline justify-between gap-3 font-board text-[1.7rem] leading-tight font-extrabold sm:text-4xl ${batting ? 'text-white' : 'text-chalk'}`}><span>{team}</span><span className="nums">{line}</span></p>;
}

function MatchCard({ m }: { m: Match }) {
  const live = m.status === 'live';
  const score = (name: string) => {
    if (m.current.team === name) return m.current.legalBalls || live ? `${m.current.runs}/${m.current.wickets} (${m.current.overs})` : 'Yet to start';
    return m.first?.team === name ? `${m.first.runs}/${m.first.wickets}` : 'Yet to bat';
  };
  return (
    <Link to={`/match/${m.id}`} className="on-board block overflow-hidden rounded-lg bg-board text-white transition-colors hover:bg-[#123f31]">
      <div className="flex items-center justify-between gap-3 px-5 pt-4 text-[0.95rem] text-chalk">
        <span>{m.title}, game {m.round}</span>
        {live ? <span className="flex items-center gap-2 font-semibold text-white"><span className="live-dot size-2.5 rounded-full bg-[#ff5b6b]" />Live</span> : <span>Paused</span>}
      </div>
      <div className="space-y-1 px-5 py-4">{m.teams.map((t) => <Row key={t.short} team={t.name} line={score(t.name)} batting={m.current.team === t.name} />)}</div>
      <p className="nums bg-plate px-5 py-2.5 text-[0.95rem]">{m.chase ? `${m.current.team} need ${plural(m.chase.runsNeeded, 'run')} from ${plural(m.chase.ballsLeft, 'ball')}` : m.current.legalBalls ? `Run rate ${m.score.runRate.toFixed(2)} at ${m.venue}` : m.venue}</p>
    </Link>
  );
}

export function Home() {
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [results, setResults] = useState<Summary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(!navigator.onLine);
  const load = useCallback(() => api<{ matches: Match[] }>('/matches').then((r) => { setMatches(r.matches); setError(null); setOffline(!navigator.onLine); }).catch((e) => setError(messageOf(e))), []);
  const round = matches?.[0]?.round;
  useEffect(() => { void load(); const t = setInterval(() => { if (!document.hidden) void load(); }, 3000); return () => clearInterval(t); }, [load]);
  useEffect(() => { if (round) api<{ summaries: Summary[] }>('/matches/demo/summaries').then((r) => setResults(r.summaries.filter((s) => s.result))).catch(() => {}); }, [round]);
  return (
    <div className="mx-auto max-w-[60rem] px-4 py-6 lg:py-10">
      <h1 className="font-board text-4xl leading-none font-extrabold sm:text-5xl">Matches on now</h1>
      <p className="mt-2 max-w-[52ch] text-muted">Pick a match to follow every ball, call the next over, and talk it through with other fans.</p>
      {error && <div className="mt-5"><Notice tone="error" action={<button className="min-h-9 font-semibold underline" onClick={() => void load()}>Try again</button>}>{matches ? 'Scores have stopped updating. ' : ''}{error}</Notice></div>}
      {offline && matches && !error && <div className="mt-5"><Notice>You're offline. These scores are from your last visit.</Notice></div>}
      {!matches && !error && <Loading rows={4} label="Loading matches" />}
      <div className="mt-6 grid gap-4">{matches?.map((m) => <MatchCard key={m.id} m={m} />)}</div>
      {results.length > 0 && (
        <section className="mt-10" aria-labelledby="results">
          <h2 id="results" className="font-board text-3xl font-extrabold">Latest results</h2>
          <ul className="mt-2 divide-y divide-line border-y border-line">{results.map((s) => <li key={s.round} className="py-3"><p className="font-semibold">{s.result}</p><p className="nums text-muted">Game {s.round}. {s.highlights[1]}</p></li>)}</ul>
        </section>
      )}
    </div>
  );
}
