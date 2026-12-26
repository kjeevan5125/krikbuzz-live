import { describe, expect, it } from 'vitest';
import { applyDelivery, bucketFor, formatOvers, newGame, nextOver, overStatus, runRate, scorePrediction, type Teams } from '../src/cricket/engine.js';
import { generateDelivery } from '../src/cricket/generate.js';
import { buildTeam } from '../src/cricket/squads.js';
import type { Delivery, MatchState } from '../src/cricket/types.js';

const teams: Teams = [buildTeam('DEC', 0), buildTeam('KNK', 1)];
/** Small seeded generator so failures can be reproduced. */
export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = seeded(1);
const d = (over: Partial<Delivery> = {}): Delivery => ({ batterRuns: 0, extras: 0, extraType: null, wicket: null, length: 'full', shot: 'drive', zone: 'cover', ...over });
const play = (state: MatchState, balls: Delivery[], overs = 20) => {
  let last = null as ReturnType<typeof applyDelivery> | null;
  for (const b of balls) { last = applyDelivery(state, b, teams, overs, rng); state = last.state; }
  return { state, last: last! };
};
const start = () => newGame(1, teams, 20, rng);

describe('overs and run rate', () => {
  it('formats overs from legal balls', () => {
    expect([0, 5, 6, 7, 119, 120].map(formatOvers)).toEqual(['0.0', '0.5', '1.0', '1.1', '19.5', '20.0']);
  });
  it('uses legal balls, not decimal overs', () => {
    expect(runRate(7, 7)).toBe(6);
    expect(runRate(0, 0)).toBe(0);
    expect(runRate(5, 0)).toBe(0);
  });
});

describe('extras', () => {
  it('wides and no-balls add runs but not a legal ball', () => {
    const { state } = play(start(), [d({ extras: 1, extraType: 'wide' }), d({ extras: 1, extraType: 'noball', batterRuns: 4 })]);
    expect(state.current).toMatchObject({ runs: 6, legalBalls: 0, extras: { wide: 1, noball: 1 } });
    expect(state.deliveriesInOver).toBe(2);
    expect(state.current.batters[0]).toMatchObject({ runs: 4, balls: 1, fours: 1 });
    expect(state.current.bowlers[0]).toMatchObject({ runs: 6, balls: 0 });
  });
  it('byes and leg byes are legal and not charged to the bowler', () => {
    const { state } = play(start(), [d({ extras: 4, extraType: 'bye' }), d({ extras: 1, extraType: 'legbye' })]);
    expect(state.current).toMatchObject({ runs: 5, legalBalls: 2 });
    expect(state.current.bowlers[0]).toMatchObject({ runs: 0, balls: 2 });
  });
  it('an over needs six legal balls', () => {
    const { state, last } = play(start(), [d(), d(), d({ extras: 1, extraType: 'wide' }), d(), d(), d()]);
    expect(last.overEnded).toBeNull();
    expect(state.over).toBe(0);
    const end = play(state, [d({ batterRuns: 2 })]);
    expect(end.last.overEnded).toEqual({ round: 1, innings: 1, over: 0, runs: 3 });
    expect(end.state).toMatchObject({ over: 1, deliveriesInOver: 0 });
  });
  it('a no-ball gives a free hit that survives a wide', () => {
    const a = play(start(), [d({ extras: 1, extraType: 'noball' })]).state;
    expect(a.freeHit).toBe(true);
    const b = play(a, [d({ extras: 1, extraType: 'wide' })]).state;
    expect(b.freeHit).toBe(true);
    expect(() => play(b, [d({ wicket: { kind: 'bowled', out: 'striker' } })])).toThrow();
    expect(play(b, [d()]).state.freeHit).toBe(false);
  });
});

