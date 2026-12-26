/** Fallback commentary built from nothing but the stored ball. Instant, free and always true. */
import { playerName, type Teams } from './engine.js';
import type { BallRow } from './types.js';

type Facts = Pick<BallRow, 'seq' | 'batterId' | 'bowlerId' | 'outId' | 'fielderId' | 'batterRuns' | 'extras' | 'extraType' | 'wicketKind' | 'length' | 'shot' | 'zone'>;

export function templateCommentary(b: Facts, teams: Teams): string {
  const n = (id: number) => playerName(teams, id);
  const batter = n(b.batterId);
  const bowler = n(b.bowlerId);
  // The sequence number picks the wording, so a ball reads the same on every client and every replay.
  const say = (...lines: string[]) => lines[b.seq % lines.length];
  const played = b.shot === 'left alone' || b.shot === 'missed' || b.shot === 'off the pads' ? null : b.shot;

  if (b.wicketKind) {
    const out = n(b.outId!);
    const fielder = b.fielderId === null ? '' : n(b.fielderId);
    switch (b.wicketKind) {
      case 'bowled': return say(`Bowled him! ${bowler} hits the stumps and ${out} has to go.`, `${out} misses, ${bowler} hits. Timber!`);
      case 'lbw': return say(`Up goes the finger! ${out} is lbw to ${bowler}.`, `Trapped in front. ${bowler} gets ${out} lbw.`);
      case 'caught': return b.fielderId === b.bowlerId
        ? `Caught and bowled! ${bowler} takes it himself and ${out} is gone.`
        : say(`In the air and taken! ${fielder} holds on and ${out} departs.`, `${out} finds the fielder. ${fielder} with the catch, ${bowler} with the wicket.`);
      case 'stumped': return `Quick work behind the stumps! ${fielder} catches ${out} out of the crease.`;
      case 'runout': return `Run out! ${fielder} gets it in and ${out} is short of the crease.`;
    }
  }
  switch (b.extraType) {
    case 'wide': return b.extras === 1 ? `${bowler} strays and the umpire signals wide.` : `Wide from ${bowler}, and it costs ${b.extras} in all.`;
    case 'noball': return b.batterRuns ? `No-ball from ${bowler}, and ${batter} adds ${b.batterRuns} off the bat. Free hit next.` : `${bowler} oversteps. No-ball, and a free hit to come.`;
    case 'bye': return `Past everything, and they take ${b.extras === 1 ? 'a bye' : `${b.extras} byes`}.`;
    case 'legbye': return `Off the pads of ${batter} for ${b.extras === 1 ? 'a leg bye' : `${b.extras} leg byes`}.`;
  }
  const ball = b.length === 'yorker' ? 'yorker' : `${b.length} ball`;
  switch (b.batterRuns) {
    case 0: return say(`A ${ball} from ${bowler}, and ${batter} cannot score.`, `${bowler} to ${batter}, ${ball}, no run.`, `Dot ball. ${bowler} keeps ${batter} quiet.`);
    case 1: return say(`${batter} works it towards ${b.zone} for a single.`, `A ${played ?? 'nudge'} towards ${b.zone}, and ${batter} takes one.`);
    case 2: return say(`Into the gap at ${b.zone}, and ${batter} comes back for two.`, `${batter} picks up a couple towards ${b.zone}.`);
    case 3: return `Good running! ${batter} gets three towards ${b.zone}.`;
    case 4: return say(`Four! ${batter} finds the rope at ${b.zone}.`, `That races away. ${batter} with a ${played ?? 'shot'} through ${b.zone} for four.`);
    default: return say(`Six! ${batter} sends ${bowler} over ${b.zone}.`, `All the way! ${batter} clears the rope at ${b.zone} for six.`);
  }
}
