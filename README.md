# Subtext: silent speaking cues on Rokid Glasses

Subtext helps a student pitcher who loses their place. The lens stays blank while you speak well. When
you pause, it shows a few words from **your own deck**: your next point, the right number if you said a
wrong one, the answer to a judge's question, or how you stand on time. A teammate can send a short note
from Telegram. Afterwards the phone shows a review of the pitch.

Built for the Rokid Glasses Hackathon (December 2026) by Abhi Jandyala and Adhvik Vala.

**It is not a teleprompter.** There is no script scrolling past. By default nothing shows until you stall,
and what shows is one short line you can read at a glance.

**Or one line that follows you.** Set *Show my next line* to *Always* (the Coach me preset does) and the
lens keeps one steady line up: your next point, or your own next sentence if you uploaded a script. It
moves on when you have made the point, by meaning rather than exact words, so it keeps up when you
paraphrase, skip a line or go off-script, where a word-by-word teleprompter loses its place. A judge's
question, a wrong number or a teammate's note takes the line's place while it shows.

## How it fits together

```
phone page ──▶ notes-service (your laptop) ──▶ speech-service (Railway) ◀── Rokid Glasses (AIUI agent)
 set up, Start,      pitches, settings,           listens, finds pauses,        mic up, cues down,
 mirror, review      Telegram, reviews            picks the cue, review         temple controls
```

| Path | What it is |
|---|---|
| `glasses-rokid/` | The AIUI agent that runs on the Rokid Glasses: the lens, the mic stream, the temple controls. |
| `glasses-app/src/phone/` | The phone page: upload a deck, check what it learned, settings, Start, the live mirror, the review. |
| `notes-service/` | Runs on the laptop: pitches and their material, settings, Telegram notes, stored reviews, the phone's API. |
| `speech-service/` | Runs on Railway: speech to text, pause detection, cue choice, the review. |
| `docs/contract.md` | The messages between the three (section 8c is the Rokid part). |
| `docs/rokid/` | What we learned about the Rokid platform, device test results, and the build path. |

## What one pitch looks like
1. **On the phone:** New pitch → upload your deck (PDF, PowerPoint or Word) → **What it learned** shows
   your points and numbers, each linked to its slide. Fix anything it got wrong.
2. **On the glasses:** "Hi Rokid, open Subtext". The lens says "Ready · start on your phone".
3. **Start** on the phone. The lens says "Listening" for three seconds, then goes blank.
4. **Pitch.** Pause, and a cue appears. Tap the temple once to hide it; swipe back to bring it back.
5. **End** on the phone (hold to confirm), or swipe forward twice on the glasses.
6. **Review** on the phone: time per section, questions answered and left open, numbers you got wrong,
   points you missed, pace, fillers and the transcript.

## Set it up

**You need:** Node 22 or newer, a Rokid Glasses pair linked to the Hi Rokid app, a Rokid AIUI Studio
account, and keys for Deepgram and OpenAI.

```bash
git clone https://github.com/abhijandyala/Subtext_Rokid.git
cd Subtext_Rokid
npm run setup
```

**1. The speech service.** Put `DEEPGRAM_API_KEY`, `OPENAI_API_KEY` and `SUBTEXT_TOKEN` (any long random
string; every client sends it) in `speech-service/.env`, as `speech-service/.env.example` explains. Run it
somewhere the glasses can reach over `wss://` (we use Railway), or locally with `npm start` in
`speech-service/`.

**2. The laptop.** In `notes-service/.env` set `NOTES_PREP_URL=wss://<your speech-service host>/prep` and
`NOTES_PREP_TOKEN` to the same token. Optional: `TELEGRAM_BOT_TOKEN` for teammate notes, and
`NOTION_TOKEN` plus `NOTION_PARENT_PAGE_ID` for "Save to Notion". Then:

```bash
npm run demo:up -- --no-sim
```

It prints the phone link. For a phone on the same Wi-Fi, `cd notes-service && npm run phone-setup`
prints a QR code.

**3. The glasses.** Build a copy that knows your server and token. It is written outside the repo because
it contains the token; never commit or share that folder.

```bash
cd glasses-rokid
npm run live -- --server wss://<your speech-service host>
npx --yes @yodaos-pkg/aix-cli@0.13.0 pack ~/subtext-rokid-live -o subtext-live.aix
```

In AIUI Studio, open your agent → **Device Debug → Upload AIX package**. In Hi Rokid, **Settings →
Developer Options → AIUI → Update glasses resource**. Then say "Hi Rokid, open Subtext".

