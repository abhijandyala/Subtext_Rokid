# Finish line: everything left, in order (written Nov 27, 11 p.m. ET)

> **This card is from the Even G2 version (DoraHacks Heads Up, November 2026),** where the video used Even's
> simulator. For the Rokid Glasses Hackathon the video is recorded on the real glasses: see
> `docs/demo-video-script.md` and `docs/rokid/handoff.md`.

**Deadline:** Sun Nov 29, 2:59 p.m. ET (23:59 Dubai). The PRD recommends uploading by **noon ET**
(PRD p.35). That leaves about 37 working hours, and sleep has to fit in.

**Where things stand:**

| Section | State |
|---|---|
| 1 · Glasses and gestures | ✓ done (G0–G21), `sim-test` green |
| 2 · Telegram live notes | ✓ done (T0–T13); real Telegram latency and a demo clip recorded |
| 3 · Phone | ✓ P0–P2, P4–P8 done (P6 on Nov 28). See `03-phone.md` |
| 4 · Telegram prep conflicts | Q0–Q4 built and tested on the fake Telegram (Nov 28); **Q5 real-Telegram proof done** (Nov 28): `evidence/q5/` |
| 5 · Speech and AI (Adhvik's, handed over) | merged and running with real keys (S0–S7 ✓ Nov 28; S2 with your voice pending): `05-speech-and-ai.md` |

**Optional extras, all built Nov 28 (after S0–S7, F0, F3):**
- P3: PowerPoint and Word upload
- P9: phone stage in `sim-test`
- P12: Save to Notion
- P13: correct a fact by voice
- T14: `/next` handoff
- T15: Telegram group chats
- `.ehpk` packaging

See each card.

## The order
Each step is the smallest that unblocks the next. ★ = must ship.

| # | When (ET) | Card | Why now |
|---|---|---|---|
| 1 | Fri night | **S0 ★** merge Adhvik's service, run it, keys | Everything after this uses the real assistant |
| 2 | Fri night | **S1 ★** `applied_corrections` and point corrections in his service | The phone's "In use" and Fix depend on it |
| 3 | Sat morning | **S2 ★** live through the simulator: speak → real cue → "two days" clears → Telegram note | The integration check from both briefs |
| 4 | Sat morning | **Q0–Q3 ★** speaker link, conflict cards, decide in Telegram, one shared record | 25% "read and write"; the Telegram prize |
| 5 | Sat midday | **P6 ★** team, sections, time limit, invites on the phone | Needed for timing and handoff cues, and the speaker link button |
| 6 | Sat midday | **Q4–Q5 ★** safety tests and real-Telegram proof | |
| 7 | Sat afternoon | **S3 ★** runs A, B and C through the whole stack, recorded | The PRD's acceptance test |
| 8 | Sat afternoon | S4 Q&A and timing live · S5 the real review on the phone · S6 numbers | Fill the video's claims with evidence |
| 9 | Sat evening | **F1 ★** full rehearsal | Find what breaks before filming |
| 10 | Sat evening | **F2 ★** the final video (2:45) | |
| 11 | Sun morning | **F3 ★** judge setup from a fresh clone · **F4 ★** submission package | Upload by noon |

**If time runs short, cut in this order:**
1. S6's failure runs
2. S4 timing (keep Q&A)
3. P9
4. Q stretch
5. S7 beyond a README paragraph

**Never cut:** S2, S3, Q0–Q3, F2, F3.

---

### F0 · One branch, one way to run it · ✓ done Nov 28
**Result:**
- `npm run setup` and `npm run demo:up` at the repo root.
- Tested from cold in offline mode: it started all five pieces, the pretend teammate paired and sent a
  note, and Ctrl+C left nothing running. Tested again with your real bot.
- Without a bot token there's an offline Telegram, with `npm run note -- "…"`.

- Everything lives on `abhijandyala`, with Adhvik's work merged (S0).
- **`npm run demo:up`** at the repo root, or a short script, starts four things:
  - notes-service (the dev bot)
  - speech-service
  - Vite
  - the simulator with the right URL and the phone set up
- It prints what's running and where.
- **The root README** gets one "Run everything" block, plus the old per-section commands.

### F1 ★ · Full rehearsal (real stack)
- **The talk:** the synthetic sample deck and script. The speaker is you, wearing the simulator with
  the Mac mic.
- **The run:**
  1. Settle 13 vs 30 in Telegram; the phone follows.
  2. Start.
  3. The judge asks "Is anyone paying?", and you answer.
  4. Pause → the real cue.
  5. A teammate sends a real Telegram note → it shows at the next pause → tap, then double tap.
  6. Past the time limit → the timing cue.
  7. End → the real review on the phone.
- Write down everything that went wrong, and fix the blockers before F2.

### F2 ★ · The final video (≤ 3:00; PRD p.34's 2:45 cut)
| Time | Beat |
|---|---|
| 0:00–0:35 | A prepared speaker interrupted by a pricing question. The deck and the disputed number on the phone; correct it once, and the Telegram card follows (section 4). Say once: "Lens: Even's official simulator, live Mac mic." |
| 0:35–1:30 | Start. The question comes early and is answered; one-second pause; the next uncovered point; say its substance and it clears. Repeat briefly with "I'll come back to that" and show the different result (S3). |
| 1:30–2:15 | A teammate types a fresh detail in Telegram; the named note beside the deck cue. Single tap, double tap. The time warning in a section over budget. |
| 2:15–2:45 | End. The phone's transcript, one recovery and one missed point. One sentence each on class, work and founder use. Repo and setup on the last frame. |

- **Labels:** "simulator" always. "AI cue simulated" only if the real service isn't connected (it
  should be, after S0).
