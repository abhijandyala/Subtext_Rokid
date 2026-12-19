# Speech service (Adhvik)

Listening, pause detection, coverage, cue choice and the debrief for **Speaking cues for Even G2**.
It talks to the glasses app only through `docs/contract.md`. Answers to Abhi's contract questions are in `CONTRACT-NOTES.md`.

## Run
```
cd speech-service
npm install
npm test                                         # 100 tests: prep, pause rule, PRD runs A/B/C, end-to-end socket, token, limits, deploy, remote check, Deepgram reconnects
npm run replay -- fixtures/runs/run-a.json       # scripted run: timestamp, event, cue text and source
npm run listen -- recording.m4a --semantic       # a real recording through Deepgram + OpenAI
npm start -- --talk fixtures/demo-talk.json      # ws://localhost:8787, the URL the glasses app already uses
```
Keys go in `speech-service/.env`. Copy `.env.example`; the file is git-ignored.
- `OPENAI_API_KEY`: extraction and live matching. OpenAI is used whenever this key is set.
- `DEEPGRAM_API_KEY`: live transcription (Deepgram nova-3 streaming).
  - Every request opts out of Deepgram's model-improvement program (`mip_opt_out=true`), so audio is
    kept only while it is processed.
  - `DEEPGRAM_MIP_OPT_OUT=false` turns the opt-out off.
  - An ended session is dropped from memory after 10 minutes.
  - Privacy summary: the root README.
- `OPENAI_MODEL_PREP` / `OPENAI_MODEL_LIVE`: model overrides (defaults `gpt-5.5` / `gpt-5.4-mini`).
- `AI_PROVIDER=openai|anthropic|off` forces a provider, `SEMANTIC=off` turns off only the live matching, and `ANSWER_AI=off` turns off only the fast answers to questions. Claude remains available as an alternative via `ANTHROPIC_API_KEY`.

`npm run check-ai` makes two small real calls, one extraction and one live match. It shows what the model returned and what the code checks rejected.

Spoken lines (Dec 19): after extraction, one more prep call writes a sentence per point for the steady next line (`src/prep/spoken.ts`), checked by a plain-words lint and cached per point in `.state/spoken/`. `npm run script-eval` prints every line of the fixture talks (or `-- deck.json`, `-- slides.txt` with slides split by `---`) with its lint result and a summary. It uses a fake model unless you add `--real`, which spends AI credit (cached in `.state/script-eval/`).

Point IDs and model extractions are kept in `speech-service/.state/` (git-ignored), so a restart gives
the same outline and the same point IDs without calling the model again. `STATE_DIR=off` keeps them in
memory only.

Without keys the service still runs. Pauses, section cues and the review work from the audio alone, and the app gets `service_status: degraded` with the reason.

If live AI matching fails mid-talk (a timeout or an error), cues continue from your exact words and
the section order. The app gets `service_status: degraded` ("AI matching unavailable"), which the lens
shows as "Cues limited". It goes back to `ok` when AI answers again (S6, Nov 28).

## Access token and limits (for a public deployment)
Locally nothing changes: with `SUBTEXT_TOKEN` unset, there is no token and no limit, as before.