**No glasses?** `npm run sim:rokid` runs the whole loop with the real code and fake glasses: phone →
notes-service → speech-service → glasses, five pitches, 81 checks, no paid APIs.

## What is real and what is simulated
- **Real, on the Rokid Glasses (tested December 16):** the full-screen lens, the mic stream over the
  phone's Bluetooth route, a three-minute socket hold, the temple keys, "Hi Rokid" blocked while the page
  is open, and pitches started and ended from the phone with real cues and a real review.
- **Real services:** speech to text is Deepgram; matching what you say to your deck uses OpenAI. With no
  keys the service falls back to pauses and section order, and the phone and the lens say so.
- **Tested in simulation only so far (added December 18):** rejoining a pitch after Subtext was closed,
  teammate notes on the Rokid lens, "Listening" at Start, and the second-device rule. `npm run sim:rokid`
  and each package's tests cover them; they have not yet been repeated on the device.
- **Simulated on purpose:** `npm run sim:rokid` uses a scripted transcriber and synthetic audio, and the
  phone's **Rehearse** mode uses the phone's own microphone instead of the glasses.

## Known limits
- **A double tap closes Subtext.** It is Rokid's back gesture and an agent can't intercept it. The pitch
  keeps running on the server for 60 seconds: open Subtext again and it carries on where it was. Tap once
  to hide a cue.
- **The laptop has to be on.** notes-service runs on it, and the phone talks to it over the same Wi-Fi.
- **One pair of glasses per token.** A second device that opens Subtext with the same token is told so
  and stays out of a running pitch.
- **The first transcript line can be slow.** In one device test the first line arrived 23 seconds in, and
  a 19-second pitch heard nothing.
- **Not measured on the device yet:** a judge's question from across the room, cue latency on the phone
  route, battery over a full pitch, and behaviour with the glasses' Wi-Fi off.
- **Some packages are silently refused by the glasses** ("Subtext is not installed") even when every
  local check passes. See `docs/rokid/step6-selftest.md`.
- **Recognition can mishear.** The review then says the figure wasn't said.

## What was built when
The speech service, the notes service and a first lens app for the Even G2 were built for the DoraHacks
Heads Up hackathon (first commit November 24, 2026). For the Rokid Glasses Hackathon (from December 3) we
built the Rokid AIUI agent, the device relay that lets the phone run the glasses, per-pitch settings, the
redesigned phone app, the temple controls from device testing, rejoin, and teammate notes on the Rokid
lens. `docs/rokid/` has the day-by-day notes.

---

# The Even G2 version (November 2026)

The rest of this file describes the first version, which runs in Even's simulator. It still works, and
its privacy notes apply to both versions.

A private memory jog for prepared speakers. After about a second of silence, the G2 glasses show a few
words grounded in the speaker's own material, plus an optional line from a teammate via Telegram.
Built for the DoraHacks Heads Up hackathon (Nov 2026).

## Try it (about 5 minutes)
**You need:**
- **Node 22 or newer.**
- **macOS, Linux or Windows.** Even's simulator installs with the packages; tested on macOS.
- **No accounts or keys, to start.**

```
git clone <this repo> && cd <it>
npm run setup      # installs the three packages
npm run demo:up    # starts everything and opens Even's simulator
```
**Then, in the simulator's phone screen** (or the phone link `demo:up` prints, in a browser):
1. **+ New pitch** → your first name → **Upload your pitch deck** (a PDF from Slides, Keynote or Canva, or a
   PowerPoint), or **Try the sample pitch** (Campus Crate, a made-up demo-day deck). The deck is read and you
   land on **What it learned**.
2. **What it learned:** your points and their numbers, each linked to its slide. **Fix** or **Don't use**
   anything it got wrong, then **Looks right: go to Start**.
3. **Start.** Speak and pause about a second: cues appear on the lens.
4. **End** → **Review**, in the order pitch judges care about: time per section, questions you answered and
   left open, numbers you got wrong, points you missed, then what went well and the transcript.
5. Off the main path, under each pitch's tabs: **Team, timing and teammate notes** (presenters, a time limit,
   Telegram notes; with no bot, `npm run note -- "Mention the pilot"` sends one), and **Facts that disagree**
   when your files give two values for one fact. The older "Speaking cues · pitch" sample still has a
   deliberate conflict (13 vs 30 customers) for trying that screen.

**Keys add the real assistant.** Each package's `.env.example` explains them:
- `speech-service/.env`: `DEEPGRAM_API_KEY` (live transcript) and `OPENAI_API_KEY` (paraphrase
  matching and reading the material).