- **People:** synthetic deck, consenting people only (PRD p.23).
- **How it's made: open decision 2.** Either a real screen recording of the laptop (simulator, phone
  screen and Telegram side by side) with your voice, or the composed style of T13 (lens frames beside
  real Telegram screenshots). A real recording reads as more authentic; the composed style is
  repeatable.

### F3 ★ · A judge can set it up from the repo · ✓ done Nov 28 (except: public, signed out)
**Result:**
- "Try it" is at the top of the README, with "Known limits" after it.
- **Fresh clone, no keys:** I cloned into an empty folder and ran `npm run setup` and
  `npm run demo:up`. All five pieces started, labelled "no keys" and offline Telegram. The phone set
  up from the printed link, the sample deck and script loaded, and simple matching built an outline
  with the 13 vs 30 conflict.
- **Fixed:** opening the phone link in a browser started a talk by itself. Now a talk starts only from
  Start when a phone is set up.
- **Left (needs you):** the repo is private, so "signed out of GitHub" can only be tested once you make
  it public (F4).

- **README quick start, top of the file:**
  - prerequisites (Node 22+, the Even simulator)
  - `npm install` ×3
  - the `.env` files (each `.env.example` explains every key)
  - `npm run demo:up`
  - open the phone link, load the sample deck, Start
- **It works without keys**, with heuristics and stated limits, and says what keys add.
- Tested from a **fresh clone, signed out of GitHub**, on a clean folder.
- Lists what predates Nov 23, if anything (PRD p.29), and the known limits: no hardware, simulator only,
  and what was measured.

### F4 ★ · Submission package (PRD p.29)
- **Repo:** public, with a setup README (F3).
  - **On Nov 27, `abhijandyala/Subtext` was PRIVATE**, and its default branch was `abhijandyala`.
  - Making it public is your call. Do it once secrets are confirmed absent: the secret scan already
    covers the repo, and `.env` files are ignored.
  - Merge Adhvik's branch first, so judges see one branch.
- **Video:** F2, ≤ 3 minutes, using the simulator.
- **Brief** (I draft it, you edit): the problem, users, behaviour, tracks (**AI Assistants & Work**
  primary, **Messaging & News** second; **Best Telegram Integration** is open across tracks).
- **Optional:** a packaged `.ehpk` (`npm run pack`), and up to five API feature requests for Even. I can
  draft those from `docs/sdk-notes.md`, such as file picking in the WebView, host storage in the
  simulator, and a phone-screen screenshot API.
- **Eligibility:** the PRD p.29 note about a 17-year-old entrant (guardian permission, prize receipt)
  is yours to settle with the organizers before submitting.
- **You** submit on DoraHacks, once, and keep the receipt.

## Open decisions for Abhi
1. **API keys:**
   - Deepgram (live transcription)
   - OpenAI **or** Anthropic (AI matching)
   - Does Adhvik share his, or do you make your own?
2. **Final video style:** a real screen recording with your voice (recommended), or the composed style.
3. **Who's on camera and on Telegram:** you as the speaker. For the teammate, Adhvik's account or a
   friend's.
4. **The repo's default branch and visibility** for judging.

## Card files
- `01-glasses-and-gestures.md` (done)
- `02-telegram-live-notes.md` (done)
- `03-phone.md` (P6 left)
- `04-telegram-prep.md`
- `05-speech-and-ai.md`
