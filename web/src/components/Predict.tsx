import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api, messageOf, type Bucket, type Leader, type MatchView, type Prediction } from '../lib/api';
import { plural } from '../lib/format';
import { useSession } from '../lib/session';
import { Loading, Notice } from './ui';

const BUCKETS: { value: Bucket; label: string; hint: string }[] = [
  { value: '0-5', label: '0 to 5', hint: 'Quiet over' }, { value: '6-10', label: '6 to 10', hint: 'Steady over' }, { value: '11+', label: '11 or more', hint: 'Big over' },
];
const bucketLabel = (b: Bucket) => BUCKETS.find((x) => x.value === b)!.label;

export function Predict({ match, overVersion }: { match: MatchView; overVersion: number }) {
  const { user } = useSession();
  const location = useLocation();
  const [mine, setMine] = useState<Prediction[] | null>(null);
  const [leaders, setLeaders] = useState<Leader[] | null>(null);
  const [scope, setScope] = useState<'game' | 'all'>('all');
  const [busy, setBusy] = useState<Bucket | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);

  const loadMine = useCallback(() => {
    if (!user) return setMine(null);
    api<{ predictions: Prediction[] }>(`/matches/${match.id}/predictions`).then((r) => setMine(r.predictions)).catch((e) => setError(messageOf(e)));
  }, [match.id, user]);
  useEffect(loadMine, [loadMine, overVersion]);
  useEffect(() => {
    let current = true;
    api<{ leaderboard: Leader[] }>(`/matches/${match.id}/leaderboard${scope === 'game' ? '?scope=game' : ''}`)
      .then((r) => { if (current) { setLeaders(r.leaderboard); setBoardError(null); } }).catch((e) => current && setBoardError(messageOf(e)));
    return () => { current = false; };
  }, [match.id, overVersion, scope, mine?.length]);

  const next = match.nextOver;
  const placed = next && mine?.find((p) => p.round === match.round && p.innings === next.innings && p.over === next.over);
  const last = mine?.find((p) => p.status === 'scored');
  const place = async (bucket: Bucket) => {
    if (!next) return;
    setBusy(bucket); setError(null);
    try {
      const { prediction } = await api<{ prediction: Prediction }>(`/matches/${match.id}/predictions`, { body: { ...next, bucket } });
      setMine((m) => [prediction, ...(m ?? [])]);
    } catch (e) { setError(messageOf(e)); loadMine(); } finally { setBusy(null); }
  };

  return (
    <div>
      <section className="p-4" aria-labelledby="predict-title">
        {next ? (
          <>
            <h2 id="predict-title" className="font-board text-3xl leading-tight font-extrabold">How many runs in over {next.over + 1}{next.innings !== match.innings && ' of the next innings'}?</h2>
            <p className="mt-1 text-muted">{match.deliveriesInOver === 0 ? 'Locks on the next ball.' : 'Locks when that over starts. Extras count.'}</p>
            {user ? (
              <div className="mt-4 grid grid-cols-3 gap-2" role="group" aria-label="Choose a run range">
                {BUCKETS.map((b) => {
                  const chosen = placed?.bucket === b.value;
                  return (
                    <button key={b.value} disabled={!!placed || busy !== null} aria-pressed={chosen} onClick={() => place(b.value)}
                      className={`min-h-20 rounded-md border-2 px-1 py-3 transition-colors ${chosen ? 'border-board bg-board text-white' : placed ? 'border-line text-muted' : 'border-board bg-white hover:bg-[#d8ecdf]'}`}>
                      <span className="nums block font-board text-[1.35rem] leading-none font-extrabold sm:text-2xl">{b.label}</span>
                      <span className={`mt-1.5 block text-sm ${chosen ? 'text-chalk' : 'text-muted'}`}>{busy === b.value ? 'Saving…' : chosen ? 'Your pick' : b.hint}</span>
                    </button>
                  );
                })}
              </div>
            ) : <Link to="/login" state={{ from: location.pathname }} className="btn-primary mt-4">Log in to predict</Link>}
          </>
        ) : <><h2 id="predict-title" className="font-board text-3xl font-extrabold">Last over of the game</h2><p className="mt-1 text-muted">Predictions open again when the next game starts.</p></>}
        {error && <div className="mt-3"><Notice tone="error">{error}</Notice></div>}
        <div aria-live="polite">
          {last && !error && (
            <p className="nums mt-4 border-l-4 border-flood pl-3">
              Over {last.over + 1} went for {plural(last.actualRuns!, 'run')}. You picked {bucketLabel(last.bucket)} and got <strong>{plural(last.points, 'point')}</strong>.
            </p>
          )}
        </div>
        <p className="mt-4 text-sm text-muted">Right range 10 points, next range 3, anything else 0. One pick per over, and it can't be changed.</p>
      </section>

      <section className="border-t border-line py-4" aria-labelledby="leaders-title">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4">
          <h2 id="leaders-title" className="font-board text-2xl font-extrabold">Leaderboard</h2>
          <div className="flex rounded-md bg-field p-1" role="group" aria-label="Leaderboard period">
            {(['all', 'game'] as const).map((s) => <button key={s} aria-pressed={scope === s} onClick={() => setScope(s)} className={`min-h-9 rounded px-3 text-sm font-semibold ${scope === s ? 'bg-white' : 'text-muted'}`}>{s === 'all' ? 'All games' : 'This game'}</button>)}
          </div>
        </div>
        {boardError && <div className="px-4 pt-3"><Notice tone="error">{boardError}</Notice></div>}
        {!leaders && !boardError && <Loading rows={3} label="Loading leaderboard" />}
        {leaders?.length === 0 && <p className="px-4 pt-3 text-muted">No predictions {scope === 'game' ? 'in this game ' : ''}yet. Yours could be first.</p>}
        {!!leaders?.length && (
          <table className="mt-2 w-full">
            <caption className="sr-only">Prediction leaderboard</caption>
            <thead className="text-sm text-muted"><tr className="border-b border-line"><th scope="col" className="w-12 py-1.5 pl-4 text-left font-medium">#</th><th scope="col" className="py-1.5 text-left font-medium">Fan</th><th scope="col" className="px-2 py-1.5 text-right font-medium">Correct</th><th scope="col" className="py-1.5 pr-4 text-right font-medium">Points</th></tr></thead>
            <tbody>{leaders.map((l) => (
              <tr key={l.userId} className={`border-b border-field ${l.userId === user?.id ? 'bg-[#fff3cf]' : ''}`}>
                <td className="nums py-2.5 pl-4 text-muted">{l.rank}</td><th scope="row" className="max-w-40 truncate py-2.5 text-left font-semibold">{l.name}{l.userId === user?.id && <span className="font-normal text-muted"> (you)</span>}</th>
                <td className="nums px-2 text-right">{l.correct} of {l.predictions}</td><td className="nums pr-4 text-right text-lg font-bold">{l.points}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
    </div>
  );
}