- `notes-service/.env`: `TELEGRAM_BOT_TOKEN` (a real bot for teammates), and optionally `NOTION_TOKEN`
  plus `NOTION_PARENT_PAGE_ID` for "Save to Notion".

Without them, cues come from pauses and section order. The phone and the lens say so ("Cues limited",
"no keys"). Telegram runs offline.

**Seen working without hardware?** These were recorded in Even's simulator through the real stack:
- [`evidence/s2/`](evidence/s2/README.md): speech → cue → cleared by "two days"
- [`evidence/s3/`](evidence/s3/README.md): the PRD's runs A, B and C
- [`evidence/s4/`](evidence/s4/README.md): Q&A, timing and handoff
- [`evidence/s5/`](evidence/s5/README.md): the review on the phone
- [`evidence/s6/`](evidence/s6/README.md): latency and failure runs

## Known limits
- **No G2 hardware was used.** Everything is in Even's official simulator. Its mic is this computer's,
  and it can't tell who is speaking, so transcript lines say "Not sure who". On the glasses, the
  speaker role labels them.
- **Numbers are from one MacBook** (see Measured, below), not a phone over Wi-Fi or a noisy room.
- **The phone screens** are the same web app the Even app shows. Here they're tried in the simulator
  and a desktop browser, not on a phone.
- **Telegram:**
  - A real bot needs your own token.
  - Offline mode simulates one teammate.
  - The speaker's conflict cards (section 4) were tested on the fake Telegram only.
- **Recognition is real Deepgram output,** so it can mishear: "two introductions" became "to
  introductions" in one run. The review then says the figure wasn't said.
- **The packaged app** (`npm run pack` in `glasses-app/` → `out.ehpk`, about 620 KB) allows only
  `localhost` addresses in `app.json`. On a real phone, the laptop's Wi-Fi address has to be added to
  that list before packing.
- **Not tried on real accounts:** "Save to Notion" (needs your integration) and Telegram group chats.
  Both are tested against fakes of the real APIs.
- **Everything in the G2 version was written during that hackathon** (first commit Nov 24, 2026). Nothing
  predates Nov 23.

## Layout
| Path | What |
|---|---|
| `glasses-app/` | Even Hub web app: lens, gestures, mic capture, gateway client (Abhi). See its README. |
| `notes-service/` | Telegram bot, talks and material, the phone's API, and the prep link (Abhi, sections 2–4). See its README. |
| `scripts/` | `npm run setup`, `demo:up`, `note` (F0) and `sim:rokid`. |
| `speech-service/` | Listening, pause detection, coverage, cues, prep extraction and the review (Adhvik, handed to Abhi Nov 28). See its README. |
| `docs/phase-cards/` | Build plan for each section. |
| `docs/contract.md` | Event contract between the glasses app and the speech service. |
| `docs/notes-relay.md` | Notes relay between our notes-service and the glasses app (section 2). |
| `docs/sdk-notes.md` | Verified Even Hub SDK and simulator behaviour. |
| `evidence/g21/demo.mp4` | **45 s section demo** of the glasses half in Even's simulator (AI cues simulated, labelled). |
| `evidence/t13/demo.mp4` | **27 s section 2 demo**: a real Telegram message reaches the lens, then tap, double tap, edit and Withdraw, with the real status card beside the lens. |
| `evidence/` | Simulator screenshots that back up each phase. **Start with [`evidence/sim-test/`](evidence/sim-test/README.md)**: one unattended run of every check, with a screenshot after every step. |

The speech service talks to the app through `docs/contract.md`.

## Run everything (real stack)
Needs Node 22 or newer. Even's simulator comes with the glasses app's packages.
```
npm run setup      # npm install in glasses-app, notes-service and speech-service
npm run demo:up    # starts everything below and prints where it all is; Ctrl+C stops it
```
`demo:up` starts four things, reusing any that are already running:

