/** Converts stored rows and state into the JSON the API and WebSocket send. */
import { formatOvers, nextOver, playerName, runRate, type Teams } from './engine.js';
import { templateCommentary } from './commentary.js';
import type { BallRow, InningsScore, MatchState } from './types.js';

export interface MatchRecord {
  id: string;
  title: string;
  venue: string;
  teams: Teams;
  oversLimit: number;
  permanent: boolean;
  live: boolean;
  lastSeq: number;
  lastBallAt: Date | null;
  state: MatchState;
}

export function ballMessage(matchId: string, teams: Teams, b: BallRow) {
  const name = (id: number | null) => (id === null ? null : playerName(teams, id));
  return {
    type: 'ball' as const,
    matchId,
    seq: b.seq,
    round: b.round,
    innings: b.innings,
    over: b.over,
    ball: b.ball,
    runs: b.batterRuns + b.extras,
    batterRuns: b.batterRuns,
    extras: b.extras,
    extraType: b.extraType,
    isLegal: b.isLegal,
    isWicket: b.wicketKind !== null,
    wicket: b.wicketKind ? { kind: b.wicketKind, player: name(b.outId), fielder: name(b.fielderId) } : null,
    batter: name(b.batterId),
    nonStriker: name(b.nonStrikerId),
    bowler: name(b.bowlerId),
    length: b.length,
    shot: b.shot,
    zone: b.zone,
    battingTeam: teams[b.batterId < 11 ? 0 : 1].short,
    score: {
      runs: b.scoreRuns,
      wickets: b.scoreWickets,
      legalBalls: b.scoreLegalBalls,
      overs: formatOvers(b.scoreLegalBalls),
      runRate: runRate(b.scoreRuns, b.scoreLegalBalls),
      target: b.target,
    },
    commentary: b.aiCommentary ?? templateCommentary(b, teams),
    commentarySource: b.aiCommentary ? ('ai' as const) : ('template' as const),
    ts: b.bowledAt.toISOString(),
  };
}
export type BallMessage = ReturnType<typeof ballMessage>;

export function inningsView(score: InningsScore, teams: Teams) {
  const strikeRate = (runs: number, balls: number) => (balls ? Math.round((runs * 1000) / balls) / 10 : 0);
  return {
    team: teams[score.battingTeam].name,
    short: teams[score.battingTeam].short,
    bowlingTeam: teams[score.battingTeam === 0 ? 1 : 0].name,
    runs: score.runs,
    wickets: score.wickets,
    legalBalls: score.legalBalls,
    overs: formatOvers(score.legalBalls),
    runRate: runRate(score.runs, score.legalBalls),
    extras: { ...score.extras, total: Object.values(score.extras).reduce((a, b) => a + b, 0) },
    batters: score.batters.map(({ id, ...b }) => ({ name: playerName(teams, id), ...b, strikeRate: strikeRate(b.runs, b.balls) })),
    yetToBat: teams[score.battingTeam].players.slice(score.batters.length).map((p) => p.name),
    bowlers: score.bowlers.map((b) => ({
      name: playerName(teams, b.id), overs: formatOvers(b.balls), balls: b.balls, runs: b.runs, wickets: b.wickets, economy: runRate(b.runs, b.balls),
    })),
    fallOfWickets: score.fallOfWickets.map((f) => ({ wicket: f.wicket, runs: f.runs, overs: formatOvers(f.legalBalls), player: playerName(teams, f.playerId) })),
    overRuns: score.overRuns,
  };
}
export type InningsView = ReturnType<typeof inningsView>;

export function matchView(m: MatchRecord) {
  const s = m.state;
  const current = inningsView(s.current, m.teams);
  const ballsLeft = m.oversLimit * 6 - s.current.legalBalls;
  const needed = s.target === null ? null : s.target - s.current.runs;
  return {
    id: m.id,
    title: m.title,
    venue: m.venue,
    permanent: m.permanent,
    status: m.live ? 'live' : 'paused',
    oversLimit: m.oversLimit,
    teams: m.teams.map((t) => ({ name: t.name, short: t.short })),
    seq: m.lastSeq,
    lastBallAt: m.lastBallAt?.toISOString() ?? null,
    round: s.round,
    innings: s.innings,
    over: s.over,
    deliveriesInOver: s.deliveriesInOver,
    runsInOver: s.runsInOver,
    freeHit: s.freeHit,
    striker: playerName(m.teams, s.strikerId),
    nonStriker: playerName(m.teams, s.nonStrikerId),
    bowler: playerName(m.teams, s.bowlerId),
    score: { team: current.short, runs: current.runs, wickets: current.wickets, overs: current.overs, runRate: current.runRate },
    chase: needed === null ? null : { target: s.target!, runsNeeded: needed, ballsLeft, requiredRate: runRate(needed, ballsLeft) },
    current,
    first: s.first ? inningsView(s.first, m.teams) : null,
    previousResult: s.previousResult,
    nextOver: nextOver(s, m.oversLimit),
  };
}
export type MatchView = ReturnType<typeof matchView>;
