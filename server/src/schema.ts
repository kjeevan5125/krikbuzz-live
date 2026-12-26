/**
 * Applied on every boot; every statement is idempotent.
 * Row level security is switched on with no policies so that hosts which expose the
 * public schema over an automatic REST API (Supabase) cannot leak these tables.
 * The server connects as the table owner, which bypasses it.
 */
export const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS users (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text NOT NULL,
  name          text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users (lower(email));

CREATE TABLE IF NOT EXISTS matches (
  id            text PRIMARY KEY,
  title         text NOT NULL,
  venue         text NOT NULL,
  teams         jsonb NOT NULL,
  overs_limit   smallint NOT NULL,
  -- Permanent matches cannot be paused.
  permanent     boolean NOT NULL DEFAULT false,
  live          boolean NOT NULL DEFAULT false,
  last_seq      integer NOT NULL DEFAULT 0,
  last_ball_at  timestamptz,
  -- Scoring state after last_seq. The finished first innings has its own column so that it is
  -- written once per innings instead of once per ball.
  state         jsonb NOT NULL,
  first_innings jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balls (
  match_id          text NOT NULL REFERENCES matches(id),
  seq               integer NOT NULL,
  round             integer NOT NULL,
  bowled_at         timestamptz NOT NULL DEFAULT now(),
  innings           smallint NOT NULL,
  over_no           smallint NOT NULL,
  ball_no           smallint NOT NULL,
  batter_runs       smallint NOT NULL,
  extras            smallint NOT NULL,
  batter_id         smallint NOT NULL,
  non_striker_id    smallint NOT NULL,
  bowler_id         smallint NOT NULL,
  out_id            smallint,
  fielder_id        smallint,
  score_runs        smallint NOT NULL,
  score_wickets     smallint NOT NULL,
  score_legal_balls smallint NOT NULL,
  target            smallint,
  is_legal          boolean NOT NULL,
  extra_type        text CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
  wicket_kind       text CHECK (wicket_kind IN ('bowled', 'caught', 'lbw', 'runout', 'stumped')),
  length            text NOT NULL,
  shot              text NOT NULL,
  zone              text NOT NULL,
  -- Only AI lines are stored. The fallback line is derived from the row when it is read.
  ai_commentary     text,
  PRIMARY KEY (match_id, seq)
) WITH (fillfactor = 90);

CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id   text NOT NULL REFERENCES matches(id),
  round      integer NOT NULL,
  innings    smallint NOT NULL,
  scorecard  jsonb NOT NULL,
  result     text,
  highlights jsonb NOT NULL,
  source     text NOT NULL DEFAULT 'template' CHECK (source IN ('ai', 'template')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, round, innings)
);

CREATE TABLE IF NOT EXISTS predictions (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id    text NOT NULL REFERENCES matches(id),
  user_id     integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  round       integer NOT NULL,
  innings     smallint NOT NULL CHECK (innings IN (1, 2)),
  over_no     smallint NOT NULL CHECK (over_no >= 0),
  bucket      text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored', 'void')),
  actual_runs smallint,
  points      smallint NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT one_prediction_per_over UNIQUE (match_id, round, innings, over_no, user_id)
);
CREATE INDEX IF NOT EXISTS predictions_user ON predictions (user_id, match_id, id DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id   text NOT NULL REFERENCES matches(id),
  user_id    integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_recent ON chat_messages (match_id, id DESC);

-- Whoever holds an unexpired lease is the only worker allowed to bowl automatically.
CREATE TABLE IF NOT EXISTS sim_leases (
  match_id   text PRIMARY KEY REFERENCES matches(id),
  holder     text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint     text PRIMARY KEY,
  match_id     text NOT NULL REFERENCES matches(id),
  round        integer NOT NULL,
  subscription jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_settings (key text PRIMARY KEY, value jsonb NOT NULL);

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE balls ENABLE ROW LEVEL SECURITY;
ALTER TABLE innings_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE predictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sim_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_settings ENABLE ROW LEVEL SECURITY;
`;