describe('strike and wickets', () => {
  it('rotates on odd runs and at the end of the over', () => {
    const s = start();
    expect(play(s, [d({ batterRuns: 1 })]).state.strikerId).toBe(s.nonStrikerId);
    expect(play(s, [d({ extras: 2, extraType: 'wide' })]).state.strikerId).toBe(s.nonStrikerId);
    expect(play(s, Array(6).fill(d())).state.strikerId).toBe(s.nonStrikerId);
  });
  it('credits the bowler except for run outs', () => {
    const { state } = play(start(), [d({ wicket: { kind: 'bowled', out: 'striker' } }), d({ wicket: { kind: 'runout', out: 'nonStriker', fielderId: 12 } })]);
    expect(state.current.wickets).toBe(2);
    expect(state.current.bowlers[0].wickets).toBe(1);
    expect(state.current.batters).toHaveLength(4);
  });
  it('ends the innings at ten wickets and sets a target', () => {
    const outs = Array(10).fill(d({ wicket: { kind: 'bowled', out: 'striker' } }));
    const { state, last } = play(start(), outs);
    expect(last.inningsEnded?.score.wickets).toBe(10);
    expect(last.overEnded).toMatchObject({ over: 1, runs: 0 });
    expect(state).toMatchObject({ innings: 2, target: 1, over: 0 });
  });
  it('ends the game the moment the target is reached', () => {
    const outs = Array(10).fill(d({ wicket: { kind: 'bowled', out: 'striker' } }));
    const { last } = play(start(), [...outs, d({ batterRuns: 1 })]);
    expect(last.gameEnded?.text).toBe('Konkan Kites won by 10 wickets with 119 balls left');
    expect(last.state).toMatchObject({ round: 2, innings: 1 });
  });
});

describe('predictions', () => {
  it('locks an over on its first delivery, even a wide', () => {
    let s = start();
    expect(overStatus(s, 1, 0, 20)).toBe('open');
    s = play(s, [d({ extras: 1, extraType: 'wide' })]).state;
    expect(overStatus(s, 1, 0, 20)).toBe('locked');
    expect(overStatus(s, 1, 1, 20)).toBe('open');
    expect(overStatus(s, 2, 0, 20)).toBe('open');
    expect(overStatus(s, 1, 20, 20)).toBe('invalid');
    expect(overStatus(s, 3, 0, 20)).toBe('invalid');
    expect(nextOver(s, 20)).toEqual({ innings: 1, over: 1 });
  });
  it('scores 10, 3 and 0', () => {
    expect([0, 5, 6, 10, 11, 36].map(bucketFor)).toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
    expect([scorePrediction('0-5', 3), scorePrediction('0-5', 8), scorePrediction('0-5', 14), scorePrediction('6-10', 14)]).toEqual([10, 3, 0, 3]);
  });
});

describe('300 simulated games', () => {
  it('always reconcile with an independent recount', () => {
    const r = seeded(42);
    let s = newGame(1, teams, 20, r);
    let runs = 0, wickets = 0, legal = 0, overTotal = 0, firstInningsTotal = 0, games = 0;
    while (games < 300) {
      const before = s;
      const out = applyDelivery(s, generateDelivery(s, teams, 20, r), teams, 20, r);
      const b = out.ball;
      runs += b.batterRuns + b.extras; overTotal += b.batterRuns + b.extras;
      if (b.wicketKind) wickets++;
      if (b.isLegal) legal++;
      expect([b.scoreRuns, b.scoreWickets, b.scoreLegalBalls]).toEqual([runs, wickets, legal]);
      expect(b.over).toBe(before.over);
      if (out.overEnded) { expect(out.overEnded.runs).toBe(overTotal); overTotal = 0; }
      if (out.inningsEnded) {
        const i = out.inningsEnded.score;
        const ex = Object.values(i.extras).reduce((a, x) => a + x, 0);
        expect(i.batters.reduce((a, x) => a + x.runs, 0) + ex).toBe(runs);
        expect(i.bowlers.reduce((a, x) => a + x.runs, 0) + i.extras.bye + i.extras.legbye).toBe(runs);
        expect(i.bowlers.every((x) => x.balls <= 24)).toBe(true);
        expect(i.overRuns.reduce((a, x) => a + x, 0)).toBe(runs);
        expect(legal).toBeLessThanOrEqual(120);
        if (out.inningsEnded.innings === 1) firstInningsTotal += runs;
        runs = wickets = legal = 0;
      }
      if (out.gameEnded) games++;
      s = out.state;
    }
    const mean = firstInningsTotal / 300;
    expect(mean).toBeGreaterThan(135);
    expect(mean).toBeLessThan(195);
  });
});
