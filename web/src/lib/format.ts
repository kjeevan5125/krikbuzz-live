import type { BallMessage } from './api';

export type Tone = 'wicket' | 'six' | 'four' | 'extra' | 'runs' | 'dot';
export function ballTone(b: BallMessage): Tone {
  if (b.isWicket) return 'wicket';
  if (b.batterRuns === 6) return 'six';
  if (b.batterRuns === 4) return 'four';
  if (b.extraType) return 'extra';
  return b.runs ? 'runs' : 'dot';
}
/** Scorer's shorthand, as it would be written in a scorebook. */
export function ballSymbol(b: BallMessage) {
  const suffix = { wide: 'wd', noball: 'nb', bye: 'b', legbye: 'lb' };
  if (b.isWicket) return b.runs ? `${b.runs}W` : 'W';
  if (b.extraType === 'noball') return b.batterRuns ? `${b.batterRuns}nb` : 'nb';
  if (b.extraType) return b.extras > 1 ? `${b.extras}${suffix[b.extraType]}` : suffix[b.extraType];
  return String(b.runs);
}
export function ballWords(b: BallMessage) {
  if (b.isWicket) return `Wicket, ${b.wicket!.player} ${b.wicket!.kind === 'runout' ? 'run out' : b.wicket!.kind}`;
  if (b.extraType) return `${{ wide: 'Wide', noball: 'No-ball', bye: 'Bye', legbye: 'Leg bye' }[b.extraType]}, ${b.runs} run${b.runs === 1 ? '' : 's'}`;
  return b.runs === 0 ? 'No run' : b.runs === 4 ? 'Four' : b.runs === 6 ? 'Six' : `${b.runs} run${b.runs === 1 ? '' : 's'}`;
}
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const clock = (iso: string | number) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const innings = (n: number) => (n === 1 ? 'first innings' : 'second innings');
