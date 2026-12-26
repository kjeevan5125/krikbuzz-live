/** Turns stored match data into short numbered facts. This is everything the assistant is allowed to know. */
import type { BallMessage, InningsView, MatchView } from '../cricket/view.js';

export interface Fact { id: string; text: string }

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const topBatter = (i: InningsView) => [...i.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
export const topBowler = (i: InningsView) =>
  [...i.bowlers].filter((b) => b.wickets > 0).sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] ?? null;

export function describeBall(b: BallMessage) {
  const parts: string[] = [];
  if (b.wicket) parts.push(`WICKET ${b.wicket.player} ${b.wicket.kind}`);
  if (b.extraType) parts.push(plural(b.extras, b.extraType));
  if (b.batterRuns) parts.push(b.batterRuns === 4 ? 'four' : b.batterRuns === 6 ? 'six' : plural(b.batterRuns, 'run'));
  return parts.join(' and ') || 'dot ball';
}

/** A plain, explainable estimate. It is labelled as an estimate wherever it appears. */
export function winEstimate(m: MatchView): { team: string; percent: number; basis: string } {
  const logistic = (x: number) => 1 / (1 + Math.exp(-x));
  let p: number;
  let basis: string;
  if (m.chase) {
    const wicketsLeft = 10 - m.current.wickets;
    const expected = (m.chase.ballsLeft / 6) * 8.2 * Math.min(1, 0.35 + wicketsLeft * 0.095);
    p = logistic((expected - m.chase.runsNeeded) / Math.max(6, Math.sqrt(m.chase.ballsLeft) * 2.2));
    basis = `${plural(m.chase.runsNeeded, 'run')} needed from ${plural(m.chase.ballsLeft, 'ball')} with ${plural(wicketsLeft, 'wicket')} in hand`;
  } else {
    const left = m.oversLimit * 6 - m.current.legalBalls;
    const projected = m.current.runs + (left / 6) * 8.2 * Math.min(1, 0.35 + (10 - m.current.wickets) * 0.095);
    p = logistic((projected - 163) / 24);
    basis = `${m.current.team} are ${m.current.runs}/${m.current.wickets} after ${m.current.overs} overs, batting first`;
  }
  const batting = p >= 0.5;
  const percent = Math.min(97, Math.max(50, Math.round((batting ? p : 1 - p) * 100)));
  return { team: batting ? m.current.team : m.current.bowlingTeam, percent, basis };
}

function inningsFacts(i: InningsView, label: string): string[] {
  const top = topBatter(i);
  const bowl = topBowler(i);
  const fours = i.batters.reduce((a, b) => a + b.fours, 0);
  const sixes = i.batters.reduce((a, b) => a + b.sixes, 0);
  return [
    `${label}: ${i.team} (batting) score is ${i.runs}/${i.wickets} (${plural(i.runs, 'run')}, ${plural(i.wickets, 'wicket')} fallen) in ${i.overs} overs. Current run rate ${i.runRate.toFixed(2)}. Bowling: ${i.bowlingTeam}.`,
    `${label}: top scorer is ${top.name} with ${plural(top.runs, 'run')} off ${plural(top.balls, 'ball')}.`,
    bowl ? `${label}: leading wicket taker is ${bowl.name} with ${plural(bowl.wickets, 'wicket')} for ${plural(bowl.runs, 'run')} in ${bowl.overs} overs.` : `${label}: no bowler has taken a wicket yet.`,
    `${label}: ${i.team} have hit ${plural(fours, 'four')} and ${sixes} ${sixes === 1 ? 'six' : 'sixes'}. Extras ${i.extras.total} (wides ${i.extras.wide}, no-balls ${i.extras.noball}, byes ${i.extras.bye}, leg byes ${i.extras.legbye}).`,
    ...i.batters.map((b) => `${label} batting: ${b.name} ${b.runs} off ${b.balls} balls, ${b.fours} fours, ${b.sixes} sixes, strike rate ${b.strikeRate}, ${b.out ?? 'not out'}.`),
    i.yetToBat.length ? `${label}: yet to bat are ${i.yetToBat.join(', ')}.` : '',
    ...i.bowlers.map((b) => `${label} bowling: ${b.name} ${b.overs} overs, ${b.runs} runs conceded, ${plural(b.wickets, 'wicket')}, economy ${b.economy.toFixed(2)}.`),
    ...i.fallOfWickets.map((f) => `${label}: wicket ${f.wicket} fell at ${f.runs} runs, ${f.overs} overs (${f.player}).`),
    i.overRuns.length ? `${label}: runs in each completed over: ${i.overRuns.map((r, n) => `over ${n + 1}: ${r}`).join(', ')}.` : '',
  ].filter(Boolean);
}

export interface OverSummary { number: number; innings: number; balls: BallMessage[] }

export function overText(o: OverSummary) {
  const runs = o.balls.reduce((a, b) => a + b.runs, 0);
  const wickets = o.balls.filter((b) => b.isWicket).length;
  return `Over ${o.number} of innings ${o.innings}, bowled by ${o.balls[0].bowler}, went for ${plural(runs, 'run')} and ${plural(wickets, 'wicket')}: ${o.balls.map(describeBall).join(', ')}.`;
}

export function buildFacts(m: MatchView, previousOver: OverSummary | null, thisOver: BallMessage[]): Fact[] {
  const win = winEstimate(m);
  const lines = [
    `Match: ${m.teams[0].name} v ${m.teams[1].name}, ${m.oversLimit} overs a side at ${m.venue}. Innings ${m.innings} is in progress.`,
    ...inningsFacts(m.current, m.innings === 2 ? 'Current innings (2)' : 'Current innings (1)'),
    `At the crease: ${m.striker} (on strike) and ${m.nonStriker}. Bowler: ${m.bowler}.`,
    m.chase
      ? `Chase: target ${m.chase.target}. ${m.current.team} need ${plural(m.chase.runsNeeded, 'run')} from ${plural(m.chase.ballsLeft, 'ball')}, required run rate ${m.chase.requiredRate.toFixed(2)}.`
      : `No target yet because ${m.current.team} are batting first.`,
    `Win estimate: ${win.team} are favourites at about ${win.percent}%. This is a simple estimate from the current score, based on ${win.basis}.`,
    previousOver ? `Previous over: ${overText(previousOver)}` : 'Previous over: no over has been completed in this innings yet.',
    thisOver.length ? `This over so far: ${thisOver.map(describeBall).join(', ')}. Last ball: ${thisOver.at(-1)!.bowler} to ${thisOver.at(-1)!.batter}, ${describeBall(thisOver.at(-1)!)}.` : 'This over so far: no ball has been bowled.',
    ...(m.first ? inningsFacts(m.first, 'First innings') : []),
    m.previousResult ? `Previous game in this series: ${m.previousResult.text}.` : '',
  ].filter(Boolean);
  return lines.map((text, i) => ({ id: `F${i + 1}`, text }));
}
