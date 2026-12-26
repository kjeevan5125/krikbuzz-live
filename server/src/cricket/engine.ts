/**
 * The scoring engine. Pure functions only: no clock, no database, no randomness
 * except the `rng` that is passed in. That makes every scoring rule unit testable.
 */
import type { ApplyResult, BatterLine, BowlerLine, Delivery, InningsScore, MatchState, Team } from './types.js';

export type Teams = [Team, Team];
export const BALLS_PER_OVER = 6;
export const MAX_WICKETS = 10;

export const formatOvers = (legalBalls: number) =>
  `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;

/** Runs per over from legal balls only: 7 runs in 1.1 overs is 7 / (7/6) = 6.00. */
export const runRate = (runs: number, legalBalls: number) =>
  legalBalls === 0 ? 0 : Math.round((runs * BALLS_PER_OVER * 100) / legalBalls) / 100;

const player = (teams: Teams, id: number) => teams[id < 11 ? 0 : 1].players[id % 11];
export const playerName = (teams: Teams, id: number) => player(teams, id).name;

const newBatter = (id: number): BatterLine => ({ id, runs: 0, balls: 0, fours: 0, sixes: 0, out: null });

function newInnings(battingTeam: 0 | 1, teams: Teams): InningsScore {
  const order = teams[battingTeam].players;
  return {
    battingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wide: 0, noball: 0, bye: 0, legbye: 0 },
    batters: [newBatter(order[0].id), newBatter(order[1].id)],
    bowlers: [],
    fallOfWickets: [],
    overRuns: [],
  };
}

/** Picks from the bowlers with most overs left, never the one who just bowled, so quotas always work out. */
function pickBowler(score: InningsScore, teams: Teams, last: number | null, oversLimit: number, rng: () => number) {
  const quota = Math.ceil(oversLimit / 5);
  const bowling = teams[score.battingTeam === 0 ? 1 : 0].players.filter((p) => p.bowls);
  const left = (id: number) => quota - Math.ceil((score.bowlers.find((b) => b.id === id)?.balls ?? 0) / BALLS_PER_OVER);
  const eligible = bowling
    .filter((p) => p.id !== last && left(p.id) > 0)
    .sort((a, b) => left(b.id) - left(a.id));
  const best = eligible.filter((p) => left(p.id) === left(eligible[0].id));
  return best[Math.floor(rng() * best.length)].id;
}

function startInnings(
  base: Pick<MatchState, 'round' | 'innings' | 'target' | 'first' | 'previousResult'>,
  battingTeam: 0 | 1,
  teams: Teams,
  oversLimit: number,
  rng: () => number,
): MatchState {
  const current = newInnings(battingTeam, teams);
  return {
    ...base,
    over: 0,
    deliveriesInOver: 0,
    legalInOver: 0,
    runsInOver: 0,
    strikerId: current.batters[0].id,
    nonStrikerId: current.batters[1].id,
    bowlerId: pickBowler(current, teams, null, oversLimit, rng),
    lastBowlerId: null,
    freeHit: false,
    current,
  };
}

export function newGame(
  round: number,
  teams: Teams,
  oversLimit: number,
  rng: () => number,
  previousResult: MatchState['previousResult'] = null,
): MatchState {
  const battingFirst = (round % 2 === 1 ? 0 : 1) as 0 | 1;
  return startInnings({ round, innings: 1, target: null, first: null, previousResult }, battingFirst, teams, oversLimit, rng);
}

function describeOut(d: Delivery, bowler: string, fielder: string | null) {
  switch (d.wicket!.kind) {
    case 'bowled': return `b ${bowler}`;
    case 'lbw': return `lbw b ${bowler}`;
    case 'caught': return fielder === bowler ? `c & b ${bowler}` : `c ${fielder} b ${bowler}`;
    case 'stumped': return `st ${fielder} b ${bowler}`;
    case 'runout': return `run out (${fielder})`;
  }
}

function assertValid(d: Delivery, state: MatchState) {
  const whole = (n: number) => Number.isInteger(n) && n >= 0;
  if (!whole(d.batterRuns) || !whole(d.extras)) throw new Error('Runs must be whole numbers');
  if (d.extraType === null && d.extras !== 0) throw new Error('Extras need a type');
  if (d.extraType !== null && d.extras < 1) throw new Error('An extra is worth at least one run');
  if (d.extraType === 'noball' && d.extras !== 1) throw new Error('A no-ball is one extra');
  if (d.extraType !== null && d.extraType !== 'noball' && d.batterRuns !== 0) throw new Error('No bat runs on this extra');
  if (d.wicket && d.wicket.kind !== 'runout' && (state.freeHit || d.extraType === 'noball' || d.extraType === 'wide'))
    throw new Error('Only a run out is possible here');
}

export function applyDelivery(
  input: MatchState,
  d: Delivery,
  teams: Teams,
  oversLimit: number,
  rng: () => number,
): ApplyResult {
  assertValid(d, input);
  const s: MatchState = structuredClone(input);
  const score = s.current;
  const isLegal = d.extraType !== 'wide' && d.extraType !== 'noball';
  const total = d.batterRuns + d.extras;
  const { round, innings, over, strikerId, nonStrikerId, bowlerId } = s;

  let bowler: BowlerLine | undefined = score.bowlers.find((b) => b.id === bowlerId);
  if (!bowler) score.bowlers.push((bowler = { id: bowlerId, balls: 0, runs: 0, wickets: 0 }));
  const striker = score.batters.find((b) => b.id === strikerId)!;

  score.runs += total;
  s.runsInOver += total;
  s.deliveriesInOver += 1;
  if (d.extraType) score.extras[d.extraType] += d.extras;
  // Byes and leg byes are not charged to the bowler. Wides and no-balls are.
  bowler.runs += d.batterRuns + (isLegal ? 0 : d.extras);
  // A no-ball counts as a ball faced. A wide does not.
  if (d.extraType !== 'wide') striker.balls += 1;
  striker.runs += d.batterRuns;
  if (d.batterRuns === 4) striker.fours += 1;
  if (d.batterRuns === 6) striker.sixes += 1;
  if (isLegal) {
    score.legalBalls += 1;
    s.legalInOver += 1;
    bowler.balls += 1;
  }

  // Runs actually run between the wickets decide who faces next.
  const ran = d.extraType === 'wide' ? d.extras - 1 : d.extraType === 'noball' ? d.batterRuns : total;
  if (ran % 2 === 1) [s.strikerId, s.nonStrikerId] = [s.nonStrikerId, s.strikerId];

  let outId: number | null = null;
  if (d.wicket) {
    outId = d.wicket.out === 'striker' ? strikerId : nonStrikerId;
    const fielder = d.wicket.fielderId === undefined ? null : playerName(teams, d.wicket.fielderId);
    score.wickets += 1;
    if (d.wicket.kind !== 'runout') bowler.wickets += 1;
    score.batters.find((b) => b.id === outId)!.out = describeOut(d, playerName(teams, bowlerId), fielder);
    score.fallOfWickets.push({ runs: score.runs, wicket: score.wickets, legalBalls: score.legalBalls, playerId: outId });
    const next = teams[score.battingTeam].players[score.batters.length];
    if (score.wickets < MAX_WICKETS && next) {
      score.batters.push(newBatter(next.id));
      if (s.strikerId === outId) s.strikerId = next.id;
      else s.nonStrikerId = next.id;
    }
  }

  s.freeHit = d.extraType === 'noball' || (input.freeHit && !isLegal);

  const chased = s.target !== null && score.runs >= s.target;
  const overDone = s.legalInOver === BALLS_PER_OVER;
  const inningsDone = chased || score.wickets >= MAX_WICKETS || score.legalBalls >= oversLimit * BALLS_PER_OVER;

  const ball: ApplyResult['ball'] = {
    round, innings, over,
    ball: isLegal ? s.legalInOver : s.legalInOver + 1,
    isLegal,
    batterRuns: d.batterRuns, extras: d.extras, extraType: d.extraType,
    wicketKind: d.wicket?.kind ?? null, outId, fielderId: d.wicket?.fielderId ?? null,
    batterId: strikerId, nonStrikerId, bowlerId,
    length: d.length, shot: d.shot, zone: d.zone,
    scoreRuns: score.runs, scoreWickets: score.wickets, scoreLegalBalls: score.legalBalls,
    target: s.target,
  };

  const overEnded = overDone || inningsDone ? { round, innings, over, runs: s.runsInOver } : null;
  if (overEnded) score.overRuns.push(s.runsInOver);

  if (!inningsDone) {
    if (overDone) {
      [s.strikerId, s.nonStrikerId] = [s.nonStrikerId, s.strikerId];
      s.over += 1;
      s.deliveriesInOver = s.legalInOver = s.runsInOver = 0;
      s.lastBowlerId = bowlerId;
      s.bowlerId = pickBowler(score, teams, bowlerId, oversLimit, rng);
    }
    return { state: s, ball, overEnded, inningsEnded: null, gameEnded: null };
  }

  const inningsEnded = { round, innings, score };
  if (innings === 1) {
    const chasing = (score.battingTeam === 0 ? 1 : 0) as 0 | 1;
    const next = startInnings(
      { round, innings: 2, target: score.runs + 1, first: score, previousResult: s.previousResult },
      chasing, teams, oversLimit, rng,
    );
    return { state: next, ball, overEnded, inningsEnded, gameEnded: null };
  }

  const text = describeResult(s, teams, oversLimit);
  return {
    state: newGame(round + 1, teams, oversLimit, rng, { round, text }),
    ball, overEnded, inningsEnded, gameEnded: { round, text },
  };
}

function describeResult(s: MatchState, teams: Teams, oversLimit: number) {
  const chaser = teams[s.current.battingTeam];
  const defender = teams[s.first!.battingTeam];
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (s.current.runs >= s.target!) {
    const left = oversLimit * BALLS_PER_OVER - s.current.legalBalls;
    return `${chaser.name} won by ${plural(MAX_WICKETS - s.current.wickets, 'wicket')}${left ? ` with ${plural(left, 'ball')} left` : ''}`;
  }
  if (s.current.runs === s.target! - 1) return 'Match tied';
  return `${defender.name} won by ${plural(s.target! - 1 - s.current.runs, 'run')}`;
}

/* ---------- Prediction windows ---------- */

export type OverCheck = 'open' | 'locked' | 'invalid';

/** An over locks the instant its first delivery is bowled, even if that delivery is a wide. */
export function overStatus(s: MatchState, innings: number, over: number, oversLimit: number): OverCheck {
  if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 0 || over >= oversLimit) return 'invalid';
  if (innings !== s.innings) return innings > s.innings ? 'open' : 'locked';
  if (over !== s.over) return over > s.over ? 'open' : 'locked';
  return s.deliveriesInOver === 0 ? 'open' : 'locked';
}

/** The over the interface should invite a prediction for, or null in the last over of the game. */
export function nextOver(s: MatchState, oversLimit: number): { innings: number; over: number } | null {
  if (s.deliveriesInOver === 0) return { innings: s.innings, over: s.over };
  if (s.over + 1 < oversLimit) return { innings: s.innings, over: s.over + 1 };
  return s.innings === 1 ? { innings: 2, over: 0 } : null;
}

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];
export const bucketFor = (runs: number): Bucket => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
export function scorePrediction(bucket: Bucket, runs: number) {
  const distance = Math.abs(BUCKETS.indexOf(bucket) - BUCKETS.indexOf(bucketFor(runs)));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}
