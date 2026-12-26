# Architecture

## Overview

```mermaid
flowchart LR
  subgraph Fans
    B[React PWA]
  end
  subgraph Node["Node process (one or more)"]
    API[REST API]
    HUB[WebSocket hub<br/>last 1000 balls in memory]
    SIM[Simulator]
    M[Match service<br/>the only writer of balls]
    AI[AI workers<br/>and guardrails]
  end
  PG[(PostgreSQL)]
  R[(Redis Pub/Sub<br/>optional)]
  LLM[Gemini API]
  B -- HTTPS --> API
  B <-- /ws --> HUB
  SIM -- lease, then bowl --> M
  API -- admin simulate --> M
  M -- one transaction --> PG
  M -- after commit --> HUB
  M -. after broadcast .-> AI
  HUB <--> R
  HUB -- old cursors, gaps --> PG
  AI <--> LLM
  AI -- better line --> PG
```

All parts run in one process, which handled 10,000 connected fans in the load test below. They communicate only through the database and the event bus, so each can be split out later. Setting `SIMULATOR=off` already gives an instance that serves fans but never bowls.

| Part | Job |
|---|---|
| `cricket/engine.ts` | Pure scoring rules. No clock, database or network. |
| `services/matches.ts` | Writes balls. Nothing else may. |
| `services/simulator.ts` | Asks for a ball every 2.5 seconds, forever. |
| `realtime/hub.ts` | Sends each ball to each fan once, in order. |
| `realtime/bus.ts` | Carries events between instances. |
| `ai/*` | Commentary, questions, moderation, summaries, and the checks on all four. |

## The life of a ball

One transaction does all of this, or none of it:

1. Lock the match row (`SELECT ... FOR UPDATE`).
2. Check and renew the simulator lease.
3. Run the engine on the stored state.
4. Insert the ball with `seq = last_seq + 1`.
5. Save the new state and `last_seq`.
6. If the over ended, score its predictions. If the innings ended, store the scorecard.

Only after the commit is the ball broadcast. AI and push notifications start after the broadcast. So a fan never sees a ball that is not stored, and a slow AI or push service cannot delay one.

