/** Random but plausible T20 deliveries. Weights shift with the phase of the innings and the chase. */
import type { Teams } from './engine.js';
import type { Delivery, MatchState } from './types.js';

const pick = <T>(rng: () => number, items: readonly T[]) => items[Math.floor(rng() * items.length)];

function weighted<T extends string>(rng: () => number, weights: Record<T, number>): T {
  const entries = Object.entries(weights) as [T, number][];
  let roll = rng() * entries.reduce((sum, [, w]) => sum + w, 0);
  for (const [key, w] of entries) if ((roll -= w) < 0) return key;
  return entries[0][0];
}

const LENGTHS = ['yorker', 'full', 'good length', 'back of a length', 'short'] as const;
/** Where each shot can really go. Nobody cuts the ball to long on. */
const FULL_SHOTS = {
  drive: ['cover', 'long off', 'long on'],
  flick: ['midwicket', 'square leg', 'fine leg'],
  sweep: ['square leg', 'fine leg'],
  push: ['cover', 'midwicket'],
};
const SHORT_SHOTS = {
  cut: ['point', 'third man'],
  pull: ['midwicket', 'square leg'],
  punch: ['cover', 'point'],
  glance: ['fine leg', 'square leg'],
};

export function generateDelivery(s: MatchState, teams: Teams, oversLimit: number, rng: () => number): Delivery {
  const phase = s.over / oversLimit;
  const striker = teams[s.current.battingTeam].players[s.strikerId % 11];
  const tail = striker.position >= 7;
  const ballsLeft = oversLimit * 6 - s.current.legalBalls;
  const needed = s.target === null ? 0 : ((s.target - s.current.runs) * 6) / Math.max(1, ballsLeft);
  const attack = 1 + (phase > 0.75 ? 0.45 : phase < 0.3 ? 0.15 : -0.1) + Math.min(0.5, Math.max(0, (needed - 8) / 12)) - (tail ? 0.35 : 0);

  const event = weighted(rng, {
    dot: 33 / attack, one: 36, two: 7, three: 0.6,
    four: 11 * attack, six: 5 * attack * attack,
    wicket: 4.4 * (0.6 + 0.4 * attack) * (tail ? 1.5 : 1),
    wide: 3.4, noball: 0.5, bye: 0.5, legbye: 1.3,
  });

  const length = pick(rng, LENGTHS);
  const [shot, zones] = pick(rng, Object.entries(length === 'short' || length === 'back of a length' ? SHORT_SHOTS : FULL_SHOTS));
  const zone = pick(rng, zones);
  const base: Delivery = { batterRuns: 0, extras: 0, extraType: null, wicket: null, length, shot, zone };

  switch (event) {
    case 'dot': return base;
    case 'one': return { ...base, batterRuns: 1 };
    case 'two': return { ...base, batterRuns: 2 };
    case 'three': return { ...base, batterRuns: 3 };
    case 'four': return { ...base, batterRuns: 4 };
    case 'six': return { ...base, batterRuns: 6 };
    case 'wide': return { ...base, extras: rng() < 0.08 ? 5 : rng() < 0.15 ? 2 : 1, extraType: 'wide', shot: 'left alone' };
    case 'noball': return { ...base, extras: 1, extraType: 'noball', batterRuns: pick(rng, [0, 1, 1, 4, 6]) };
    case 'bye': return { ...base, extras: rng() < 0.2 ? 4 : 1, extraType: 'bye', shot: 'missed' };
    case 'legbye': return { ...base, extras: rng() < 0.15 ? 4 : 1, extraType: 'legbye', shot: 'off the pads' };
    case 'wicket': return wicket(s, teams, base, rng);
  }
}

function wicket(s: MatchState, teams: Teams, base: Delivery, rng: () => number): Delivery {
  const fielders = teams[s.current.battingTeam === 0 ? 1 : 0].players;
  const keeper = fielders.find((p) => p.keeper)!;
  const kind = s.freeHit ? 'runout' : weighted(rng, { caught: 58, bowled: 20, lbw: 12, runout: 7, stumped: 3 });
  switch (kind) {
    case 'bowled':
    case 'lbw': return { ...base, shot: 'missed', wicket: { kind, out: 'striker' } };
    case 'stumped': return { ...base, shot: 'missed', wicket: { kind, out: 'striker', fielderId: keeper.id } };
    case 'caught': return { ...base, wicket: { kind, out: 'striker', fielderId: pick(rng, fielders).id } };
    case 'runout': return {
      ...base,
      batterRuns: rng() < 0.4 ? 1 : 0,
      wicket: { kind, out: rng() < 0.5 ? 'striker' : 'nonStriker', fielderId: pick(rng, fielders).id },
    };
  }
}