| What | Where |
|---|---|
| the speech service | `:8787` |
| notes-service (the bot and the phone's API) | `:8790` |
| Vite | `:5173` |
| Even's simulator, with the glasses app set up like a phone, on this Mac's microphone | |

It prints a link that opens the phone screens in a browser. Logs go to `.demo-logs/`. Use `--no-sim` to skip the simulator.

Options:
- `--fresh` starts on a new, empty database with just the default talk, which is good for recording. The old database is kept, and running without `--fresh` goes back to it. Telegram links start over.
- `--blank` is like `--fresh` but with no talks at all: the app as someone opening it for the first time (a welcome, then **Create your first talk**).
- Add `?dev=1` to the phone link to show the developer controls; they're hidden by default.

**Keys are optional.** Each package's `.env.example` explains its keys; the `.env` files are git-ignored.

| Missing | What you get instead |
|---|---|
| `speech-service/.env` keys | pauses and section cues only, with a note saying so |
| `DEEPGRAM_API_KEY` | no transcript |
| `OPENAI_API_KEY` | exact-word matching only |
| `TELEGRAM_BOT_TOKEN` in `notes-service/.env` | an **offline Telegram**. A pretend teammate sends notes from the command line: `npm run note -- "Mention the clinic pilot"`. Use `--offline` to choose this even with a token. |

A phone on the same Wi-Fi: `cd notes-service && npm run phone-setup` prints a QR.

The fake gateway (`npm run gateway` in `glasses-app/`, port **8786**) is the simulated stand-in used by
the tests and `sim-test`.

## Measured (one MacBook, Even's simulator, no hardware)
From `npm run s6-check` (`glasses-app/`), real speech service (OpenAI and Deepgram), Nov 28.
Details and failure runs: [`evidence/s6/`](evidence/s6/README.md).

| Measure | Median | Slowest |
|---|---|---|
| Last word → pause detected (includes the required 1 s of silence) | 1,250 ms | 1,338 ms |
| Pause → cue on the lens | 2 ms | 3 ms |
| End of a spoken line → its final transcript | 830 ms | 1,342 ms |
| Telegram note sent in a pause → on the lens (real Telegram, T12; see [`evidence/t12/`](evidence/t12/)) | 159 ms | 719 ms |

## Privacy: what goes where (checked Nov 28)
**Leaves the laptop:**

| What | To | Why | How long they keep it |
|---|---|---|---|
| Live audio from the glasses mic, and a spoken correction's few seconds (P13) | **Deepgram** (speech-to-text) | the transcript; the value you said | Every request sends `mip_opt_out=true`: "retained only for the duration necessary to process the request", and not used for model improvement ([Deepgram](https://developers.deepgram.com/docs/the-deepgram-model-improvement-partnership-program)). `DEEPGRAM_MIP_OPT_OUT=false` turns that off. |
| Transcript lines; your material's text and the outline | **OpenAI** (default) | following the talk; reading the material | Calls use `store: false`, and API data isn't used for training. OpenAI keeps abuse-monitoring logs for up to 30 days ([OpenAI](https://developers.openai.com/api/docs/guides/your-data)). |
| The same, if `AI_PROVIDER=anthropic` | **Anthropic** | the same | API inputs and outputs are deleted within 30 days, and aren't used for training without permission ([Anthropic](https://platform.claude.com/docs/en/build-with-claude/api-and-data-retention)). |
| The debrief, or the decided facts, **only when you press "Save to Notion"** (P12) | **Notion** (your workspace, under the page you shared with your integration) | keeping it with your work | As long as you keep the page: it's yours, in your workspace. |
| Teammates' notes and the bot's replies | **Telegram** | they are Telegram messages | Telegram's own terms. The speaker's conflict cards go there too (section 4). |

**Stays on the laptop:**
- **Audio is never saved,** by the glasses app or either service.
  - During a network drop, the app holds up to 10 s of audio in memory, and sends it on reconnect.
  - Exception, the dev tools only: the fake gateway writes session WAVs to
    `glasses-app/tools/fake-gateway/out/` (git-ignored).
- **notes-service** (`notes-service/data/*.db`, SQLite) keeps:
  - talks, material text (every revision; removing a source stops its use but keeps the text for
    tracing), decisions
  - teammates' notes, with their edits and delivery times
  - each session's review, including the transcript

  **Delete this talk's record** on the phone's Review screen deletes that session's notes, delivery
  times and review. Logs keep IDs and lengths, never note text (T9).
- **speech-service** keeps:
  - a live session in memory, forgotten 10 minutes after End
  - in `speech-service/.state/` (git-ignored), the outline it extracted from your material and the
    point IDs. Delete the folder to clear it.

  It prints what it hears to its own terminal while running.
- **Keys** live only in each service's git-ignored `.env`. `npm run secret-scan` (notes-service) fails
  if a key or bot token appears anywhere git would see.

The phone's before-Start screen says the same, in short, and asks the speaker to tell the people they're
speaking with that a transcript is made.

## Quick start (glasses app)
```
cd glasses-app
npm install
npm run dev
npm run sim:auto
npm run gateway -- --sim http://127.0.0.1:9898   # the stand-in on :8786; open the app with ?gateway=ws://localhost:8786/session
npm test
npm run sim-test   # all simulator checks, unattended → evidence/sim-test/
```