## Data model

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  matches ||--o{ balls : has
  matches ||--o{ predictions : has
  matches ||--o{ chat_messages : has
  matches ||--o{ innings_summaries : has
  matches ||--o| sim_leases : "bowled by"
  matches ||--o{ push_subscriptions : alerts
  matches { text id PK "demo" int last_seq jsonb state jsonb teams bool permanent }
  balls { text match_id PK int seq PK int round int innings int over_no int ball_no bool is_legal text extra_type text wicket_kind int score_runs text ai_commentary }
  predictions { int user_id int round int innings int over_no text bucket text status int points }
  innings_summaries { int round PK int innings PK jsonb scorecard jsonb highlights }
  sim_leases { text holder timestamptz expires_at }
```

- **`(match_id, seq)` is the primary key of `balls`.** A duplicate sequence number is impossible, and replay is one index range scan.
- **`round`** is the game number. The demo plays game after game under one match id, and `seq` never restarts. Predictions belong to a round, so "innings 1, over 0" can be predicted again in the next game.
- **`UNIQUE (match_id, round, innings, over_no, user_id)`** stops double predictions, even when ten requests arrive at once.
- **`matches.state`** holds the full scoring state. It is a cache of what the balls say; a test recounts the balls and compares.
- **Traffic.** Each ball reads only `live`, `last_seq` and the time of the last ball. The instance that bowled the last ball already has the full state in memory, and uses it only if its `seq` matches the locked row. The finished first innings has its own column, written once. This cut database traffic from about 16 GB to 2.2 GB a month, measured through a counting proxy.
- **Size.** A ball takes about 160 bytes with its index, measured on 144,000 rows. Players are stored as small numbers, and fallback commentary is worked out when read. That is about 200 MB from 26 December to 31 January, so every ball is kept.

## Reconnection: how a fan gets missed balls

The client remembers the `seq` of the last ball it showed. After any drop it connects to `/ws?matchId=demo&since=<that seq>`.

The server gives each socket a **cursor**, the last `seq` written to it. One rule covers everything: *a ball is sent only if its `seq` is `cursor + 1`.*

```mermaid
sequenceDiagram
  participant F as Fan
  participant H as Hub
  participant D as Postgres
  F->>H: connect, since=120 (newest is 127)
  H->>F: hello
  alt recent cursor
    H->>F: 121 to 127 from memory
  else older than 1000 balls
    H->>D: balls after 120, 500 at a time
    D->>H: rows
    H->>F: all of them, pausing if the socket is slow
  end
  Note over H: cursor equals newest, so mark live in the same tick
  H->>F: 128, 129, ... as they are bowled
```

A ball could be lost or repeated when a socket changes from replay to live. A ball bowled during replay is not pushed to that socket. The replay loop sees that the cursor is behind the newest ball and sends it too. Checking "am I caught up?" and switching to live happen in one JavaScript tick, so no ball can land between them. There is no buffer to merge and nothing to de-duplicate.

If a network blocks WebSockets, the client switches after two failed tries to `GET /balls?since=<seq>` every 2.5 seconds with the same cursor, and keeps trying the socket in the background.

A tab left in the background for two minutes closes its socket, and catches up the same way when it is opened again.

The client checks again. It ignores a `seq` it has seen, and if it ever sees a jump it reconnects from its cursor. It waits longer after each failure, with random jitter, so a restart does not bring everyone back in the same second.

## Simulator: one bowler, always

Every instance runs the loop. Each automatic ball first takes or renews a row in `sim_leases` that lasts 8 seconds, **inside the same transaction as the ball**. An instance that froze and woke up after losing its lease cannot write. If the holder dies, another takes over within 8 seconds. On a normal shutdown the lease is released, so a deploy leaves no gap.

I chose a lease row over a Postgres advisory lock because session locks do not work through transaction poolers, and over a Redis lock because the lock then lives in the same transaction as the write it protects.

Every query gives up after 5 seconds on the client side, because a network that goes silent sends no error. The dead connection is dropped and the next tick uses a new one. If the demo still has not moved for two minutes, the process exits and the host restarts it.

Ticks aim at fixed points in time, so a slow write does not make later balls drift.

## Predictions

An over locks on its first delivery, even a wide. Placing a prediction takes `FOR SHARE` on the match row, and bowling takes `FOR UPDATE`. The two wait for each other, so a prediction is either fully before the first ball or refused.

Scoring is in the same transaction as the last ball of the over. If an innings ends early, the unfinished over is scored on what was bowled, and overs that never started are marked void.

## AI: how invention is prevented

A prompt asks the model to behave. Code checks that it did.

| Feature | The model sees | Checks before anyone sees the text | If it fails |
|---|---|---|---|
| Commentary | One ball's own facts | Numbers and names must be in that ball. It cannot say six, four or out unless it was. No talk of records or averages. | Instant line from the ball data stays |
| Ask the Match | About 40 numbered facts built from the database | It must cite facts. Every number must appear in the **cited** facts, every name in the facts. | Rule based answer from the same data |
| Innings highlights | The finished scorecard | Exactly 3, with all numbers and names in the scorecard | Three template highlights stay |
| Moderation | The message, as data | Must return a clear yes or no | Local rules decide alone |

- **Unknown questions** get one fixed sentence: "I don't have enough information in this match's data to answer that." Both the model path and the rule path use it.
- **Who will win** comes from a fixed formula on runs needed, balls left and wickets left (`winEstimate` in `ai/facts.ts`). It is given to the model as a fact and always described as an estimate.
- **Prompt injection.** Questions and chat are passed as quoted data. A model that is talked into something still has to pass the checks.
- **Slow moderation.** Rules run first and always. The sender then waits up to 3 seconds for the AI on a first message, and 1 second on quick follow-ups, so that a slow AI cannot stretch five messages past the 10 second limit. If the AI is slower than that, the message goes out on the rules' word, and a late "no" deletes it for everyone.
- **What this does not catch:** a sentence that uses a right number for the wrong thing within a cited fact. For example, it could swap two bowlers' figures if it cited both.

**Never blocking.** Commentary is a background worker. One request covers up to 6 balls, because free AI plans limit requests per day. The app uses two Gemini Flash-Lite models. Each has a daily budget of 500 requests by default and is skipped for a time after an error, up to 1 hour if the provider asks for it. Commentary may use 75% of a budget; the rest is kept for people asking and chatting.

## What happens with 100,000 fans

The live link was checked with 50 fans on 26 December: 99% of balls arrived within 75 ms. Larger numbers were measured with `scripts/load.mjs`, with client and server sharing one 2 core machine:

| Fans on one process | Median delay | p99 delay | Data out |
|---|---|---|---|
| 1,000 | 10 ms | 19 ms | 0.7 MB/s |
| 5,000 | 35 ms | 72 ms | 4.5 MB/s |
| 10,000 | 79 ms | 173 ms | 9.3 MB/s |

Delay grows in line with fans, because one thread writes to every socket in turn.

**What breaks first: the send loop of a single process.** At 100,000 fans on one process, the last fan would get a ball about 1.7 seconds after the first, which breaks the one second rule. This is a projection from the table, not a measurement. The live link has less CPU than the test machine, so its limit is lower. It has not been tested above 50 fans.

**Then, in order:**

1. **Bandwidth.** About 2.3 KB per fan per ball is roughly 95 MB/s at 100,000. Most of that is the innings card (about 80% in a 25 second sample), which could be replaced by only the fields that changed.
2. **Reconnect storms.** If an instance dies, its fans return together. Recent balls come from memory and clients add jitter, and scoreboards too, so reconnecting needs no database query for the last 1,000 balls. The load falls on the CPU, which has to set up every encrypted connection again.
3. **Chat.** One message goes to everyone, so 50 messages a second is 5 million sends a second. Chat would need separate rooms, or several messages sent in one batch.
4. **AI quota.** Moderation and questions grow with fans. Commentary does not, since it is written once per ball.

**Postgres is not on that list.** It writes one ball every 2.5 seconds however many fans there are. Predictions are the exception: if every fan predicts between two overs, that is up to 100,000 inserts in one over (about 15 seconds). That would need a queue.

**The plan:** about 20 hub instances of 5,000 fans each behind a load balancer, joined by Redis Pub/Sub, with one simulator. The code already supports this: a test runs 50 fans across two instances. Pub/Sub can lose messages, so each hub watches for a jump in `seq` and fills it from Postgres, and asks Postgres itself if a live match goes quiet for 3.5 seconds.

## Trade-offs

| Choice | Instead of | Why | Cost |
|---|---|---|---|
| Plain `ws` | Socket.IO | The contract needs a raw WebSocket with JSON messages | Reconnecting and heartbeats are hand written |
| Postgres | MongoDB | Locks, unique constraints and one transaction give the correctness this needs | State is stored as JSONB, which SQL cannot check deeply |
| One process | Separate services | One free service, one address, no cross-origin setup | API load and socket load share a CPU |
| Site served by the server | Vercel | Same address for `/api` and `/ws`, as the tests expect | No CDN in front of static files |
| `since=0` gives the latest 1,000 | The full history | The history grows by 34,000 balls a day | Older balls need an explicit cursor. `since=1` returns everything from ball 2 |
| Leaderboard computed on read | Stored totals | Never out of step with the predictions | Slows down as predictions grow, and would then need a stored total |
| Token in local storage | Secure cookie | The contract asks for Bearer tokens | A script injection could read it, so the page has a strict content security policy |
| Rules plus AI moderation | AI only | Works when the AI is down | Rules can be too strict or miss new slang |

## Next steps

Send only changed fields after each ball, move static files to a CDN, split the hub from the API, and add a queue for predictions.
