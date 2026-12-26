import { useEffect, useState } from 'react';
import type { BallMessage, MatchView } from '../lib/api';
import { ballTone, plural } from '../lib/format';
import { BallChip } from './ui';

function Plates({ value, size, pad = 0 }: { value: string; size: 'big' | 'mid'; pad?: number }) {
  const chars = value.padStart(pad, ' ').split('');
  const box = size === 'big' ? 'h-[4.6rem] w-[2.9rem] text-[4rem] @2xl:h-24 @2xl:w-16 @2xl:text-[5.4rem]' : 'h-9 w-6 text-[1.9rem] @2xl:h-14 @2xl:w-9 @2xl:text-5xl';
  return (
    <span className="inline-flex gap-1" aria-hidden="true">
      {chars.map((c, i) => c === '.' ? <span key={`dot${i}`} className="self-end font-board text-2xl leading-none font-extrabold text-white @2xl:text-4xl">.</span>
        : <span key={chars.length - i} className={`plate ${box}`}><span key={c}>{c === ' ' ? '\u00a0' : c}</span></span>)}
    </span>
  );
}

const CALLS = { wicket: 'Wicket!', six: 'Six!', four: 'Four!' } as const;

/** The hand-turned scoreboard. Number plates drop when they change, like the real thing. */
export function Board({ match: m, thisOver, lastBall }: { match: MatchView; thisOver: BallMessage[]; lastBall?: BallMessage }) {
  const [call, setCall] = useState<keyof typeof CALLS | null>(null);
  useEffect(() => {
    if (!lastBall || Date.now() - Date.parse(lastBall.ts) > 6000) return;
    const tone = ballTone(lastBall);
    setCall(tone === 'wicket' || tone === 'six' || tone === 'four' ? tone : null);
    const t = setTimeout(() => setCall(null), 2200);
    return () => clearTimeout(t);
  }, [lastBall?.seq]);

  const batter = (name: string) => m.current.batters.find((b) => b.name === name);
  const bowler = m.current.bowlers.find((b) => b.name === m.bowler);
  const callColour = { wicket: 'bg-cherry text-white', six: 'bg-six text-white', four: 'bg-four text-white' };

  return (
    <section aria-label="Scoreboard" className="on-board @container bg-board text-white">
      <p className="sr-only">{`${m.current.team} are ${m.score.runs} for ${m.score.wickets} after ${m.score.overs} overs. Run rate ${m.score.runRate.toFixed(2)}.`}</p>
      <div className="px-4 pt-4 pb-3 @2xl:px-6 @2xl:pt-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-board text-[1.75rem] leading-none font-extrabold @2xl:text-4xl">{m.current.team}</h1>
            <p className="mt-1 text-sm text-chalk">batting against {m.current.bowlingTeam}</p>
          </div>
          {call && <p className={`shrink-0 rounded-sm px-3 py-1 font-board text-2xl font-extrabold ${callColour[call]}`} aria-hidden="true">{CALLS[call]}</p>}
        </div>

        <div className="mt-4 flex items-end justify-between gap-3">
          <div className="flex items-end gap-3">
            <div><Plates value={String(m.score.runs)} size="big" pad={3} /><p className="mt-1.5 text-sm text-chalk" aria-hidden="true">Runs</p></div>
            <div><Plates value={String(m.score.wickets)} size="big" /><p className="mt-1.5 text-sm text-chalk" aria-hidden="true">Wickets</p></div>
          </div>
          <div className="flex flex-col gap-1.5 @2xl:flex-row @2xl:gap-5">
            <div><Plates value={m.score.overs} size="mid" /><p className="mt-0.5 @2xl:mt-1.5 text-sm text-chalk" aria-hidden="true">Overs of {m.oversLimit}</p></div>
            <div><Plates value={m.score.runRate.toFixed(2)} size="mid" /><p className="mt-0.5 text-sm text-chalk @2xl:mt-1.5" aria-hidden="true">Run rate</p></div>
          </div>
        </div>
      </div>

      <p className="nums bg-plate px-4 py-2.5 font-semibold @2xl:px-6">
        {m.chase
          ? <>{plural(m.chase.runsNeeded, 'run')} needed from {plural(m.chase.ballsLeft, 'ball')} <span className="font-normal text-chalk">at {m.chase.requiredRate.toFixed(2)} an over, target {m.chase.target}</span></>
          : m.previousResult && m.over < 2 ? <>Last game: {m.previousResult.text}</>
          : <>First innings <span className="font-normal text-chalk">at {m.venue}</span></>}
      </p>

      <div className="grid gap-x-8 gap-y-2 px-4 py-3 text-[0.95rem] @2xl:grid-cols-2 @2xl:px-6">
        <div className="space-y-1">
          {[m.striker, m.nonStriker].map((name, i) => {
            const b = batter(name);
            return (
              <p key={i} className="flex justify-between gap-3">
                <span className="truncate">{name}{i === 0 && <span className="ml-2 inline-block size-2 rounded-full bg-flood align-middle"><span className="sr-only">on strike</span></span>}</span>
                <span className="nums shrink-0"><strong>{b?.runs ?? 0}</strong> <span className="text-chalk">({b?.balls ?? 0})</span></span>
              </p>
            );
          })}
        </div>
        <div className="space-y-1">
          <p className="flex justify-between gap-3">
            <span className="truncate">{m.bowler} <span className="text-chalk">bowling</span></span>
            <span className="nums shrink-0"><strong>{bowler?.wickets ?? 0}/{bowler?.runs ?? 0}</strong> <span className="text-chalk">({bowler?.overs ?? '0.0'})</span></span>
          </p>
          {m.freeHit && <p className="font-semibold text-flood">Free hit</p>}
        </div>
        <div className="flex min-h-9 items-center gap-1.5 overflow-x-auto @2xl:col-span-2">
          <span className="mr-1 shrink-0 text-chalk">Over {m.over + 1}</span>
          {thisOver.map((b) => <BallChip key={b.seq} ball={b} />)}
          {thisOver.length === 0 && <span className="text-chalk">about to start</span>}
        </div>
      </div>
    </section>
  );
}

export function BoardSkeleton() {
  return (
    <div role="status" className="bg-board px-4 py-6 sm:px-6">
      <span className="sr-only">Loading the scoreboard</span>
      <div className="h-8 w-52 rounded bg-plate" />
      <div className="mt-5 flex gap-1">{[0, 1, 2, 3].map((i) => <div key={i} className="h-[4.6rem] w-[2.9rem] rounded-sm bg-plate" />)}</div>
      <div className="mt-5 h-28 rounded bg-plate/50" />
    </div>
  );
}
