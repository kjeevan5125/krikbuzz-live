/** Rewrites the three template highlights when an innings ends. Same guardrail as everything else. */
import { inningsView } from '../cricket/view.js';
import type { Bus } from '../realtime/bus.js';
import type { Matches } from '../services/matches.js';
import { inventedNames, inventedNumbers } from './grounding.js';
import type { Hub } from '../realtime/hub.js';
import type { Llm } from './llm.js';

const SYSTEM = `You write innings summaries for a cricket app. You receive a finished scorecard as JSON.
Write exactly 3 highlights, each one sentence of at most 28 words, covering different things (total, batting, bowling or a turning point).
Use only names and numbers that appear in the JSON. Do not calculate new numbers such as partnerships or percentages. Do not mention anything outside this innings.
Return JSON only: {"highlights":["...","...","..."]}`;

export function verifyHighlights(raw: unknown, source: string): string[] {
  const list = (raw as { highlights?: unknown }).highlights;
  if (!Array.isArray(list) || list.length !== 3) throw new Error('need exactly 3 highlights');
  return list.map((h) => {
    if (typeof h !== 'string' || h.length < 15 || h.length > 260) throw new Error('bad highlight');
    const bad = inventedNumbers(h, source)[0] ?? inventedNames(h, source)[0];
    if (bad) throw new Error(`ungrounded detail ${bad}`);
    return h.trim();
  });
}

export function startSummaries(llm: Llm, matches: Matches, bus: Bus, hub: Hub) {
  matches.onBowled((b) => {
    if (!b.inningsEnded) return;
    const { round, innings, score } = b.inningsEnded;
    const id = b.match.id;
    const announce = () => bus.publish({ kind: 'fanout', matchId: id, message: { type: 'summary', matchId: id, round, innings, result: b.gameEnded?.text ?? null } });
    announce();
    if (!hub.isWatched(id) || !llm.canServe('summary')) return;
    const card = inningsView(score, b.match.teams);
    const source = JSON.stringify({ ...card, result: b.gameEnded?.text, target: b.row.target ?? undefined, overs_with_runs: card.overRuns.map((runs, i) => ({ over: i + 1, runs })) });
    llm.json({ purpose: 'summary', system: SYSTEM, user: source, maxTokens: 900, timeoutMs: 15_000 }, (raw) => verifyHighlights(raw, source))
      .then((h) => matches.saveSummary(id, round, innings, h)).then(announce).catch(() => {});
  });
}