**Token.** Set `SUBTEXT_TOKEN` to a long random string (at least 32 characters), for example the output of `openssl rand -hex 32`. Then:
- Every WebSocket must carry it, either as the header `Authorization: Bearer <token>` or as `?token=<token>` on the URL (browsers can't set WebSocket headers). Without it, the upgrade is refused with HTTP 401 and the body "Unauthorized: missing or wrong token".
- Every `/v0/*` route answers 401 without it. Browser preflights (`OPTIONS`) stay open.
- `GET /health` stays open but leaves out the talk ids (it reports `ok`, `sessions`, `ai`, `stt` and `auth: "token"`).
- The token is compared in constant time and never logged: a `token=` value in a logged URL shows as `***`, and a refusal logs only "no token" or "wrong token".
- An empty `SUBTEXT_TOKEN=` counts as unset. The startup log says which mode is on.

**Limits.** With a token set, these are on by default. Each variable overrides its default, and `0` turns that limit off. Without a token they're off unless you set them.

| Variable | Public default | What happens at the limit |
|---|---|---|
| `LIMIT_SESSION_MINUTES` | 30 | The session ends and the app gets its review |
| `LIMIT_IDLE_SECONDS` | 120 | A live session with no audio frames for this long ends (stops Deepgram) |
| `LIMIT_SESSIONS` | 5 | A new `session_start` beyond it closes that socket with 1013 "try again later" (a reconnect to a running session is still let in) |
| `LIMIT_SOCKETS` | 20 | A new WebSocket is refused with HTTP 503 |
| `LIMIT_MESSAGE_MB` | 1 | A larger WebSocket message closes that socket with 1009 |
| `LIMIT_VOICE_PER_MINUTE` | 10 | `/v0/voice-correction` answers 429 |

With a token set, every socket is also pinged every 30 s, and one that doesn't answer is dropped.

**When a provider fails** (always on, token or not):
- **Deepgram drops or refuses the stream:** retries wait 1 s, 2 s, 4 s… up to 30 s. After `DEEPGRAM_MAX_RECONNECTS` (default 8) failures in a row, the session goes on without transcription, with pauses and section cues only; the app gets `service_status: down` ("transcription unavailable"). A connection only counts as recovered after staying up for 10 s, and an ended session never opens a new stream.
- **OpenAI fails:** at most 1 retry. Calls time out after 8 s for live matching and 90 s for extraction. Cues fall back to exact words and section order (`degraded`, "Cues limited"), and the heuristic outline stands in for extraction.

## Deploying (Railway)
`speech-service/railpack.json` holds the build and start commands Railway actually uses: Railway ignored `railway.json` on a `railway up` of the prepared folder, so `railway.json` is kept only for reference and for the later health-check setting. Both are copied to the upload folder's top level. The service builds from the **repo root**, not this folder, because `src/contract.ts` imports `glasses-app/src/contract/` while it runs. The exact service settings and why each is needed are in [docs/rokid/step3-backend-plan.md](../docs/rokid/step3-backend-plan.md), "Card 04 result". The start command runs `node` directly (`exec node --import tsx …`), not through `npm start`: when Railway stops a deployment it signals every process in the container, and the shell and npm between it and the service died on that signal, so every replaced deployment was reported as "crashed". Started this way the service closes its sockets and exits with code 0.
- Node 22.12 or newer (`engines`). `tsx` is a runtime dependency, because `npm start` runs it.
- It listens on `PORT` on every IPv4 and IPv6 address. `HOST` narrows that to one address.
- SIGTERM closes every socket and the port, then exits 0. If closing hangs, it exits anyway after 5 s.
- `STATE_DIR` takes an absolute path, such as `/data` on a volume, and creates it if needed.
- **Remote check** (Rokid Step 3, card 08): `SUBTEXT_TOKEN_FILE=~/.subtext-token npm run remote-check -- <domain>` checks a deployed service from the laptop. It checks `/health`, makes sure a WebSocket with no token or a wrong one is refused, sends `fixtures/subtext-pitch.json`, streams `glasses-app/tools/rehearse-run-out/talk.wav` in real time as 100 ms contract frames, prints every cue with its time, and reports how long after each pause the cue arrived. The token comes from `SUBTEXT_TOKEN` or the file and is never printed. One run spends a little Deepgram and OpenAI credit on the deployed service.
- Keep the lockfile installable by npm 10 (Node 22): `tests/deploy.test.ts` checks it. If it fails after an `npm install` with npm 11, regenerate it with npm 10, for example `docker run --rm -v "$PWD":/app -w /app node:22 npm install --package-lock-only --ignore-scripts`.

## How it works
| Stage | Where | What |
|---|---|---|
| Prep | `src/prep/` | Turns each source unit into points (a lens label plus exact details) with page or slide references. Finds conflicts on the same measure and period (13 vs 30) and applies the speaker's latest correction. A new revision or a removed source retires everything built from the old one. |
| Values | `src/text/normalize.ts` | Number words, units, rates, bounds and negation, all handled in code. "two days" = "48 hours"; a bare "forty-eight" doesn't count; "did not take 48 hours" doesn't count. |
| Pause | `src/live/pause.ts` | Energy VAD on 20 ms slices. A pause is 1000 ms after the last speech frame. 0.8 s breaths don't trigger. A mic gap is a fault, never a pause. |
| Turns and coverage | `src/live/session.ts` | Questions open a turn and the reply opens the next. A question never counts as coverage. "I'll come back to that" defers the question. Coverage applies to the whole team. |
| Cues | `src/live/session.ts` | In priority order: contradiction (deck says…) → answer → finish the thought → missing detail → back to the interrupted section → skipped point → next point. Timing and handoff go on the status line. Each cue is prepared during speech, so no network call sits between the pause and the lens. |
| AI (OpenAI, or Claude) | `src/ai/`, `prep/extract-model.ts`, `live/semantic.ts` | Extracts claims and matches paraphrases using strict structured outputs (OpenAI requests use `store: false`). Code checks every excerpt against the source and every ID against the talk. The model can add coverage but can't invent values. Every call has a deterministic fallback. |
| Review | `src/review/review.ts` | Strengths, pacing, answered and open questions, and missed points, each tied to an utterance and/or a source. Gaps stay marked as gaps. |

## Measured on real audio (Nov 27)
Three recordings: Abhi's simulator-mic clip, plus runs A and B spoken on a MacBook mic. Run with `npm run listen -- <file> --semantic`. Recordings are kept in the git-ignored `recordings/` folder.

| What | Result |
|---|---|
| Final transcript after the words end (Deepgram nova-3) | median 0.53–0.71 s, worst 1.13 s |
| First partial after the words start | median 0.64–0.99 s |
| Pause start after the last word | 0.9–1.0 s; no false pauses after the speech-detector fix |
| Cue ready | the instant the sentence finalizes, before the pause. If the recognizer is late, the words heard so far are acted on at the pause |
| Live matching (OpenAI `gpt-5.4-mini`) | 0.9–2.0 s per sentence, in the background; never delays a cue |
| Extraction (OpenAI `gpt-5.5`) | 11.7 s for the demo deck, in the background; the offline outline is usable at once |
| Run A, spoken | question → answer cue with the price first; after the answer → "BACK TO · How it works" |
| Run B, spoken | "I'll come back to that" → answer cue cleared as stale, back to the workflow; the question counts as answered only when the figures are said |

Speech-detector tuning: start speech at `max(300, 3 × room level)`, keep going above half of that, and learn the room only from clearly quiet audio. On the MacBook mic the room level was about 60 and the median voice about 520. Set `VAD_MIN_RMS` in `.env` if a mic is much quieter. `npm run listen` prints the levels and suggests a value.

## What has and hasn't been verified
- **Verified offline:** everything in `npm test`. That includes runs A, B and C on synthetic audio through the real VAD, and an end-to-end socket session driven by the glasses app's own `GatewayClient`.
- **Not verified yet:**
  - live Deepgram transcription and its latency
  - OpenAI extraction and matching quality on real decks
  - speech-detector levels on the G2 microphones and in a noisy room
  - any hardware behaviour
