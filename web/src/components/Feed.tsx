import { useMemo, useState } from 'react';
import { messageOf, type BallMessage } from '../lib/api';
import { plural } from '../lib/format';
import { BallChip, Empty, Loading, Notice } from './ui';

interface OverGroup { key: string; innings: number; over: number; team: string; balls: BallMessage[] }

function groupByOver(balls: BallMessage[]): OverGroup[] {
  const groups: OverGroup[] = [];
  for (let i = balls.length - 1; i >= 0; i--) {
    const b = balls[i];
    const key = `${b.round}.${b.innings}.${b.over}`;
    if (groups.at(-1)?.key !== key) groups.push({ key, innings: b.innings, over: b.over, team: b.battingTeam, balls: [] });
    groups.at(-1)!.balls.push(b);
  }
  return groups;
}

export function Feed({ balls, loadEarlier, loading }: { balls: BallMessage[]; loadEarlier: () => Promise<void>; loading: boolean }) {
  const groups = useMemo(() => groupByOver(balls), [balls]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (loading) return <Loading rows={6} label="Loading commentary" />;
  if (!balls.length) return <Empty title="No balls yet">Commentary appears here as soon as the first ball is bowled.</Empty>;
  return (
    <div>
      {groups.map((g, index) => {
        const runs = g.balls.reduce((a, b) => a + b.runs, 0);
        const wickets = g.balls.filter((b) => b.isWicket).length;
        const partial = index === groups.length - 1 && g.balls.at(-1)!.ball > 1;
        return (
          <section key={g.key} aria-label={`Over ${g.over + 1}, ${g.team}`}>
            <h3 className="nums flex justify-between gap-3 border-y border-line bg-field px-4 py-2 font-semibold">
              <span>Over {g.over + 1} <span className="font-normal text-muted">{g.team}</span></span>
              {!partial && <span className="font-normal text-muted">{plural(runs, 'run')}{wickets > 0 && `, ${plural(wickets, 'wicket')}`}</span>}
            </h3>
            <ol className="divide-y divide-field">
              {g.balls.map((b) => (
                <li key={b.seq} className="flex gap-3 px-4 py-3">
                  <BallChip ball={b} large />
                  <div className="min-w-0 flex-1">
                    <p className={b.isWicket || b.batterRuns >= 4 ? 'font-semibold' : ''}>{b.commentary}</p>
                    <p className="nums mt-0.5 text-sm text-muted">{b.over}.{b.ball}, {b.bowler} to {b.batter}{b.commentarySource === 'ai' && <span className="ml-2 text-four">AI commentary</span>}</p>
                  </div>
                  <span className="nums shrink-0 pt-0.5 text-sm text-muted"><span className="sr-only">Score </span>{b.score.runs}/{b.score.wickets}</span>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
      <div className="p-4 text-center">
        {error && <div className="mb-3"><Notice tone="error">{error}</Notice></div>}
        {balls[0].seq > 1 && (
          <button className="btn-quiet" disabled={busy} onClick={async () => {
            setBusy(true); setError(null);
            try { await loadEarlier(); } catch (e) { setError(messageOf(e)); } finally { setBusy(false); }
          }}>{busy ? 'Loading…' : 'Show earlier balls'}</button>
        )}
      </div>
    </div>
  );
}
