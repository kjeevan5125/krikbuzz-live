import type { InningsView } from '../cricket/view.js';

/** Three true sentences from a finished scorecard. Used at once, and kept if the AI version fails. */
export function templateHighlights(card: InningsView): string[] {
  const bat = [...card.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const bowl = [...card.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const best = card.overRuns.indexOf(Math.max(...card.overRuns));
  return [
    `${card.team} finished on ${card.runs}/${card.wickets} in ${card.overs} overs, a run rate of ${card.runRate.toFixed(2)}.`,
    `${bat.name} top scored with ${bat.runs} from ${bat.balls} balls, including ${bat.fours} fours and ${bat.sixes} sixes.`,
    bowl.wickets
      ? `${bowl.name} was the pick of the bowlers with ${bowl.wickets}/${bowl.runs} from ${bowl.overs} overs.`
      : `The biggest over was number ${best + 1}, which went for ${card.overRuns[best]} runs.`,
  ];
}
