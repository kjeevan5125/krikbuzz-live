/**
 * AI commentary runs beside the match, never in front of it. The ball is stored and
 * broadcast with a template line first. This worker then collects recent balls, asks for
 * better lines in one request, checks each line against its own ball and swaps it in.
 * If it is slow, broken or out of budget, the only effect is that the template line stays.
 */
import type { Hub } from '../realtime/hub.js';
import type { BowledBall, Matches } from '../services/matches.js';
import { ballMessage, type BallMessage } from '../cricket/view.js';
import { inventedNames, inventedNumbers } from './grounding.js';
import type { Llm } from './llm.js';

const MAX_BATCH = 6;
const MAX_WAITING = 12;
const MIN_GAP_MS = 6500;

const SYSTEM = `You are a lively cricket commentator. You receive a JSON list of deliveries.
Write ONE line of commentary (6 to 22 words) for each delivery.
Rules:
- Use only the facts in that delivery's own object. Nothing else exists.
- Never mention scores, totals, records, averages, milestones, history, weather, crowd size or other players.
- Do not add a number that is not in the delivery.
- Match the outcome exactly: only say six for a six, four for a four, and out for a wicket.
Return JSON only: {"lines":[{"seq":<seq>,"text":"..."}]}`;

/** The only data the model ever sees for a ball. */
export const ballFacts = (b: BallMessage) => ({
  seq: b.seq,
  bowler: b.bowler,
  batter: b.batter,
  outcome: b.wicket
    ? `WICKET, ${b.wicket.player} out ${b.wicket.kind}${b.wicket.fielder ? `, fielder ${b.wicket.fielder}` : ''}${b.batterRuns ? `, ${b.batterRuns} run completed` : ''}`
    : b.extraType
      ? `${b.extraType}, ${b.extras} extra${b.batterRuns ? ` plus ${b.batterRuns} off the bat` : ''}`
      : b.batterRuns === 0 ? 'no run' : `${b.batterRuns} run${b.batterRuns > 1 ? 's' : ''}${b.batterRuns === 4 ? ' (four)' : b.batterRuns === 6 ? ' (six)' : ''}`,
  length: b.length,
  shot: b.shot,
  zone: b.wicket && b.wicket.kind !== 'caught' ? undefined : b.zone,
});

const STATS_TALK = /\b(career|record|average|strike rate|century|centuries|half-century|milestone|debut|season|tournament|ranking|last (year|match|game)|hat-?trick|score(board)? (is|reads|moves))\b/i;

/** Returns the reason a line is unusable, or null if it is true to its ball. */
export function rejectLine(text: unknown, b: BallMessage): string | null {
  if (typeof text !== 'string') return 'not text';
  const line = text.trim();
  if (line.length < 12 || line.length > 220 || /[\n<>{}]/.test(line)) return 'bad shape';
  const { seq: _seq, ...facts } = ballFacts(b);
  const source = JSON.stringify(facts) + (b.extraType === 'noball' ? ' free hit' : '');
  const numbers = inventedNumbers(line, source);
  if (numbers.length) return `invented number ${numbers[0]}`;
  const names = inventedNames(line, source);
  if (names.length) return `invented name ${names[0]}`;
  if (STATS_TALK.test(line)) return 'talks about statistics';
  const lower = line.toLowerCase();
  if (!b.isWicket && /\b(out|gone|departs|dismissed|bowled him|timber|wicket)\b/.test(lower.replace(/\b(out(side)?|gone) (to|of|towards|for|through|over|into|wide|on)\b/g, ''))) return 'claims a wicket';
  if (b.isWicket && !/\b(out|gone|departs?|dismissed|bowled|caught|catch|takes?n?|lbw|stump|wicket|walks|timber|goes|go|falls)/.test(lower)) return 'misses the wicket';
  if (b.batterRuns !== 6 && /\b(six|sixer|maximum)\b/.test(lower)) return 'claims a six';
  if (b.batterRuns !== 4 && /\b(boundary|four)\b/.test(lower) && b.extras !== 4) return 'claims a four';
  if (b.runs > 0 && /\b(dot ball|no run)\b/.test(lower)) return 'claims a dot';
  return null;
}

export class CommentaryWorker {
  private waiting = new Map<string, { ball: BallMessage; at: number }[]>();
  private busy = false;
  private lastCall = 0;
  private timer: NodeJS.Timeout;
  stats = { accepted: 0, rejected: 0, skipped: 0 };

  constructor(private llm: Llm, private matches: Matches, private hub: Hub) {
    // Starting right after a ball leaves the longest quiet gap before the next one.
    if (llm.enabled) matches.onBowled((b) => { this.add(b); setTimeout(() => void this.run(), 100); });
    this.timer = setInterval(() => void this.run(), 5000);
  }

  private add(b: BowledBall) {
    const id = b.match.id;
    // With nobody watching, a free tier budget would be spent on lines nobody reads.
    if (!this.hub.isWatched(id)) { this.stats.skipped++; return; }
    const list = this.waiting.get(id) ?? [];
    list.push({ ball: ballMessage(id, b.match.teams, b.row), at: Date.now() });
    while (list.length > MAX_WAITING) { list.shift(); this.stats.skipped++; }
    this.waiting.set(id, list);
  }

  private async run() {
    if (this.busy || Date.now() - this.lastCall < MIN_GAP_MS || !this.llm.canServe('commentary')) return;
    const [id, list] = [...this.waiting].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
    if (!id || !list?.length) return;
    if (list.length < MAX_BATCH && Date.now() - list[0].at < 9000) return;
    this.busy = true;
    this.lastCall = Date.now();
    const batch = list.splice(0, MAX_BATCH).map((x) => x.ball);
    try {
      const lines = await this.llm.json(
        { purpose: 'commentary', system: SYSTEM, user: JSON.stringify(batch.map(ballFacts)), maxTokens: 1200, timeoutMs: 12_000 },
        (raw) => {
          const out = (raw as { lines?: { seq: unknown; text: unknown }[] }).lines;
          if (!Array.isArray(out)) throw new Error('no lines');
          return out;
        });
      const good: { ballSeq: number; text: string }[] = [];
      for (const ball of batch) {
        const line = lines.find((l) => Number(l?.seq) === ball.seq);
        const reason = line ? rejectLine(line.text, ball) : 'missing';
        if (reason) { this.stats.rejected++; continue; }
        good.push({ ballSeq: ball.seq, text: (line!.text as string).trim() });
      }
      this.stats.accepted += good.length;
      if (good.length) await this.matches.saveCommentary(id, good);
    } catch {
      this.stats.skipped += batch.length; // Already logged by the client. Template lines stay.
    } finally {
      this.busy = false;
    }
  }

  close() {
    clearInterval(this.timer);
  }
}
