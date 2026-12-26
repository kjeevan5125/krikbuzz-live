# Krikbuzz Live

A real-time cricket match centre. Follow every ball, predict the next over, chat with other fans, and ask questions that are answered only from the stored scorecard.

**Live:** https://krikbuzz-live-z52z.onrender.com

The demo match (id `demo`) never stops. The server bowls a ball every 2.5 seconds, even when nobody has the site open.

## Test logins

| Role | Email | Password |
|---|---|---|
| Fan | `fan@krikbuzz.test` | `CricketFan#26` |
| Admin | `reviewer@krikbuzz.test` | `UmpireDesk#26` |

These two accounts exist for reviewers. The admin account can bowl extra balls, start or pause the exhibition match and delete chat messages. It cannot stop the demo or see anyone's password.

## Feature status

| | Requirement | Status | Where |
|---|---|---|---|
| M1 | Sign up, log in, scrypt hashes, JWT, fan and admin roles checked on the server | Done | `services/auth.ts` |
| M2 | Sequenced ball feed, scoreboard with legal overs, extras, wickets, run rate | Done | `cricket/engine.ts`, `services/matches.ts` |
| M3 | WebSocket fan-out, replay by `seq`, no gaps or repeats | Done | `realtime/hub.ts` |
| M4 | Over predictions, locking, 10 / 3 / 0 scoring, live leaderboard | Done | `services/predictions.ts` |
| M5 | Match chat, 5 messages per 10 seconds, abuse rejected with HTTP 422, late AI objections deleted | Done | `routes/api.ts`, `ai/moderation.ts` |
| M6a | AI commentary from ball data only, never blocking the feed | Done, see [limits](#known-limits) | `ai/commentary.ts` |
| M6b | Ask the Match, grounded, refuses what the data cannot answer | Done | `ai/ask.ts` |
| M7 | Mobile first, loading, empty and error states, keyboard and screen reader support | Done | `web/src` |
| G1 | Several instances with Redis Pub/Sub | Done, covered by a two instance test. The live link runs one instance | `realtime/bus.ts` |
| G2 | Innings summary with 3 highlights | Done | `ai/summary.ts` |
| Bonus | Wicket push notifications, installable PWA with offline scorecard, voice questions | Done | `services/push.ts`, `web/public/sw.js`, `components/Ask.tsx` |

## Stack

React 19, Vite and Tailwind on the front. Node 22, Express 5 and `ws` on the back, in TypeScript. PostgreSQL for storage. Redis is optional. Gemini, Groq or OpenRouter for AI. One Node process serves the site, the API, the WebSocket and the simulator.

## Run it locally

You need Node 20 or newer and Postgres.

```bash
git clone https://github.com/kjeevan5125/krikbuzz-live.git
cd krikbuzz-live
npm install
createdb krikbuzz              # or: docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=krikbuzz postgres:16
cp .env.example .env           # set DATABASE_URL, ADMIN_EMAIL and ADMIN_PASSWORD
npm run dev                    # site on http://localhost:5173, API on http://localhost:4000
```

Tables are created on the first start. No AI key is needed: the app runs on its fallbacks without one.

To run it as in production: `npm run build && node --env-file=.env server/dist/index.js`.

To run two instances with Redis: `docker compose up --build`, then open ports 4001 and 4002.

## Environment variables

`.env.example` explains every variable. The main ones:

| Name | Needed | Purpose |
|---|---|---|
| `DATABASE_URL` | Always | Postgres connection string |
| `JWT_SECRET` | In production | Signs login tokens |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | To have an admin | Account created on start |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` | Any one, for AI | Tried in turn; when all fail, fallbacks answer |
| `REDIS_URL` | For more than one instance | Pub/Sub and shared rate limits |

## API

Send `Authorization: Bearer <token>` where a login is needed. Errors look like `{ "error": { "code": "OVER_LOCKED", "message": "..." } }`.

| Endpoint | Login | Body | Returns |
|---|---|---|---|
| `GET /api/health` | | | `{ "status": "ok" }` |
| `POST /api/auth/signup` | | `{ email, password, name }` | 201 `{ token, user }` |
| `POST /api/auth/login` | | `{ email, password }` | `{ token, user }` |
| `GET /api/matches` | | | `{ matches }` with scores |
| `GET /api/matches/:id/balls?since=<seq>` | | | `{ balls, lastSeq, hasMore }`, ascending |
| `POST /api/matches/:id/predictions` | Fan | `{ innings, over, bucket }`, over counts from 0 | 201, or 409 when locked or repeated |
| `GET /api/matches/:id/leaderboard` | | `?scope=game` for the current game only | `{ leaderboard }` |
| `POST /api/matches/:id/chat` | Fan | `{ text }` | 201, 422 when rejected, 429 when too fast |
| `POST /api/matches/:id/ask` | | `{ question }` | `{ answer, source, facts }` |
| `POST /api/matches/:id/simulate` | Admin | `{}`, or `{ action: "ball" \| "start" \| "stop", balls }` | `{ balls, match }` |

The app also uses `GET /api/auth/me`, `GET /api/matches/:id`, `/summaries`, `GET /chat`, `GET /predictions`, `/push` and `GET /api/admin/overview`.

**WebSocket:** `/ws?matchId=demo&since=<seq>`. Every ball is `{ "type": "ball", "seq": 123, ... }`. Other types are `hello`, `state`, `commentary`, `chat`, `chat_deleted`, `over_end`, `summary` and `presence`; none of them carries a top level `seq`.

**What `since` means.** `since=N`, for any N of 1 or more, returns every ball after N, up to 5,000 per REST request. `hasMore` says whether to ask again. `since=0` means "I have nothing yet" and gets the latest 1,000 balls, because the demo adds about 34,000 a day. Leaving `since` out of the WebSocket address means live balls only.

## Tests

```bash
npm test                                     # needs Postgres on localhost:5432 (postgres / postgres)
TEST_REDIS_URL=redis://localhost:6379 npm test   # also runs the two instance test
npm run verify:live -- https://your-app      # contract check and 50 clients against a deployed link
node scripts/load.mjs ws://localhost:4000 5000 20   # delivery delay with 5,000 sockets for 20 seconds
node scripts/slow-balls.mjs https://your-app 50 60   # which balls were slow
```

78 tests cover scoring rules (including 300 simulated games recounted independently), the API contract, prediction races, replay with 15 fans dropping at random while 300 balls are bowled, a lost Pub/Sub message, simulator failover, a database link that goes silent, and AI answers that are wrong, slow or missing.

## Deployment

The live link runs on Render from `render.yaml`, with Postgres on Supabase.

1. Create a Supabase project in Singapore. Copy the **Session pooler** connection string.
2. In Render, choose New, then Blueprint, and pick this repository. Fill in the variables it asks for.
3. For your own copy, set the GitHub repository variable `LIVE_URL` to your address, so the keepalive workflow pings it.
4. Run `npm run verify:live -- <address>`.

Render's own free Postgres is not used because it is deleted 30 days after creation.

## Known limits

- **Not every ball gets an AI line.** The app is set to at most 500 requests a day per Gemini model, and the demo bowls about 34,000 balls a day. So up to six balls share one request, and only while someone is watching. Every ball first gets a line built from its own data. If an AI line passes the checks, it replaces that line and is labelled "AI commentary".
- **The demo teams and players are fictional.** There is no feed from real matches.
- **A free host can restart at any time.** Stored balls are safe and the match resumes from the next one, but no balls are bowled while the server is down.
- **Free hosting has monthly caps.** The simulator sends about 1.8 GB a month to the database out of Render's 5 GB, and one open match page uses about 3 MB an hour. Render's 750 free hours are shared by a whole workspace, and one always-on service needs 744 in a 31 day month, so nothing else free should run beside it.
- **Voice questions need Chrome, Edge or Safari.** The button is hidden elsewhere. On iPhone, wicket alerts need the app added to the Home Screen first.

## AI usage log

| What | How AI was used |
|---|---|
| Planning, code, tests and documentation | Written with Claude (Anthropic) working as a coding agent from the problem statement. Commits carry a `Co-Authored-By` line. |
| Checks | Claude ran the test suite, the browser journeys and the load test, and fixed what they found: a stale scorecard on offline reload, a wrong library import, first innings data being resent with every ball, and database traffic that would have used up the free plan. |
| Inside the product | Gemini and Groq models write commentary and innings highlights, answer questions and moderate chat, always behind the checks described in `ARCHITECTURE.md`. |

### What I did myself

- Chose the brief, and set up the GitHub repository, the Supabase database, the Gemini key and the Render deployment.
- Ran `verify-live.mjs` from my laptop against the live site after each update. Those runs exposed two problems that local tests had missed: a ball that took just over a second to arrive, and a chat limit that slow AI moderation let through. I reported the results, and Claude wrote the fixes.
- Moved the app to its own Render workspace, so its free hours are not shared with my other projects.
- Tested the live site on my phone, including wicket notifications.
