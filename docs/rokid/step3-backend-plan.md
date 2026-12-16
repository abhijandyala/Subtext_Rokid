# Step 3 plan: the backend on Railway "subtext"

Written December 4, 2026 (Step 3, card 01), from reading `speech-service/`, `notes-service/` and `glasses-app/src/main.ts`. No code was changed and no Railway command was run for this document. Key **names** only: values live in `speech-service/.env` and `notes-service/.env` and are never printed or committed.

**Target:** Railway project **subtext** (`5eeff2c5-139a-45ce-a301-df9eababe595`), environment **production**. **Never** the project "speaknow", which this folder's Railway CLI is still linked to until card 05.

## What runs where

| Piece | Today | After Step 3 | Talks to |
|---|---|---|---|
| **speech-service** | the laptop, `npm start` in `speech-service/` (port 8787) | **a Railway service in subtext**, public `https://…up.railway.app` | Deepgram (live speech-to-text), OpenAI (prep extraction and live matching) |
| **notes-service** | the laptop (`npm run dev`, port 8790) | decision 4: the laptop, or a second Railway service | Telegram (long-polling the bot), speech-service (`/prep` WebSocket and `/v0/voice-correction`) |
| **glasses-app** (phone web app, G2 and Rehearse mode) | the laptop's Vite dev server or a static build | unchanged; pointed at the Railway URLs | speech-service `/session`, notes-service `/relay` |
| **glasses-rokid** (AIUI agent) | Studio's simulator, later the glasses | Step 4 wires it to speech-service | speech-service `/session` over `wss://` through the phone |

### speech-service in detail

- **Start:** `npm start` = `tsx --env-file-if-exists=.env src/main.ts`. Options are `--port` (or the `PORT` env) and `--talk <fixture>` to preload a talk (`src/main.ts`).
- **One HTTP server and one WebSocket server on the same port** (`src/server.ts`).
  - **The WebSocket accepts any path** (`/session` and `/prep` are conventions, not routes: CONTRACT-NOTES.md, question 1).
  - JSON text frames go both ways; binary audio frames come in, each a 32-byte header plus 16 kHz mono PCM s16le (`glasses-app/src/contract/audio-frame.ts`).
  - The inbound message types are `talk_upsert`, `source_upsert`, `source_remove`, `correction_confirmed`, `session_start`, `capture_gap`, `capture_status`, `ui_feedback`, `teammate_note`, `teammate_note_withdrawn`, `teammate_handoff` and `session_end`.
- **HTTP routes:**
  - `GET /health`: `ok`, **the list of loaded talk ids**, the session count, the AI provider and the speech-to-text provider.
  - `GET /v0/talks/:id`: a talk's prepared outline.
  - `POST /v0/messages`: prep messages, which run model extraction.
  - `POST /v0/voice-correction`: transcribes a clip up to 3 MB with Deepgram.
- **State (`.state/`):** with `STATE_DIR` unset it's `.state` in the working directory; with `STATE_DIR=off`, everything stays in memory. It holds two things (`src/prep/talk-store.ts`):
  - `point-ids-<talk>.json`: stable point ids, so cues keep their identity across re-extraction and restarts.
  - `extractions/`: a cache of model extractions, keyed by content, so re-preparing the same deck doesn't spend OpenAI credit again.
  - It holds no audio and no transcripts. An ended session is dropped from memory after 10 minutes.
- **It loads three files from outside its folder at runtime:** `src/contract.ts` re-exports `../../glasses-app/src/contract/events`, `audio-frame` and `validate`. Those use only Node built-ins and each other. **So a Railway deploy must include the repository root (at least `glasses-app/src/contract/`), not just `speech-service/`.** Only `speech-service/`'s dependencies need installing. Card 04 settles the exact build and start commands.

### Environment variables (names only)

