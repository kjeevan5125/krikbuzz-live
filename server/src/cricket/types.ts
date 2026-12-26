export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';
export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'runout' | 'stumped';

export interface Player {
  id: number;
  name: string;
  team: 0 | 1;
  /** Batting order, 0 to 10. */
  position: number;
  bowls: boolean;
  keeper: boolean;
}

export interface Team {
  name: string;
  short: string;
  players: Player[];
}

/** What physically happened. The engine turns this into score changes. */
export interface Delivery {
  batterRuns: number;
  extras: number;
  extraType: ExtraType | null;
  wicket: { kind: WicketKind; out: 'striker' | 'nonStriker'; fielderId?: number } | null;
  length: string;
  shot: string;
  zone: string;
}

export interface BatterLine {
  id: number;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: string | null;
}

export interface BowlerLine {
  id: number;
  balls: number;
  runs: number;
  wickets: number;
}

export interface InningsScore {
  battingTeam: 0 | 1;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: { wide: number; noball: number; bye: number; legbye: number };
  batters: BatterLine[];
  bowlers: BowlerLine[];
  fallOfWickets: { runs: number; wicket: number; legalBalls: number; playerId: number }[];
  /** Total runs in every completed over, index = over number. */
  overRuns: number[];
}

/** Everything needed to bowl the next ball. Stored as JSONB on the match row. */
export interface MatchState {
  round: number;
  innings: 1 | 2;
  /** Over in progress or about to start, zero based. */
  over: number;
  /** Every delivery in this over, including wides and no-balls. Zero means it has not begun. */
  deliveriesInOver: number;
  legalInOver: number;
  runsInOver: number;
  strikerId: number;
  nonStrikerId: number;
  bowlerId: number;
  lastBowlerId: number | null;
  freeHit: boolean;
  target: number | null;
  current: InningsScore;
  first: InningsScore | null;
  previousResult: { round: number; text: string } | null;
}

/** One stored delivery. `seq` is assigned inside the database transaction. */
export interface BallRow {
  seq: number;
  round: number;
  innings: number;
  over: number;
  ball: number;
  isLegal: boolean;
  batterRuns: number;
  extras: number;
  extraType: ExtraType | null;
  wicketKind: WicketKind | null;
  outId: number | null;
  fielderId: number | null;
  batterId: number;
  nonStrikerId: number;
  bowlerId: number;
  length: string;
  shot: string;
  zone: string;
  /** Innings score immediately after this ball. */
  scoreRuns: number;
  scoreWickets: number;
  scoreLegalBalls: number;
  target: number | null;
  aiCommentary: string | null;
  bowledAt: Date;
}

export interface ApplyResult {
  state: MatchState;
  ball: Omit<BallRow, 'seq' | 'aiCommentary' | 'bowledAt'>;
  overEnded: { round: number; innings: number; over: number; runs: number } | null;
  inningsEnded: { round: number; innings: number; score: InningsScore } | null;
  gameEnded: { round: number; text: string } | null;
}
