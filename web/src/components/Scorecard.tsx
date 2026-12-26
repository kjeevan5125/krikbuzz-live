import { useEffect, useState } from 'react';
import { api, messageOf, type InningsView, type MatchView, type Summary } from '../lib/api';
import { innings as inningsName } from '../lib/format';
import { Loading, Notice } from './ui';

function Innings({ i }: { i: InningsView }) {
  const cell = 'px-2 py-2 text-right nums';
  return (
    <section className="border-b border-line pb-4" aria-label={`${i.team} innings`}>
      <h3 className="flex items-baseline justify-between gap-3 px-4 pt-4 pb-2"><span className="font-board text-2xl font-extrabold">{i.team}</span><span className="nums text-lg font-bold">{i.runs}/{i.wickets} <span className="text-sm font-normal text-muted">({i.overs} ov)</span></span></h3>
      <table className="w-full text-[0.95rem]">
        <caption className="sr-only">{i.team} batting</caption>
        <thead className="text-sm text-muted"><tr className="border-b border-line"><th scope="col" className="px-4 py-1.5 text-left font-medium">Batter</th>{['R', 'B', '4s', '6s', 'SR'].map((h) => <th key={h} scope="col" className={`${cell} py-1.5 font-medium ${h === 'SR' ? 'pr-4' : ''}`}>{h}</th>)}</tr></thead>
        <tbody>{i.batters.map((b) => (
          <tr key={b.name} className="border-b border-field"><th scope="row" className="px-4 py-2 text-left font-normal"><span className={b.out ? '' : 'font-semibold'}>{b.name}</span><span className="block text-sm text-muted">{b.out ?? 'not out'}</span></th>
            <td className={`${cell} font-bold`}>{b.runs}</td><td className={cell}>{b.balls}</td><td className={cell}>{b.fours}</td><td className={cell}>{b.sixes}</td><td className={`${cell} pr-4`}>{b.strikeRate.toFixed(1)}</td></tr>
        ))}</tbody>
      </table>
      <p className="px-4 pt-3 text-[0.95rem]">Extras <strong className="nums">{i.extras.total}</strong> <span className="nums text-muted">(wd {i.extras.wide}, nb {i.extras.noball}, b {i.extras.bye}, lb {i.extras.legbye})</span></p>
      {i.yetToBat.length > 0 && i.wickets < 10 && <p className="px-4 pt-1 text-[0.95rem] text-muted">Yet to bat: {i.yetToBat.join(', ')}</p>}
      {i.bowlers.length > 0 && (
        <table className="mt-3 w-full text-[0.95rem]">
          <caption className="sr-only">{i.bowlingTeam} bowling</caption>
          <thead className="text-sm text-muted"><tr className="border-y border-line"><th scope="col" className="px-4 py-1.5 text-left font-medium">Bowler</th>{['O', 'R', 'W', 'Econ'].map((h) => <th key={h} scope="col" className={`${cell} py-1.5 font-medium ${h === 'Econ' ? 'pr-4' : ''}`}>{h}</th>)}</tr></thead>
          <tbody>{i.bowlers.map((b) => <tr key={b.name} className="border-b border-field"><th scope="row" className="px-4 py-2 text-left font-normal">{b.name}</th><td className={cell}>{b.overs}</td><td className={cell}>{b.runs}</td><td className={`${cell} font-bold`}>{b.wickets}</td><td className={`${cell} pr-4`}>{b.economy.toFixed(2)}</td></tr>)}</tbody>
        </table>
      )}
      {i.fallOfWickets.length > 0 && <p className="nums px-4 pt-3 text-sm text-muted">Fall of wickets: {i.fallOfWickets.map((f) => `${f.wicket}-${f.runs} (${f.player}, ${f.overs})`).join(', ')}</p>}
    </section>
  );
}

export function Scorecard({ match, version }: { match: MatchView; version: number }) {
  const [summaries, setSummaries] = useState<Summary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    api<{ summaries: Summary[] }>(`/matches/${match.id}/summaries`, { signal: stop.signal })
      .then((r) => { setSummaries(r.summaries); setError(null); })
      .catch((e) => { if (e.name !== 'AbortError') setError(messageOf(e)); });
    return () => stop.abort();
  }, [match.id, version]);
  return (
    <div>
      <Innings i={match.current} />
      {match.first && <Innings i={match.first} />}
      <section className="px-4 py-5" aria-labelledby="highlights">
        <h3 id="highlights" className="font-board text-2xl font-extrabold">Innings highlights</h3>
        {error && !summaries && <div className="mt-3"><Notice tone="error">{error}</Notice></div>}
        {!summaries && !error && <Loading rows={2} label="Loading highlights" />}
        {summaries?.length === 0 && <p className="mt-1 text-muted">Three highlights appear here when this innings ends.</p>}
        <div className="divide-y divide-line">
          {summaries?.map((s) => (
            <article key={`${s.round}.${s.innings}`} className="py-4">
              <h4 className="nums font-semibold">Game {s.round}, {inningsName(s.innings)}: {s.scorecard.team} {s.scorecard.runs}/{s.scorecard.wickets}{s.source === 'ai' && <span className="ml-2 text-sm font-normal text-four">AI summary</span>}</h4>
              <ul className="mt-2 list-disc space-y-1 pl-5">{s.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
              {s.result && <p className="mt-2 font-semibold">{s.result}</p>}
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
