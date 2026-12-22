# Trying the website chat locally (real Postgres, no production)

Everything below uses a throwaway Postgres in Docker on port 5433. **Never run these commands with the repo's normal
`.env`, which may point at the real database**: set the variables on the command line as shown, so a missed one fails
instead of falling back to the real database.

```powershell
# 1. Postgres
docker compose -f docker-compose.chat-local.yml up -d

# 2. Variables for this shell only
$env:DB_HOST='127.0.0.1'; $env:DB_PORT='5433'; $env:DB_USER='postgres'; $env:DB_PASSWORD='local-test-only'
$env:DB_NAME='tritorc_chat'; $env:DB_SSL='false'

# 3. Create the tables, then the first supervisor
npx knex migrate:latest
$env:CHAT_AGENT_PASSWORD='choose-a-local-password'; node scripts/chatCreateAgent.js "Local Supervisor" supervisor@tritorc.test supervisor

# 4. Start the backend with chat on (no AI key needed for the human-handoff parts)
$env:PORT='4200'; $env:JWT_SECRET='local-only-secret'; $env:CHAT_ENABLED='true'
node server.js
```

Then, in a second shell (the database variables are not needed there):

```powershell
# End-to-end check: visitor, agent, handoff, live delivery, private notes, reconnect catch-up (15 checks)
$env:CHAT_SMOKE_EMAIL='supervisor@tritorc.test'; $env:CHAT_SMOKE_PASSWORD='choose-a-local-password'
node scripts/chatSmoke.js http://127.0.0.1:4200

# Many visitors at once (default 200). Each gets its own forwarded address like real visitors.
node scripts/chatLoad.js http://127.0.0.1:4200 1000
```

Both scripts refuse a non-local address. The load test leaves its chats in the database, and the agent can hold only
a few chats at once, so clear them between runs:
`docker exec tritorc-chat-pg psql -U postgres -d tritorc_chat -c "truncate chat_sessions restart identity cascade"`.

To point the website widget and the agent portal at it: website `.env.local` `NEXT_PUBLIC_CHAT_ENABLED=true` and
`NEXT_PUBLIC_CHAT_API_URL=http://127.0.0.1:4200`; leads frontend `.env.local`
`NEXT_PUBLIC_CHAT_API_BASE_URL=http://127.0.0.1:4200`. Without an `ANTHROPIC_API_KEY` the assistant gives a
placeholder answer; asking for a person, the forms and the agent portal all work.

Stop and remove the database: `docker compose -f docker-compose.chat-local.yml down -v`.

## What was measured (local Postgres 16, 2026-12-22)

* Migrations: all 26 apply on an empty database; the four chat migrations roll back and re-apply cleanly.
* Smoke test: 15 of 15 pass; live deliveries take 20 to 40 ms.
* 1000 visitors with a live stream each: all open in under a second; the database peaked at 27 connections.
* Before the stream-open gate (`CHAT_STREAM_DB_CONCURRENCY`, default 10) the same burst of 300 exhausted the database's
  100 connections and only 173 streams opened. Set `DB_POOL_MAX` below the database's `max_connections` in production
  (a small RDS instance allows far fewer than 100), because the same database serves the rest of the website.
* Known gaps: the real assistant (needs the AI key), App Runner's own connection limits and time limits, and RDS.

## Trying the assistant's flow without an Anthropic key

Start the backend with `CHAT_SCRIPTED_BOT=yes` (ignored when `NODE_ENV=production`). A scripted stand-in for the model then
answers by keyword: "quote" / "price" / "buy" creates a qualified lead (or opens the form if the visitor's email is not known),
"person" connects a person, and "wrench", "torque", "leak", "problem" or "help" gives an answer followed by
"Has that resolved your question?". It is for trying the chat's flow only; the real model's judgement (when to ask, what
counts as qualified) needs a real key and `scripts/chatEval.js`.