**speech-service** (all from `process.env`, loaded from `speech-service/.env` locally, set in Railway's Variables tab in production):

| Name | Required? | What it does |
|---|---|---|
| `PORT` | Railway sets it | Port to listen on (default 8787) |
| `DEEPGRAM_API_KEY` | **yes**, for live cues | Deepgram streaming speech-to-text. Without it the service runs with no transcriber |
| `OPENAI_API_KEY` | **yes**, for AI prep and matching | OpenAI. Without it (or the Anthropic keys) AI is off and heuristics are used |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | optional | Alternative AI provider |
| `AI_PROVIDER` | optional | Force `openai`, `anthropic` or `off` |
| `OPENAI_MODEL`, `OPENAI_MODEL_PREP`, `OPENAI_MODEL_LIVE`, `OPENAI_REASONING`, `CLAUDE_MODEL` | optional | Model overrides |
| `SEMANTIC` | optional | `off` disables live semantic matching (fewer model calls) |
| `DEEPGRAM_MODEL` | optional | Default `nova-3` |
| `DEEPGRAM_MIP_OPT_OUT` | optional | Default opts out of Deepgram's Model Improvement Program |
| `VAD_MIN_RMS`, `VAD_NOISE_RATIO` | optional | Pause-detection tuning |
| `STATE_DIR` | optional | Where `.state` goes; `off` keeps it in memory (decision 3) |
| **`SUBTEXT_TOKEN`** | **new in card 02** | Shared access token (decision 1). Abhi adds it in Railway |

**notes-service** (`src/config.ts`):

| Name | Required? | What it does |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | **yes** | The Telegram bot it long-polls |
| `NOTES_PREP_URL` | yes, to reach speech-service | Default `ws://localhost:8787/prep`; `off` disables it. Also used to derive the HTTP URL for `/v0/voice-correction` |
| `NOTES_PORT` | optional | Default 8790. On Railway this would have to follow `PORT` (card 09) |
| `NOTES_DB` | optional | SQLite file, default `data/bot-<id>.db`. **Needs a volume on Railway** |
| `NOTES_APP_TOKEN`, `NOTES_OWNER_TOKEN` | optional | Its own tokens: the phone app's relay token and the owner API token (`Authorization: Bearer`) |
| `NOTES_HOST`, `NOTES_CORS_ORIGINS`, `NOTES_EXPIRE_MIN`, `NOTES_POLL_TIMEOUT_S`, `NOTES_SEED_DEMO`, `NOTES_ENV_FILE`, `TELEGRAM_API_ROOT` | optional | Host, CORS, note expiry, polling, demo seeding, env file, Telegram API root |
| `NOTION_TOKEN`, `NOTION_PARENT_PAGE_ID`, `NOTION_API_ROOT` | optional | Notion export |

**glasses-app** (Vite build-time `import.meta.env`, or URL parameters):
- `VITE_GATEWAY_URL` (default `ws://localhost:8787/session`; the URL parameter `gateway` can override it).
- `VITE_NOTES_URL` (default `ws://localhost:8790/relay`) and `VITE_NOTES_TOKEN` (or the URL parameter `notes_token`).
- `VITE_TALK_ID` and `VITE_WEARER_ID`.

## What a public URL would expose today (no auth)

If speech-service went on a public Railway URL as it is, anyone who finds the address could:
1. **Spend our Deepgram credit:** open a WebSocket, send `session_start` and stream audio, for as long as they like. Every session opens a Deepgram stream.
2. **Spend our OpenAI credit:** `POST /v0/messages` or `talk_upsert` / `source_upsert` over the socket trigger model extraction on any text they send.
3. **Spend Deepgram on demand:** `POST /v0/voice-correction` transcribes up to 3 MB per request, with no rate limit.
4. **Read our talks:** `GET /health` lists every loaded talk id, and `GET /v0/talks/:id` returns its prepared outline (the student's pitch content). `talk-demo` is preloaded if `--talk` is used.
5. **Join a live session:** a `session_start` with an existing `session_id` re-attaches that session to the new socket ("Reconnect: same session, new socket"). Anyone who learns or guesses a session id could take over its cue stream.
6. **Exhaust the server:** there's no cap on connections or sessions, no idle timeout, and no maximum session length. The `ws` library's default maximum message size (100 MB) applies.

Railway URLs aren't secret (they're guessable, and they show up in logs and browser history), so the access token (decision 1) is needed **before** the first deploy.

## The exact Railway setup the later cards will do

All of this runs only after card 05 relinks the CLI and `railway status` shows **subtext / production**. Creating anything, or deploying, also waits for Abhi's explicit OK (card 06).

1. **Card 05, relink:** `railway link` to project `5eeff2c5-139a-45ce-a301-df9eababe595`, environment `production`; check with `railway status`. List the existing services and **variable names**. Today the project shows **3 variables**, from when they were added on December 4.
2. **Abhi adds the variables** in the Railway dashboard: `SUBTEXT_TOKEN` (a strong random value made on Abhi's own machine), and checks `DEEPGRAM_API_KEY` and `OPENAI_API_KEY`. Plus `STATE_DIR=/data` if decision 3 is the volume.
3. **Card 07, the `speech-service` service:**
   - Source: the repository root (because of the `glasses-app/src/contract` import). Uploaded with `railway up` from the repo root; tracked files only (git's ignore rules apply, so no `node_modules` or `.env`).
   - Build: install `speech-service`'s dependencies only.
   - Start: run `npm start` inside `speech-service/`.
   - Node: 22 or newer.
   - Healthcheck: `/health`.
   - Card 04 writes the exact commands and any `railway.json`.
4. **Volume** (decision 3): one volume mounted at `/data`, with `STATE_DIR=/data`.
5. **Public domain:** generate a `*.up.railway.app` domain. Glasses and phones use `wss://<domain>/session`.
6. **Card 08, remote check:**
   - `/health` answers over HTTPS.
   - A WebSocket without the token is refused.
   - With the token, a recorded talk streamed in real time gets cues back. Measure pause → cue.
7. **Card 09, notes-service:** per decision 4.
8. **Card 11, limits:** per decision 5, then a redeploy with OK.

Undo: a deploy can be rolled back in Railway's deployments list; a service, volume or domain can be deleted from its settings. Deleting a volume deletes its data.

## Decisions for Abhi

1. **Access token design.**
   - (a) **Recommended:** one shared secret, `SUBTEXT_TOKEN`.
     - Required on every WebSocket connection as `Authorization: Bearer <token>`, or `?token=<token>` for browsers, which can't set WebSocket headers.
     - Required on `/v0/*` (401 without it).
     - `/health` stays open but **stops listing talk ids** (it reports only ok, the counts and the providers).
     - Unset means today's behaviour, so local development keeps working.
     - Compared in constant time and never logged.
   - (b) A token per talk or per device, issued by notes-service. Safer, but more work than the hackathon needs.
2. **Small changes outside speech-service to send the token.**
   - (a) **Recommended: yes.**
     - glasses-app gets an optional `VITE_GATEWAY_TOKEN` (or `gateway_token` URL parameter), appended as `?token=` to its gateway URL.
     - notes-service gets an optional `NOTES_PREP_TOKEN`, sent on its `/prep` socket and on its `/v0/voice-correction` call.
     - With them unset, both behave exactly as today. The G2 app's behaviour doesn't change.
   - (b) No: keep those apps off the public backend, test only with the new remote-check tool and, in Step 4, the Rokid agent.
3. **State storage.**
   - (a) **Recommended: a Railway volume at `/data` with `STATE_DIR=/data`.**
     - Point ids and the extraction cache survive redeploys, so a re-deploy mid-week doesn't re-spend OpenAI credit on the same deck or shift cue identities.
     - Small cost; card 06 reads Railway's pricing page first.
   - (b) `STATE_DIR=off`: nothing on disk, simplest and free, but every redeploy or restart forgets point ids and re-extracts.
4. **notes-service.**
   - (a) **Recommended: a second Railway service in subtext**, so the demo and the judges' setup don't depend on the laptop being awake.
     - It needs its own volume for the SQLite database (`NOTES_DB` under `/data`).
     - `NOTES_PREP_URL` points at speech-service's private Railway address (or its `wss://` URL plus the token).
     - Abhi adds `TELEGRAM_BOT_TOKEN` there.
     - **Only one copy may poll the bot at a time.** Telegram allows a single `getUpdates` consumer, so the laptop's notes-service must not run with the same bot token while the Railway one is up.
   - (b) Keep it on the laptop, pointed at the Railway speech-service. Simplest now, but the laptop must stay on during demos.
5. **Limits before going public.** (a) **Recommended:** add these, each an environment variable with a safe default, in card 02 or 11:
   - **Maximum session length:** 30 minutes. A pitch is 3–10 minutes.
   - **Idle timeout:** close a socket that sends no audio and no messages for 2 minutes.
   - **Caps:** at most 5 live sessions and 20 open sockets at once.
   - **Message sizes:** at most 1 MB per WebSocket message, and the existing 3 MB for voice corrections.
   - **Rate limit:** at most 10 `/v0/voice-correction` calls a minute.
   - Plus spending alerts set by Abhi in the Railway, Deepgram and OpenAI dashboards (card 11).

   (b) Token only, no limits: less code, but one stuck client could still run Deepgram for hours.

## Decisions taken (Dec 4, 2026)

Abhi chose all five recommended options ("Yes, all recommended"):

1. **Token:** one shared `SUBTEXT_TOKEN`, as a Bearer header or `?token=`, required on every WebSocket and on `/v0/*`. `/health` stays open without talk ids. Unset keeps today's local behaviour. (Card 02.)
2. **Clients send it:** optional `VITE_GATEWAY_TOKEN` / `gateway_token` in glasses-app and `NOTES_PREP_TOKEN` in notes-service; unset, both behave as today, and the G2 app's behaviour doesn't change. (Card 03.)
3. **State:** a Railway volume at `/data` with `STATE_DIR=/data`, created only after card 06 checks the price and Abhi OKs it.
4. **notes-service:** a second Railway service in subtext with its own `/data` volume; Abhi adds `TELEGRAM_BOT_TOKEN`, and the laptop copy stays off while it runs. (Card 09.)
5. **Limits:** 30-minute sessions, 2-minute idle close, 5 sessions and 20 sockets at once, 1 MB per WebSocket message, 10 voice corrections a minute, each overridable by an environment variable; plus spending alerts Abhi sets in the Railway, Deepgram and OpenAI dashboards. (Card 02 for the server side, card 11 for the alerts.)

## Card 02 result (Dec 4, 2026)

- `speech-service/src/auth.ts`: the optional `SUBTEXT_TOKEN` (Bearer header or `?token=`), compared in constant time; refused WebSockets get HTTP 401, refused `/v0/*` calls get 401; `/health` stays open and drops the talk ids when a token is set; tokens never reach the log.
- `speech-service/src/limits.ts`: the decision-5 limits, on by default only when a token is set, each overridable by a `LIMIT_*` variable (0 = off). Two changes from the wording above:
  - **Idle** ends a *live session* that gets no audio for 2 minutes, rather than closing any quiet socket. notes-service's `/prep` socket and the phone app sitting at Ready are quiet for long stretches and shouldn't be cut off; what costs money is a session holding Deepgram open.
  - **Dead sockets** are instead found by a ping every 30 s.
- Found and fixed along the way: a WebSocket error (such as a message over the size limit) had no listener, which would have crashed the whole process.
- Tests: 85 (60 before), including `tests/auth.test.ts` and `tests/limits.test.ts`. `npm run typecheck` is clean.

## Card 03 result (Dec 4, 2026)

- glasses-app: optional `VITE_GATEWAY_TOKEN` (or `?gateway_token=`), appended to the gateway URL as `?token=` by `src/transport/gateway-url.ts`; the gateway client's "cannot reach" error hides it. Unset, the URL is unchanged. 4 new tests (279 total pass).
- notes-service: optional `NOTES_PREP_TOKEN`, sent as `Authorization: Bearer` on the `/prep` socket and on `/v0/voice-correction`. Unset, no header. 3 new tests (141 total pass).
- glasses-app's `npm run typecheck` still reports two unused variables in `tools/lens-probe/glyph-atlas.ts` and `pair-table.ts`. They were there before this card (same errors with the change stashed) and aren't touched here.
- **Local check** with a throwaway token in the shell (deleted afterwards), the fake Telegram, and notes-service on a scratch database (its real `.env` not loaded):
  - `/health` answered `{"ok":true,"sessions":0,"ai":"off","stt":"none","auth":"token"}`, with no talk ids.
  - `/v0/talks/talk-demo`: 401 without the token, 200 with the Bearer header.
  - WebSocket `/session`: refused with 401 and the "missing or wrong token" body without a token and with a wrong one; opened with the Bearer header and with `?token=`.
  - notes-service connected its `/prep` socket with `NOTES_PREP_TOKEN` and exchanged prep.
  - The phone app in Rehearse mode (plain browser tab, built with `VITE_GATEWAY_TOKEN`) connected and, with `?autostart=1`, started a live session in speech-service. The browser pane blocks the microphone, so no audio went through.
  - The token didn't appear in any of the four logs; speech-service showed it as `token=***`.

## Card 04 result: speech-service is deployable (Dec 4, 2026)

**What changed** (behaviour unchanged locally):
- `speech-service/package.json`: `"engines": { "node": ">=22.12.0" }`. That's the floor: `openai` needs 22, `--env-file-if-exists` (in `npm start`) 22.9, and vitest 22.12. `tsx` moved from dev to runtime dependencies, because `npm start` runs it.
- `speech-service/package-lock.json`: regenerated with npm 10, adding `@emnapi/core` and `@emnapi/runtime` (rolldown's optional peers, via vitest). No version changed.
  - Without them, npm 10's `npm ci` (Node 22's npm) refuses the lockfile ("Missing: @emnapi/core@2.0.0-beta.2 from lock file"), so a Railway build on Node 22 would have failed.
  - npm 11, the Mac's, accepts either. `tests/deploy.test.ts` guards it.
- `src/main.ts` / `src/server.ts`:
  - optional `HOST` (default unchanged: Node listens on `::`, every IPv4 and IPv6 address);
  - SIGTERM/SIGINT log "shutting down", close every socket and the port, exit 0, with a 5 s fallback exit;
  - a listen error now rejects instead of hanging.
- `speech-service/railway.json`: the smallest config-as-code file. It isn't at the repo root, so a later notes-service service in the same repo doesn't pick it up.
- 8 new tests in `tests/deploy.test.ts` (93 total). `npm run typecheck` is clean.

**Clean-copy check** (outside the repo, no `.env`; tracked files of `speech-service/`, `glasses-app/src/contract/` and the root `package.json`):
- **Mac, Node 25.2.1 / npm 11:** `npm ci --prefix speech-service`, then `PORT=18787 STATE_DIR=<absolute path> npm start --prefix speech-service`.
  - `/health` answered on `127.0.0.1` and `[::1]`.
  - `POST /v0/messages` with the demo talk wrote `point-ids-talk-demo.json` into the absolute state folder.
  - SIGTERM: "SIGTERM: shutting down", and the process exited.
- **Linux, Node 22.23.2 / npm 10.9.8** (the `node:22` image already on this Mac), with Railpack's runtime variables `NODE_ENV=production`, `NPM_CONFIG_PRODUCTION=false`, `CI=true`:
  - `npm ci` failed with the old lockfile (above) and passed with the new one.
  - `npm start` with `PORT=8080 STATE_DIR=/data` (a mounted volume) listened on `[::]:8080`, answered `/health` from the Mac over IPv4, and wrote `point-ids-talk-demo.json` to `/data`.
  - `docker stop` (SIGTERM): exit code 0 in under a second.

**Railway service settings for card 07** (nothing created yet). Sources: [Monorepo](https://docs.railway.com/deployments/monorepo), [Config as code](https://docs.railway.com/config-as-code) and its [reference](https://docs.railway.com/config-as-code/reference), [Railpack Node](https://railpack.com/languages/node), [Private networking library configuration](https://docs.railway.com/networking/private-networking/library-configuration), all read on Dec 4, 2026.

| Setting | Value | Why |
|---|---|---|
| Project / environment | `subtext` (5eeff2c5-139a-45ce-a301-df9eababe595) / `production` | Never `speaknow` |
| Service name | `speech-service` | |
| Source | GitHub `abhijandyala/Subtext_Heads_Up_Hackathon`, branch `abhijandyala` (or `railway up` from the repo root; card 06 decides) | |
| Root directory | **empty** (repo root) | `src/contract.ts` imports `../../glasses-app/src/contract/*` at run time. Railway's monorepo page: with a root directory set, "Railway will only pull down files from that directory". |
| Config file path (Settings → Config-as-code) | `/speech-service/railway.json` | "The Railway Config File does not follow the Root Directory path"; a custom file is set "on the service settings page" with its absolute path |
| Builder | Railpack (`railway.json`) | Railway's default; it detects Node from the root `package.json` |
| Build command | `npm ci --prefix speech-service` (`railway.json`) | Installs speech-service's own lockfile. Railpack keeps dev dependencies unless `RAILPACK_PRUNE_DEPS` is set; tsx is a runtime dependency anyway. |
| Start command | `npm start --prefix speech-service` (`railway.json`) | Runs `tsx src/main.ts` in `speech-service/`. npm passes SIGTERM on (checked in Docker). |
| Watch paths | `/speech-service/**`, `/glasses-app/src/contract/**` (`railway.json`) | Changes elsewhere (evidence, glasses-rokid…) don't redeploy it |
| Healthcheck | `/health`, 60 s timeout (`railway.json`) | Open without a token; 200 when up |
| Restart policy | on failure, 5 retries (`railway.json`) | |
| Variable `RAILPACK_NODE_VERSION` | `22` | Not a secret. Railpack reads it before `engines`. The root `package.json` says `>=22`, which would leave the major open; 22 is the version tested above (Node 22 is in LTS until April 2027). |
| Variable `SUBTEXT_TOKEN` | **Abhi types it** (`openssl rand -hex 32`) | Turns on the token and the limits |
| Variables `DEEPGRAM_API_KEY`, `OPENAI_API_KEY` | **Abhi types them** | Without them the service runs degraded (no transcription, no AI) |
| Variable `STATE_DIR` | `/data` | With the volume below |
| Volume | mounted at `/data` (card 06 checks the price, card 07 creates it only after Abhi's OK) | Decision 3 |
| `PORT` | not set; Railway provides it | The service reads `PORT` |
| `HOST` | not set | The default already listens on IPv4 and IPv6, which Railway's private networking needs |
| Public domain | generate a `*.up.railway.app` domain after the first deploy (card 07, with OK) | |

## Card 05 result: the CLI points at subtext (Dec 4, 2026)

- **Before:** the repo folder had no Railway link of its own. It inherited the link on the home folder (`/Users/abhijandyala` → speaknow). That home link is untouched, so **outside this repo the CLI still points at speaknow**.
- **Relink:** `railway link --project 5eeff2c5-139a-45ce-a301-df9eababe595 --environment production` (non-interactive). `railway status`, at the repo root and in `speech-service/`, now says: Project **subtext** (5eeff2c5-139a-45ce-a301-df9eababe595), Environment **production** (44d00309-0175-4f0e-9cec-e2a710a84a4f), no linked service.
- **What's in subtext** (names only):
  - Services: none. Volumes: none. Environments: `production`.
  - Shared variables (production), read from `railway environment config --json` filtered to names: `DEEPGRAM_API_KEY`, `OPENAI_API_KEY`, `TELEGRAM_BOT_TOKEN`.
  - `railway variable list` can't list anything until a service exists ("Project has no services").
- Shared variables don't reach a service on their own: per Railway's [Variables](https://docs.railway.com/variables) page, a service gets one when it is shared with it, or through a reference variable `${{ shared.NAME }}`. Card 07 adds the references, which are names, not values.

### What Abhi adds in the dashboard (Project Settings → Shared Variables → production)

| Variable | Status | How |
|---|---|---|
| `SUBTEXT_TOKEN` | **missing: add it** | Generate it on your Mac (see below) and paste it as the value. Sealing it is optional: sealed values never show in the UI or the API. |
| `DEEPGRAM_API_KEY` | already there | — |
| `OPENAI_API_KEY` | already there | — |
| `TELEGRAM_BOT_TOKEN` | already there | Only used if notes-service moves to Railway (card 09). Only one copy may poll a bot, so the laptop's notes-service must not run with the same bot while Railway's does. |

Generating `SUBTEXT_TOKEN` without anyone seeing it, in your own Terminal:

```bash
openssl rand -hex 32 > ~/.subtext-token && chmod 600 ~/.subtext-token && pbcopy < ~/.subtext-token
```

That makes 64 random hex characters (256 bits), keeps a copy only your user can read in `~/.subtext-token` (outside the repo, so it can't be committed), and copies it to the clipboard for pasting into Railway. Later cards (the remote check, the phone app and the Rokid agent) read it from that file without printing it.

### Set in card 07 with your OK (none of these is a secret)

- **On the speech-service service:**
  - `DEEPGRAM_API_KEY=${{ shared.DEEPGRAM_API_KEY }}`
  - `OPENAI_API_KEY=${{ shared.OPENAI_API_KEY }}`
  - `SUBTEXT_TOKEN=${{ shared.SUBTEXT_TOKEN }}`
  - `RAILPACK_NODE_VERSION=22`
  - `STATE_DIR=/data` (with the volume)
  - Probably `PORT=8080`, so notes-service can reach it at a fixed private address. Card 06 decides.
- **On notes-service, if card 09 goes ahead:**
  - `TELEGRAM_BOT_TOKEN=${{ shared.TELEGRAM_BOT_TOKEN }}`
  - `NOTES_PREP_URL=ws://speech-service.railway.internal:8080/prep`
  - `NOTES_PREP_TOKEN=${{ shared.SUBTEXT_TOKEN }}`
  - `NOTES_DB=/data/notes.db`
  - `NOTES_HOST=::` and `NOTES_PORT=${{ PORT }}`. notes-service listens on `127.0.0.1` by default, which Railway can't reach.
  - `NOTES_CORS_ORIGINS`: the phone app's origin.
  - `NOTES_APP_TOKEN` and `NOTES_OWNER_TOKEN`, if pinned. Those two are secrets for you to generate the same way.
- **Optional and left at their defaults:** `AI_PROVIDER`, the `OPENAI_MODEL_*` overrides, `SEMANTIC`, `DEEPGRAM_MODEL`, `DEEPGRAM_MIP_OPT_OUT` (opted out by default), `VAD_*`, the `LIMIT_*` limits (public defaults apply because a token is set), and `ANTHROPIC_API_KEY` (not needed with OpenAI).

## Card 06: the deploy plan for Abhi's OK (Dec 4, 2026)

**Checks first:**
- `railway status` says Project **subtext**, Environment **production**.
- Shared variables in production, by name: `DEEPGRAM_API_KEY`, `OPENAI_API_KEY`, `TELEGRAM_BOT_TOKEN`. **`SUBTEXT_TOKEN` isn't there yet.** `~/.subtext-token` exists (65 bytes, mode 600; not read), so it was generated but not saved in Railway. Railway stages dashboard changes until you press **Deploy** on the canvas, so it may be waiting there.
- Card 07 stops at its first step if `SUBTEXT_TOKEN` is still missing: without it, the public service would run with no lock.

### What card 07 will do, in order

Each step starts with `railway status` showing subtext. Every command names `--service speech-service` (and `up` also `--environment production`), so nothing depends on a default.

1. **Create one empty service named `speech-service`** in subtext/production, with no source yet so nothing builds early. It gets these variables (names; none holds a secret, and the three keys are references to the shared variables you typed):
   - `DEEPGRAM_API_KEY=${{ shared.DEEPGRAM_API_KEY }}`
   - `OPENAI_API_KEY=${{ shared.OPENAI_API_KEY }}`
   - `SUBTEXT_TOKEN=${{ shared.SUBTEXT_TOKEN }}`
   - `RAILPACK_NODE_VERSION=22`
   - `STATE_DIR=/data`
   - `PORT=8080`. A fixed port, so the domain and a later notes-service know where it is.

   Command: `railway add --service speech-service --variables …` (one `--variables` per pair).
   **Undo:** `railway service delete --service speech-service`, which also removes its deployments and domain.
2. **Add one volume mounted at `/data`** on speech-service. It holds point ids and the AI extraction cache (decision 3).
   Command: `railway volume add --service speech-service --mount-path /data`.
   **Undo:** `railway volume delete --volume <name>`. This deletes what's on it; nothing there is irreplaceable, because it gets rebuilt on the next prep.
3. **Deploy by uploading a prepared folder, not the whole repo.**
   - Card 07 builds a folder in the scratchpad from the committed files that the service needs: `git archive HEAD package.json speech-service glasses-app/src/contract`, about 0.5 MB. It copies `speech-service/railway.json` to the folder's top level, where Railway reads it without any dashboard setting.
   - From the repo (linked to subtext) it runs: `railway up <folder> --path-as-root --service speech-service --environment production --ci`.
   - Railway builds it with Railpack on Node 22:
     - **root directory**: the uploaded folder's top level, which is the repo's layout;
     - **build**: `npm ci --prefix speech-service`;
     - **start command**: `npm start --prefix speech-service`;
     - **health check**: `/health`, which must answer within 60 s;
     - **restart**: on failure, 5 retries.
   - No `.env` is uploaded. It isn't committed, and `git archive` only takes committed files.
   - Why not GitHub: connecting the repo would redeploy on every push to `abhijandyala`, including mid-demo. `railway up` deploys only when a card does it.
   - **Undo:** `railway down --service speech-service` removes the latest deployment; redeploying the previous one is a click in the dashboard's Deployments list.
4. **Generate a public domain**: `railway domain --service speech-service --port 8080` creates `https://speech-service-<something>.up.railway.app`, which serves `wss://…/session` and `wss://…/prep`.
   **Undo:** `railway domain delete --service speech-service <domain>`.
5. **First look:** `GET https://<domain>/health` should answer `{"ok":true,…,"auth":"token"}`. Card 08 does the full remote check over wss.

Not in card 07: notes-service (card 09), GitHub auto-deploys, custom domains, and any billing change.

### Expected cost and plan limits

Source: [railway.com/pricing](https://railway.com/pricing), read Dec 4, 2026.
- **Plan:** the workspace has 27 projects, and Free allows 1, so it's on **Hobby** ($5 minimum, with "$5 of monthly usage credits"; after that, "you'll only be charged for extra resource usage") or Pro. The CLI doesn't show which; the dashboard's billing page does.
- **Prices:** memory $0.00000386 per GB-second, CPU $0.00000772 per vCPU-second, volumes $0.00000006 per GB-second, egress $0.05 per GB.
- **Measured locally:** speech-service idles at about 95 MB and 0 % CPU; with npm and the tsx launcher, call it 0.2 GB.
- **Estimate:**

  | Item | Per month |
  |---|---|
  | Memory, 0.2 GB × 2,592,000 s | about $2.00 |
  | CPU while pitches run | cents |
  | Volume (a few MB) | under $0.01 |
  | Egress (cue messages are tiny) | under $0.01 |
  | **Total** | **about $2–3**, about $1 through Dec 17 |

- **Who pays:** the $5 Hobby credit is for the whole workspace. If your other projects' running services already use it, these $2–3 are billed to the card on file. Check Workspace → Usage. The pricing page lists "Hard and soft limits" if you want a cap; that's your call in the dashboard, and I won't change billing.
- **Hobby limits that matter here:**
  - always-on compute, so no sleeping between rehearsals (Free sleeps when idle);
  - up to 5 GB volume storage and 10 volumes per project;
  - 50 services per project;
  - 4 service domains;
  - 40-minute build timeout;
  - 7-day log history.
- **Not Railway:** Deepgram (live speech-to-text, per minute of audio) and OpenAI (prep and live matching) bill separately on their own dashboards. The limits from card 02 cap how long and how many sessions can run.

## Card 07 result: speech-service is live on Railway (Dec 4, 2026)

Abhi saved and applied `SUBTEXT_TOKEN` in subtext's shared variables (production), then said "Saved, deploy now" under the earlier OK for all four steps. Every Railway command was preceded by `railway status` showing **subtext**.

**Public address: `https://speech-service-production-7a254c33.up.railway.app`**
- Live sessions: `wss://speech-service-production-7a254c33.up.railway.app/session`
- Prep: `wss://speech-service-production-7a254c33.up.railway.app/prep`
- HTTP: `https://speech-service-production-7a254c33.up.railway.app/v0/...`

The token is never in this file; clients read it from `~/.subtext-token` or a git-ignored config.

**What exists in subtext/production now** (IDs, not secrets):
- Service `speech-service` (ae6a0940-4222-499b-a2a6-cc0ff36a9eb0). Its variables are `DEEPGRAM_API_KEY`, `OPENAI_API_KEY` and `SUBTEXT_TOKEN`, each a `${{ shared.… }}` reference, plus `RAILPACK_NODE_VERSION=22`, `STATE_DIR=/data` and `PORT=8080`.
- Volume `speech-service-volume` (09022a59-6d35-4e13-a25d-4946c54f0033) mounted at `/data`. Railway reports a 50,000 MB maximum (which suggests the Pro plan rather than Hobby's 5 GB) and 0 MB used; it's billed by what's used.
- Domain `speech-service-production-7a254c33.up.railway.app` → port 8080.
- Running deployment 52fa7e0d-4cef-4cda-8f00-323641b539a0 (SUCCESS), built from commit c027bef.

**First look (from this Mac):**
- `GET /health` → 200 `{"ok":true,"sessions":0,"ai":"openai (gpt-5.5 prep, gpt-5.4-mini live)","stt":"deepgram","auth":"token"}`, with no talk ids.
- `GET /v0/talks/talk-demo` with no token → 401.
- A WebSocket upgrade on `/session` with no token → 401; with a wrong Bearer token → 401. Curl must use `--http1.1`: over HTTP/2 the upgrade can't happen and the server answers the plain GET with 404.
- Startup log: `auth: token required on WebSockets and /v0; limits: session 30 min, idle 120 s, 5 sessions, 20 sockets, 1 MB messages, 10 voice/min, ping 30 s`. There was no short-token warning.

**What went wrong on the way, and the fixes (both committed with tests in `tests/deploy.test.ts`):**
1. **First build:** `Railpack failed to prepare the build`, with `No start command detected`. Railpack reads the uploaded folder's top-level `package.json` (the repo root's, which has no `start`) and didn't get `railway.json`'s `startCommand`. **Fix (e164458):** `speech-service/railpack.json` with `deploy.startCommand: "npm start --prefix speech-service"`, copied to the folder's top level like `railway.json`.
2. **Second build** succeeded, but the container crash-looped with `sh: 1: tsx: not found`: only the root `npm install` ran. **Railway ignored `railway.json` entirely**: the deployment's `fileServiceManifest` is `{}`, and `serviceManifest` has `buildCommand`, `startCommand` and `healthcheckPath` all null. **Fix (c027bef):** `railpack.json` `steps.build.commands: ["...", "npm ci --prefix speech-service"]`. The `"..."` keeps Railpack's generated build commands, including the source copy.
3. **The health check and restart policy from `railway.json` are therefore not applied.** `railway environment edit --service-config speech-service deploy.healthcheckPath /health` answered "No changes to apply", by name or by ID, so they're unset. Railway's defaults apply: restart on failure, up to 10 retries. A health check only matters for zero-downtime swaps between deploys. To add it: dashboard → speech-service → Settings → Deploy → Healthcheck Path `/health`.
4. **CLI quirk:** `railway volume --service speech-service add …` panicked (`Option::unwrap()` on `None`, volume.rs:836) and created nothing. Passing the service and environment IDs worked: `railway volume --service <service-id> --environment <env-id> add --mount-path /data --json`.

**How to redeploy** (only with Abhi's OK), from the repo root linked to subtext:

```bash
D=$(mktemp -d) && git archive HEAD package.json speech-service glasses-app/src/contract | tar -x -C "$D" && cp "$D/speech-service/railway.json" "$D/speech-service/railpack.json" "$D/" && railway up "$D" --path-as-root --service speech-service --environment production --ci
```

**Cost so far:** a few minutes of build time and one small running service, so cents. The estimate stays about $2–3 a month (card 06). The two failed deploys cost nothing beyond build minutes.

## Card 08: remote check tool (Dec 4, 2026)

`speech-service/tools/remote-check.ts` (`npm run remote-check`), with its pure parts in `tools/remote-check-lib.ts` (3 tests in `tests/remote-check.test.ts`; 96 tests in all) and the outline that goes with the recording in `fixtures/subtext-pitch.json`.

Run it against the deployed service once card 07 has run:

```bash
cd speech-service
SUBTEXT_TOKEN_FILE=~/.subtext-token npm run remote-check -- <speech-service-….up.railway.app>
```

What it does:
1. `GET /health`: expects 200, `auth: "token"`, and no talk ids.
2. A WebSocket with no token, and one with a wrong token: both must be refused with 401.
3. `POST /v0/messages?wait=model` with `fixtures/subtext-pitch.json`, the six-slide Subtext outline. Slide 5, "The ask", is never said in the recording.
4. Opens `wss://…/session` with `Authorization: Bearer`, sends `session_start` for `talk-remote-check`, then streams `glasses-app/tools/rehearse-run-out/talk.wav` (59.1 s, 48 kHz mono, made with macOS `say`, with pauses of 0.9–8 s) in real time. That's 100 ms frames of 16 kHz mono PCM s16le, each with the contract's 32-byte header (`glasses-app/src/contract/audio-frame.ts`). Each frame is sent when its last sample would have been captured.
5. Prints every cue, update, clear, pause and status with its time on the audio clock, sends `session_end`, and waits for `session_review`.
6. Reports, for each cue shown at a pause, how long after the pause began (1 s of silence, `pause_start.at_ms`) and after the speaker went quiet (`at_ms − 1000`) it reached the laptop. The service sends a cue at the moment of the pause, just before `pause_start` and without a `pause_id`, so the two are paired when they arrive within 250 ms of each other.

The token comes from `SUBTEXT_TOKEN` or `SUBTEXT_TOKEN_FILE` and is never printed: any error text has it replaced with `***`.

**Local dry run** (Dec 4, 2026; speech-service on this laptop with a throwaway token and **no keys**, so no Deepgram or OpenAI credit was spent): all checks passed.
- `/health` answered 200 with `auth: "token"` and no talk ids. A WebSocket with no token, and one with a wrong token, were both refused with 401. One with the token opened.
- Without speech-to-text, only outline-order and timing cues fire:
  - "NEXT · SLIDE 1 · Intro…" at 3.20 s;
  - "TIME · 80 s left · move to how it works" at 33.9 s;
  - its update to "60 s left" at 52.0 s.
- Then the session review arrived after End.
- **Cue after the pause began: median 22 ms (2–62 ms, n=3). After the speaker went quiet: median 1022 ms (1002–1062 ms).** That's the 1 s pause rule plus processing, with no network. It's the baseline for the Railway run.
- The throwaway token didn't appear in either log.

**Railway run** (Dec 4, 2026, evening; one run, against `speech-service-production-7a254c33.up.railway.app` over wss from this Mac): **all checks passed.**
- **Refusals:** `/health` answered 200 with `auth: "token"`, `ai: openai (gpt-5.5 prep, gpt-5.4-mini live)`, `stt: deepgram`, and no talk ids. A WebSocket with no token and one with a wrong token both got 401.
- **Outline:** `POST /v0/messages?wait=model` with the 6-slide fixture answered 200 with 6 sections and 7 points, after **9.3 s** (the gpt-5.5 extraction).
- **Live session:** 59.1 s of `talk.wav` streamed in real time as 100 ms frames.
  - Deepgram transcripts came back about every second.
  - Service status stayed `ok` the whole time.
  - 7 pauses were detected.
  - 5 cues came back:
    - 3.23 s: NEXT · SLIDE 1 · Intro · presentation companion
    - 9.43 s: SKIPPED · SLIDE 3 · How it works · skipped cue
    - 16.82 s: SKIPPED · SLIDE 3 · How it works · cue disappears
    - 20.68 s: SKIPPED · SLIDE 4 · Team pitch · partner reminder
    - 33.92 s: NEXT · SLIDE 6 · After the talk · talk summary
  - Each earlier cue was cleared as spoken or superseded.
  - The session review arrived 0.1 s after End.
- **Cue after the pause began: median 63 ms (28–125 ms, n=4). After the speaker went quiet: median 1063 ms (1028–1125 ms).** Against the local baseline (median 22 ms), the network and live AI add about 40 ms at the median and about 60 ms at worst. That's still about one second after the speaker stops, which is set by the 1 s pause rule.
- The 9.43 s cue came about 0.4 s *before* its pause (pz-2 at 9.80 s). It was triggered by the transcript (a skipped point) rather than by the silence, so it has no pause delay and isn't in the n=4.
- **Not tested here:** the phone's or glasses' network (this was the laptop's Wi-Fi), and the Rokid phone relay with Wi-Fi off. Both come in Step 4 or 5 on the device.
- **Credit spent:** about 1 minute of Deepgram streaming, one gpt-5.5 extraction and a minute of gpt-5.4-mini matching, all cents. The token did not appear in the output.

## Card 09: notes-service on Railway, the plan for Abhi's OK (Dec 4, 2026)

Card 01 decision 4 chose **a second Railway service**. The card 06 OK named only speech-service's four steps, so this card needs its own OK, and it also needs speech-service deployed first (card 07 is on hold until `SUBTEXT_TOKEN` is saved). Nothing was created. `railway status` says subtext/production, with no services.

**What notes-service needs** (checked, no code change):
- It imports nothing from outside `notes-service/`, so unlike speech-service it can build with its **root directory** set to `/notes-service`.
- It has no `start` script; its run command is `npm run dev` (`tsx --disable-warning=ExperimentalWarning src/main.ts`). tsx is a dev dependency, which Railpack keeps (it prunes only with `RAILPACK_PRUNE_DEPS`).
- `engines: node >=24` (it uses `node:sqlite`), so Railway needs `RAILPACK_NODE_VERSION=24`. Node 24 ships npm 11, the same as the Mac, so its lockfile is fine.
- It listens on `NOTES_HOST` (default `127.0.0.1`, which Railway can't reach) and `NOTES_PORT` (default 8790). It doesn't read `PORT`.
- Without `NOTES_OWNER_TOKEN` it makes one and keeps it in its database. On Railway that would be stuck on the server, and the phone setup link needs it, so Abhi sets it.
- It reaches speech-service through `NOTES_PREP_URL` (the `/prep` socket, and `/v0/voice-correction` derived from it) and sends `NOTES_PREP_TOKEN` (card 03).

**Private address:** Railway's [How Private Networking Works](https://docs.railway.com/networking/private-networking/how-it-works), read Dec 4, 2026, says:
- "Every service in a project and environment gets an internal DNS name under the railway.internal domain", following "<service-name>.railway.internal".
- In new environments it resolves to IPv4 and IPv6.
- Internally, use plain `http://` (here `ws://`), because traffic "is already encrypted via Wireguard" and "never leaves Railway's infrastructure".

So: `NOTES_PREP_URL=ws://speech-service.railway.internal:8080/prep`. That's why speech-service gets `PORT=8080` in card 07; speech-service listens on `::`, so both address families work.

### What Abhi adds first (dashboard, Project Settings → Shared Variables → production)

| Variable | Status | How |
|---|---|---|
| `SUBTEXT_TOKEN` | still missing (card 07 waits on it too) | `openssl rand -hex 32 > ~/.subtext-token && chmod 600 ~/.subtext-token && pbcopy < ~/.subtext-token` |
| `NOTES_OWNER_TOKEN` | **new: add it** | `openssl rand -hex 24 > ~/.subtext-notes-owner && chmod 600 ~/.subtext-notes-owner && pbcopy < ~/.subtext-notes-owner`. The phone setup link is built from this file later; it's never printed. |
| `TELEGRAM_BOT_TOKEN` | already there | **Make sure it's the bot you want on Railway** (dev or demo). While Railway's copy runs, no laptop notes-service may run with the same bot (one `getUpdates` poller per bot). |

### What card 09 will do after the OK (and after speech-service is up)

Each step is preceded by `railway status` showing subtext.
1. **Create the service `notes-service`** with these variables (names; the three secrets are references to shared variables Abhi typed):
   - `TELEGRAM_BOT_TOKEN=${{ shared.TELEGRAM_BOT_TOKEN }}`
   - `NOTES_OWNER_TOKEN=${{ shared.NOTES_OWNER_TOKEN }}`
   - `NOTES_PREP_TOKEN=${{ shared.SUBTEXT_TOKEN }}`
   - `NOTES_PREP_URL=ws://speech-service.railway.internal:8080/prep`
   - `NOTES_HOST=::`, `NOTES_PORT=8790`, `PORT=8790`
   - `NOTES_DB=/data/notes.db`
   - `RAILPACK_NODE_VERSION=24`

   **Undo:** `railway service delete --service notes-service`.
2. **Settings** with `railway environment edit --service-config notes-service …`:
   - `source.rootDirectory` = `/notes-service`
   - `deploy.startCommand` = `npm run dev`
   - `deploy.healthcheckPath` = `/health`
3. **Volume at `/data`** for the SQLite database (teammate pairings, talks, notes, prep inbox, the poll offset): `railway volume add --service notes-service --mount-path /data`. **Undo:** `railway volume delete`, which deletes the database, so pairings would have to be redone.
4. **Deploy** the committed `notes-service/` folder only (`git archive HEAD notes-service`, a few hundred KB), with `railway up <folder> --path-as-root --service notes-service --environment production --ci`. No `.env` and no `data/` (neither is committed). **Undo:** `railway down --service notes-service`.
5. **Public domain** for the phone app (card 10): `railway domain --service notes-service --port 8790`. **Undo:** `railway domain delete`.
6. **Checks:**
   - `GET https://<notes-domain>/health` answers, shows `assistant: connected`, which means it reached speech-service over the private network with the token, and shows the bot polling.
   - speech-service's log shows `[ws] connected /prep` with no token in it.

`NOTES_CORS_ORIGINS` (the phone app's origin) is set in card 10, once we know where the phone app is served from.

**Cost:** like speech-service, about 0.1–0.2 GB idle, so roughly **$1–2 a month** more at Railway's prices ([railway.com/pricing](https://railway.com/pricing)), plus a few MB of volume. Hobby allows 10 volumes and 50 services per project.

## Card 10: on hold (Dec 4, 2026)

There's nothing to point the phone app at yet: `railway status` shows subtext/production with no services, and `SUBTEXT_TOKEN` isn't among the shared variables. Notes for when it runs (no code change expected):
- **Gateway URL:** the phone app's `?gateway=` parameter accepts only local `ws://localhost|127.0.0.1` addresses (`glasses-app/src/main.ts`). For Railway, start Vite with `VITE_GATEWAY_URL=wss://<speech-domain>/session`, plus `VITE_GATEWAY_TOKEN` read from `~/.subtext-token` in the same shell command, so it's never printed (card 03).
- **Microphone:** the built-in browser pane blocks the microphone (seen in card 03), so Rehearse with the laptop mic has to run in Chrome (Claude in Chrome) or your own browser. Abhi speaks; the card says exactly when and what.
- **notes-service:** the phone's talk setup goes through notes-service. If it's on Railway (card 09), its `NOTES_CORS_ORIGINS` must include the Vite origin (`http://localhost:5173`), and the phone setup link is built from `~/.subtext-notes-owner`. If it stays on the laptop, it's started with `NOTES_PREP_URL=wss://<speech-domain>/prep` and `NOTES_PREP_TOKEN` from `~/.subtext-token`.
- **Compare with:** the local baseline from card 08: cue 2–62 ms after the pause began, about 1.0–1.06 s after the speaker went quiet.

## Card 11: costs, limits and safety (Dec 4, 2026)

`railway status` says subtext/production, with no services deployed, so there was nothing to redeploy (and no OK to do so).

### What speech-service guards against

| Risk | Guard | Where |
|---|---|---|
| A session left running | Ends after 30 min (`LIMIT_SESSION_MINUTES`) | card 02, `src/limits.ts` |
| A socket that stops sending audio | The live session ends after 120 s with no audio (`LIMIT_IDLE_SECONDS`), which stops Deepgram. Dead sockets are dropped by a 30 s ping. | card 02 |
| Too many sessions | At most 5 live sessions (`LIMIT_SESSIONS`) and 20 sockets (`LIMIT_SOCKETS`), 1 MB messages, 10 voice corrections a minute | card 02 |
| Strangers | `SUBTEXT_TOKEN` on every WebSocket and `/v0/*` | card 02 |
| **Deepgram down, or a bad key** | **Fixed in this card.** Before, a dropped Deepgram stream reconnected every 1 s for as long as the session lived. And if the session ended while a reconnect was waiting, the reconnect still opened a new Deepgram stream that nothing closed (its keep-alive held it open). Now: backoff of 1 s, 2 s, 4 s… up to 30 s; after `DEEPGRAM_MAX_RECONNECTS` (default 8) failures in a row it reports `down` and stops; a link counts as recovered only after 10 s up; `finish()` cancels a waiting retry and closes a socket that's still connecting. | `src/live/transcriber.ts`, 4 tests in `tests/deepgram-reconnect.test.ts` against a local stand-in for Deepgram (refusing, dropping, healthy) |
| OpenAI down | Already guarded: `maxRetries: 1`, 8 s timeout for live matching and 90 s for extraction, fallback to exact words, section order and the heuristic outline (`degraded`, "Cues limited") | `src/ai/openai.ts`, `src/live/semantic.ts`, `src/prep/extract-model.ts` |

100 tests pass (4 new), stable over five runs. `npm run typecheck` is clean.

### Where to see usage and spending, and what to set (Abhi sets these; nothing here changes billing)

- **Railway.** Workspace → **Usage** (railway.com, account switcher, then the workspace's Usage page).
  - `railway usage limit status` (read-only) on Dec 4 showed:
    - **$22.61 used this period** (it ends Dec 25);
    - a **$60 email alert** and a **$75 hard limit** already set;
    - the Agent hard limit at $20.
  - So the $5 Hobby credit is already used, and subtext's estimated $2–3 a month will be billed on top.
  - Railway's [Cost Control](https://docs.railway.com/pricing/cost-control) page: the hard limit takes **all of the workspace's workloads offline** when it's reached, every project, not just subtext. Keep it comfortably above normal use; the email alert is the safe signal.
  - **For subtext alone:** once the service exists, set **Settings → Deploy → Replica Limits** on speech-service (suggested 1 vCPU / 1 GB). The same page says limits set too low make the service crash; it idles at about 0.1 GB.
- **Deepgram.** console.deepgram.com → your project → **Usage** (minutes of audio per day, filterable by API key) and **Billing** (balance and plan).
  - I didn't find a spending-alert setting in Deepgram's docs (its API reference has Usage and Billing sections only), so the caps are on our side: the 30-minute sessions, 5 sessions at once, and stopping on idle.
  - **Suggested:** a separate Deepgram API key just for Railway, so its usage shows apart and it can be revoked alone. If the account runs on prepaid credit, that balance is a natural cap; check Billing to see which plan it is.
  - One remote check spends about 1 minute of audio.
- **OpenAI.** platform.openai.com → **Usage** (per day, per project and key).
  - **Suggested:** a separate project, for example "subtext-railway", with its own key for Railway. In that project's **Limits** settings, set a monthly budget with an email alert. I couldn't confirm the exact menu names without signing in, so look for "Limits" or "Budget" under the project's settings.
  - Live matching uses `gpt-5.4-mini` per sentence and extraction uses `gpt-5.5` once per deck. The extraction cache on the `/data` volume avoids paying twice for the same deck.

## Redeploys

| Date | Deployment | Built from | Why | Checks |
|---|---|---|---|---|
| Dec 9, 2026 | ee32f40e | d54280b | Number reader fixes from Step 5 (times of day, scaled counts, $4.2B) | `/health` ok with `auth: token`. `/v0` and WebSocket without the token: 401. Startup log shows the token and limits on. |
| Dec 16, 2026 | 08ee1e2b | f3327ba | Phone runs the glasses: device relay, per-pitch settings, filler words | `/health` ok with `auth: token`; `/v0` without the token: 401; startup log shows limits on. `npm run sim:rokid -- --server …` 56/56 pass (at most 8 s of synthetic audio). |

