# Phone app plan: control everything from the phone (December 16, 2026)

**Owner:** Abhi. Adhvik tests and fixes the glasses side ([handoff.md](handoff.md)). This plan is the part his testing doesn't cover.

**What "phone app" means here:** the web page the laptop already serves. You open it on your phone over the same Wi-Fi: `npm run demo:up`, then `cd notes-service && npm run phone-setup` prints a QR code. It is **not** a native app and **not** hosted. The goal is to make that page the one place where a student sets up a pitch, customizes everything Subtext does, runs the pitch on the glasses, and reads the review.

**Status (Dec 16, evening):** built and on Railway. Commit f3327ba, deployment 08ee1e2b; `npm run sim:rokid` 60/60 locally and 56/56 against Railway. Not yet tried on the real glasses: see [handoff.md](handoff.md) section 5.4.

**How this was made:** four research passes on December 16 (public speaking evidence, other speaking tools, our own code, judging fit). Then four independent reviewers checked the draft: code claims, design, completeness, and whether the sources say what we quote. Their corrections are in. **Nothing here is built yet.**

**Deadlines** (Sihan's email, Dec 16): check-in **Dec 17, 10 PM ET**; final submission **Dec 20, 11:59 PM ET**. **No live presentation is required.** Rokid's public event page still says Dec 17 for the final, but that page is out of date.

---

## 1. Who does what

**Is Adhvik making the cues and controls? Not the cues.**
- **Cues are Abhi's.** Which cue shows, when, and its wording come from the speech-service cue engine, which Adhvik handed to Abhi on Nov 28.
- **Controls are split.** Adhvik makes the temple tap work on the device. Start, End, recall and every setting live on the phone, and those are Abhi's.
- **Adhvik's job,** per [handoff.md](handoff.md), is on-device testing and fixing what fails.
- **This plan proposes two new build jobs for Adhvik:** the glasses side of the `device_*` messages, and applying the lens settings. Agree on both on Dec 17 and add them to handoff.md section 5. If he can't take them, the lens settings drop to P1 and Abhi builds them in `glasses-rokid/lib/`.

| | Abhi | Adhvik |
|---|---|---|
| **Cue logic** (which cue, when, wording) | ✅ speech-service | |
| **Settings:** storage, phone screens, server side | ✅ | applies the lens settings on the glasses page *(proposed)* |
| **Glasses page:** standby, Start/End from the phone | specs it | ✅ *(proposed)* |
| **Real-device testing** | | ✅ keys, mic, connection, latency, readability, a full pitch |
| **Start, End, live view, review on the phone** | ✅ | tests that the glasses obey |
| **Submission:** check-in, video, deck, description | ✅ | device results and footage |

---

## 2. What the research says (and what it changes)

### What pitchers struggle with, ranked by impact on the outcome
1. **Key points skipped or unclear.** In a study of VC decisions, preparedness predicted funding and displayed passion did not. YC says listeners keep 3–4 points at most. ([Chen, Yao & Kotha 2009](https://www.gsb.stanford.edu/insights/do-funders-care-more-about-your-team-your-idea-or-your-passion); [YC demo day guide](https://www.ycombinator.com/blog/guide-to-demo-day-pitches/))
2. **Weak or indirect answers to judges.** Q&A is a scored row in pitch rubrics, and direct answers predicted funding. ([HSIL rubric](https://hsph.harvard.edu/wp-content/uploads/2026/11/HSIL-Hackathon-2027-Judging-Rubric-Pitch-Tips.pdf); [UDel on Q&A](https://horn.udel.edu/navigating-bias-brevity-how-pitch-qa-responses-impact-funding))
3. **Blanking under nerves.** 63.9 % of 1,135 students fear public speaking, and pressure takes up the working memory used for recall. The second link is drawn from exam studies, so it is weaker. ([Marinho 2016](https://pubmed.ncbi.nlm.nih.gov/26898522/); [Beilock](https://news.uchicago.edu/story/brain-key-choking-under-pressure))
4. **Running over time.** Student competitions deduct points or disqualify. ([Memphis rules](https://classic.memphis.edu/crews/entrepreneurship-week/2025-elevatorpitch-rules.pdf))
5. **Disfluency, pace, monotone, fillers.** About 12 fillers a minute, mainly "um" and "uh", lowered ratings; 5 a minute did not. YC says "speak unnaturally slowly", and Microsoft's Speaker Coach recommends 100–165 words a minute. ([filler study on PubMed](https://pubmed.ncbi.nlm.nih.gov/38819033/); [YC](https://www.ycombinator.com/blog/guide-to-demo-day-pitches/); [MS Speaker Coach](https://support.microsoft.com/en-us/powerpoint/suggestions-from-speaker-coach))
6. **Wrong numbers.** Paul Graham advises 4–5 numbers at most. We found no study of misspoken figures (weak evidence). ([PG](https://paulgraham.com/investors.html))

### How cues on the lens should behave (small studies; none tested content cues like ours)
- **Sparse and blank by default.**
  - **Rhema** (Google Glass voice feedback) showed one or two words such as LOUDER for 3 s, then nothing for 20 s. 22 of 30 users preferred it to live bars; sparse words and continuous meters were tested together. ([Rhema](https://www.hoques.com/Publications/2015/2015-Rhema-IUI-Tanveer-Lin-Hoque.pdf))
  - **Presentation Trainer** (a desktop coach) showed one feedback at a time and waited at least 6 s after the last one was hidden. In its small user study, a constant stream of feedback confused people even when it was only one type. ([Schneider et al. 2016](https://research.ou.nl/ws/files/1011506/Help_Pitch.pdf))
- **Key word first.** Google's Glass guidance puts the most important part in the first two words (about 11 characters). No source tested a word limit. ([Glass style](https://developers.google.com/glass/design/style))
- **Visual, not audio.** In a Glass pilot with 15 sales apprentices, audio feedback was rated more distracting than visual. ([Muralidhar 2016](https://infoscience.epfl.ch/record/223761/files/Muralidhar_MUM_2016.pdf))
- **Text size.** Google's display-glasses guidance:
  - text at least 0.6° of visual angle, mostly 0.7–0.9°. That's an 18 px minimum on its 30 px-per-degree reference display; Rokid's px per degree is unknown;
  - rounded fonts at a heavier weight, no condensed thin typefaces, anchored low.

  **Today's 13 px label and status lines are below that minimum** on the reference display, so "Large" is the first thing Adhvik should test for readability. ([Android XR type](https://developer.android.com/design/ui/ai-glasses/guides/styles/type))
- **The room can see it.** A reviewer warns that people watching may see green flashes from the Rokid teleprompter, so they'll know you're using one. A blank lens is a privacy feature as well as a focus feature. ([iTWire](https://itwire.com/your-it-news/home-it/review-rokid-ai-glasses-makes-ai-glasses-genuinely-useful))
- **Pitch-day changes are risky.** Pitch training given on competition day improved pitches but disrupted delivery in the short term (271 entrepreneurs). The study didn't test settings or a day-before cutoff, so "lock settings before pitch day" is our own call. ([Clingingsmith, Drover & Shane 2023](https://ideas.repec.org/a/kap/sbusec/v60y2023i3d10.1007_s11187-022-00619-4.html))

### What this changes in Subtext
| Today | What the research says | Plan |
|---|---|---|
| A cue after **1.0 s** of silence (`speech-service/src/live/pause.ts:88`) | Deliberate pauses are good pitching, so 1 s may fire on purposeful pauses (weak) | **Setting, 1–3 s**, starting at 1.5 s. Adhvik's real pitch test sets the default. |
| No gap between different cues. The lens won't repeat an *identical* cue within 30 s (`glasses-rokid/lib/g2/model.ts` REPEAT_COOLDOWN_MS). The server's 30 s `COOLDOWN_MS` only applies after a dismiss, which Rokid never sends. | Presentation Trainer waited at least 6 s after the last cue was hidden | **New: a minimum gap, default 6 s, counted from when the last cue was hidden.** |
| Cue text up to the full 456 px line ("The ask · two introductions") | Put the key word first; no source tested a word limit | **Setting: short cues (≤ 4 words, key word first, on by default).** The 4-word limit is our choice. |
| A cue stays up until a pause, the point being said, or a newer cue | Rhema showed single words for 3 s; our cues are longer | **Setting: auto-hide after N s** (default 8 s, a guess; try 5 s on the device). It also stands in for the double-tap recall, which Rokid won't let us catch. |
| No pace or filler feedback | Fillers hurt at about 12 a minute. Microsoft suggests 100–165 wpm. Live meters distract. | **Review only:** wpm per section and fillers per minute. An optional "SLOWER" cue, off by default. |
| TIME fires when you're behind plan or the closing section is at risk, never in the last section (`session.ts:859-878`) | Competitions warn near the end | **Setting** for today's rule, plus **fixed warnings** at 1:00 / 0:30 / 0:00 as a new rule (P2) |

### What other speaking tools let users change
- **Teleprompters** (Even G2 Teleprompt, RayNeo, PromptSmart, Teleprompter.com, BIGVU): text size, lines, brightness, display height, countdown, follow-voice versus fixed speed, cue markers, a remote or teammate control.
- **Speech coaches** (PowerPoint Speaker Coach, Yoodli, Speeko, Orai):
  - a pace target (Microsoft: 100–165 wpm);
  - filler counts (Yoodli's blog: under 3 % of words is normal);
  - a custom filler list (Speeko only);
  - real-time versus report-only;
  - which metrics to show.
- **Our differentiators:** per-cue-type switches, the wait before a cue, short-cue mode, a cue log on the transcript, a lens preview on the phone, presets, and blank-by-default.

([Even Realities display docs](https://hub.evenrealities.com/docs/build/display); [RayNeo](https://www.rayneo.com/blogs/news/smart-glasses-teleprompter-backup-controls-scrolling); [Teleprompter.com](https://www.teleprompter.com/platform-features); [Speeko fillers](https://www.speeko.co/help/add-custom-fillers); [Yoodli fillers](https://yoodli.ai/blog/how-to-stop-using-filler-words))

---

## 3. What we have today

**Cues.**
- **The main line:** the first rule not cooling down wins (`speech-service/src/live/session.ts:725-736`):
  1. CHECK (wrong number)
  2. ANSWER (judge's question)
  3. finish (the rest of a point or its number, labelled like "DECK · SLIDE 3")
  4. BACK TO
  5. detail
  6. SKIPPED
  7. YOUR ANSWER (a deferred question) or NEXT
- **The status line,** separately (`session.ts:859-885`): TIME, then HANDOFF.
- **Teammate notes are not server cues.** notes-service sends them to the glasses over its `/relay` socket, which the G2 app uses (`glasses-app/src/transport/notes-client.ts`). The Rokid page never connects to it.
- **Statuses:** Ready, Connecting, Service offline, Listening, Reconnecting, Mic disconnected, Cues offline, Cues limited, and "Ended · review on phone".

**The review** (`speech-service/src/review/review.ts`): strengths, answered and open questions, missed points (including wrong numbers), time per section, and the transcript.

**In the data but not shown** (cheap to add): words per minute, the number and length of pauses (`session.pauses`), the cue history (what showed, when, whether the speaker recovered), time from question to answer, and planned time per section even without a time limit.
- **Filler counts need one server change first.** Deepgram drops "um" and "uh" unless `filler_words: 'true'` is set (`speech-service/src/live/transcriber.ts`). After that, check that cue matching still works, then redeploy (needs Abhi's OK).

**The phone page** (`glasses-app/src/phone/`): the pitches list, New pitch, the Deck · What it learned · Start tabs, Team, Facts that disagree, Live, Review, plus `?dev=1` extras.
- **In a plain phone browser the page is in rehearse mode today.** The Start tab says Rehearse and uses the phone's own microphone. **Over http on the LAN the browser blocks that microphone, so Rehearse only works on the laptop** (localhost).
- **Already settable on the phone:**
  - title, presenters and wearer;
  - who presents each section;
  - the time limit and section budgets;
  - per point: edit its text or remove it (What it learned);
  - which value to use when facts disagree.

  Everything else is hard-coded or an environment variable. The committed glasses page even has `DEBUG = true`.

**Doesn't work on Rokid yet:**
1. The phone can't start, see or end a glasses pitch.
2. The review never reaches the phone. Speech-service sends it only to the glasses' socket (`speech-service/src/server.ts:166`). notes-service already stores reviews (`PUT/GET /sessions/:id/review`, `notes-service/src/api.ts:273-290`), but it drops one for a session it doesn't know (`notes-service/src/prep.ts:239`). Today only the G2 path creates that session record.
3. Opening the glasses page starts a pitch at once; there is no standby. Closing it sends `session_end`, so a double tap (Rokid's back) ends the pitch.
4. Teammate notes never reach the Rokid lens.
5. **The laptop talks to the wrong server for Rokid.** `npm run demo:up` starts a local speech-service, and notes-service's `NOTES_PREP_URL` defaults to it (`notes-service/src/config.ts:78-79`). So the phone prepares talks on the laptop, while the glasses connect to Railway.

---

## 4. The customization catalogue

Each setting is per pitch, with "save as my default". The priority (Pri) column: **P0** is needed for the demo, **P1** if there's time, **P2** is a stretch. **Effort:**
- *param*: the option exists but isn't wired;
- *refactor*: a constant becomes a setting;
- *new*: new behaviour.

### Lens (how it looks)
All lens settings arrive at runtime (section 6). The page's `<style>` block never changes; settings switch pre-declared classes through `setData`, the way `lensStyle` already works.

| Setting | Options (default) | Where | Effort | Pri |
|---|---|---|---|---|
| Text size | Normal / Large / Extra large (Normal: 24 px cue, 13 px label, below Google's 18 px minimum, so check on the device) | glasses: size classes, **plus the same size passed to `lib/fit.ts` FONTS** so cues are shortened to the real width instead of clipped | refactor | P0 |
| Status line | Always / Only when something's wrong (Mic disconnected, Reconnecting, Time up) (**Only when wrong**). Today "Listening" keeps the lens from ever being blank. | glasses `lib/lines.ts` | refactor | P0 |
| Faint lines | Normal / Brighter for bright rooms (40 / 60 / 100 %) | glasses `lib/lines.ts` opacity classes | refactor | P0 |
| Auto-hide a cue after | Never / 5 / 8 / 15 s (8 s, a guess) | glasses page timer | new | P0 |
| Debug line | Off / On (**Off**; the committed page has `DEBUG = true`) | glasses `DEBUG` | refactor | P0 |
| Position | Bottom / Middle / Top (Bottom) | glasses `LENS_HEIGHT` | refactor | P1 |
| Lines shown | Cue only / cue + label / all four (all) | glasses page | refactor | P1 |
| Slide number on the label | On / Off (On), e.g. "NEXT · SLIDE 4" or "NEXT" | glasses `compactLabel` | refactor | P1 |
| Short cues | On, ≤ 4 words, key word first (On) | server and `lib/fit.ts` | new | P1 |
| Preview | A live 480 × 352 mock of the lens on the phone | phone (reuse `lensPreview` in `look.ts`) | new | P0 |

### Cues (what shows and when)
| Setting | Options (default) | Where | Effort | Pri |
|---|---|---|---|---|
| Cue types | Switches: NEXT, BACK TO, SKIPPED, FINISH (the rest of your point or its number), ANSWER, YOUR ANSWER, CHECK, TIME, HANDOFF, teammate notes (all on) | **server:** drop switched-off rules in `desiredMain` / `desiredStatus` so the next rule still gets the pause. Filtering on the glasses would leave that pause blank, mark the cue as shown, and credit it in the review. | refactor | P0 |
| Wait before a cue | 1.0 / 1.5 / 2 / 3 s (1.5 s, to confirm on the device) | speech-service `pause.thresholdMs`. `SessionDeps.pause` exists, but `server.ts` startSession never passes it. | param | P0 |
| Background noise | Quiet room / Normal / Noisy hall (Normal: VAD min RMS 300, ratio 3) | speech-service `SessionDeps.vad`, also not passed today | param | P1 |
| Minimum gap between cues | 0 / 6 / 10 / 20 s after the last cue was hidden (6 s) | speech-service | new | P1 |
| Repeat cooldown | 15 / 30 / 60 s (30 s) | glasses: pass `cooldownMs` to `new SessionModel()` in `glasses-rokid/lib/live.ts` (the option exists) | param | P1 |
| Quiet start | No cues in the first 0 / 15 / 30 s (0) | speech-service | new | P2 |
| Answer help | Show the deck fact / say "not in your deck" / off (fact) | speech-service ANSWER rule | refactor | P2 |

### Timing
| Setting | Options (default) | Where | Effort | Pri |
|---|---|---|---|---|
| Time limit, section budgets, who presents what | as today | notes-service | exists | — |
| Time cues | Off / Near the end only / Behind plan or near the end (as today) | speech-service TIME rule (`session.ts:859-878`): a switch for its "late" half | refactor | P1 |
| Fixed warnings | 1:00 / 0:30 / 0:00 left, each on or off (all off) | speech-service, a new rule beside TIME | new | P2 |
| Countdown before start | Off / 3 / 5 s on the lens (3 s) | glasses page | new | P2 |
| Pace cue | Off / "SLOWER" above 165 wpm for 20 s, at most once a minute (Off) | speech-service | new | P2 |

### Controls
| Setting | Options (default) | Where | Effort | Pri |
|---|---|---|---|---|
| A tap on the glasses | Hides the cue / Does nothing (Hides) | glasses `lib/taps.ts` | refactor | P0 |
| End and recall | Always on the phone; Rokid's double tap is the system back | phone | new | P0 |
| Q&A mode | A live-screen button: from now on only ANSWER, YOUR ANSWER and CHECK | phone → `settings_update` | new | P1 |
| Block "Hi Rokid" during a pitch | On / Off (On) | glasses `WAKE_GUARD` | refactor | P1 |

### Review (what you see after)
| Setting | Options (default) | Where | Effort | Pri |
|---|---|---|---|---|
| Sections shown | A switch per section (all) | phone | new | P1 |
| Pace target | 100–165 wpm (Microsoft) / custom (100–165) | phone, from transcript times | new | P1 |
| Filler words | Sounds (um, uh, er) counted apart from words (like, so, you know, I mean), plus your own | needs Deepgram `filler_words` first (section 3) | new | P1 |
| Cue log | On the transcript: what showed, when, and whether you recovered (On) | server cue history | new | P1 |

### Privacy and accessibility
| Setting | Options (default) | Where | Effort | Pri |
|---|---|---|---|---|
| Keep the transcript | Keep / Delete after review (Keep) | notes-service | new | P2 |
| Phone font | System / Dyslexia-friendly (Lexend) / Larger (System) | phone | new | P2 |
| Contrast and motion | High contrast, reduce motion (Off) | phone | new | P2 |

**Left out on purpose:**
- the AI model, keys and server limits (environment only);
- the microphone mode (until Adhvik's far-field test);
- audio cues (rated more distracting in a small pilot);
- haptic cues (untested here, and iOS has no web vibration);
- live meters on the lens.

### 4a. How the Settings tab looks (keeping it clean)
- **The lens preview stays at the top** while you scroll, and plays a sample cue whenever a setting changes.
- **Three presets as big buttons.** Most students stop here; presets are just named sets of values.

  | Preset | Wait | Gap | Auto-hide | Cue types | Time cues | SLOWER |
  |---|---|---|---|---|---|---|
  | **Calm** | 2 s | 10 s | 5 s | NEXT, ANSWER, CHECK, TIME | near the end only | off |
  | **Standard** | the defaults in the tables above | | | | | |
  | **Coach me** (rehearsal) | 1 s | 6 s | 8 s | all | all | on |

- **Four folded groups: Lens, Cues, Timing, Controls.** Each row gets one line saying what it does. Review, privacy and accessibility go under "More", as Team does today. About 30 rows don't need a search box.
- **Changes are visible.** A dot marks any setting changed from its preset, and the header says, for example, "Standard · 2 changes".
- **Reset to preset** at the bottom of each group, plus **Reset all** with an undo.
- **Lock for pitch day.** When it's on, the rows are read-only and Start shows "Settings locked". Unlocking asks once.

---

## 5. New features worth adding (beyond settings), ranked

| # | Feature | Why | Effort | Pri |
|---|---|---|---|---|
| 1 | **Run the glasses from the phone:** Start, End, a live mirror of the lens, Hide and Show cue | The glasses can't end a pitch or recall a cue: Rokid's double tap is the system back, and swipes don't arrive | M | P0 |
| 1b | **Start picks its mode.** If the glasses said hello in the last 30 s, the button reads "Start on the glasses". If not, it reads "Glasses not connected" and offers How to connect, or Rehearse on the laptop (localhost, where the mic works). It never starts a phone-mic session over http. | Today Start means Rehearse on the phone's mic, which fails over http | S | P0 |
| 2 | **The review comes back to the phone** after a glasses pitch | The review is the payoff, and today it's lost | S | P0 |
| 3 | **Settings tab with presets and a lens preview** (section 4a) | The ask: "as customizable as possible", and clean | M | P0 |
| 4 | **Practice mode with judge questions:** about 5 likely questions from the deck, read aloud by the phone (`speechSynthesis`) so the glasses' mic hears them and ANSWER cues fire | Q&A is the #2 problem; rehearsal has the firmest evidence; shows the glasses' role | S–M | P1 |
| 5 | **Coach or teammate note from the live screen.** Either connect the Rokid page to notes-service `/relay` (reuses the G2 code), or send notes over the section 6 relay | Silent coaching is a glasses-only experience | S | P1 |
| 6 | **Review metrics:** wpm per section, fillers per minute, cue log, time from question to answer | Mostly in the data already; fillers need the Deepgram change | S | P1 |
| 7 | **Try the sample pitch:** one button makes the Campus Crate talk (2:00 limit, Standard preset). First open shows a 3-step card: phone on the laptop's Wi-Fi (QR) → "Hi Rokid, open Subtext" → Start. | Demo clarity (10 %) and reliable start to finish (30 %); the sample already ships | S | P1 |
| 8 | **Rehearsal history:** compare runs (time, misses, fillers) | Improvement over rehearsals is what coaches sell | S | P2 |
| 9 | **Home-screen shortcut** (manifest and icon) | Feels like an app. Over plain http, Android only adds a shortcut; iOS 26 opens home-screen sites as web apps (untested over http). | S | P2 |

**Phone page limits over plain `http://` on the LAN:**
- Wake lock and service workers need https, so set the phone's Auto-Lock to Never for the demo.
- The Rokid path doesn't need the phone's microphone. Rehearse does, so Rehearse runs on the laptop only.
- An https page calling `http://…:8790` would be blocked as mixed content. Stay on http, or proxy the API through Vite if a tunnel is ever used.

---

## 6. How settings and control travel

**First, a setup fix (before any Rokid work).** Point the laptop's notes-service at Railway, so the phone prepares talks on the same server the glasses use:
- set `NOTES_PREP_URL=wss://<railway domain>/prep` and `NOTES_PREP_TOKEN` (Railway's `SUBTEXT_TOKEN`) in `notes-service/.env`;
- make `demo:up` skip the local speech-service when `NOTES_PREP_URL` is set.

```
 Phone page ──REST, polls──► notes-service (laptop) ══ PrepLink wss, both ways ══► speech-service (Railway) ◄══ wss /session ══ Glasses page
             (phone_token)    run state, session rows,   (NOTES_PREP_URL + TOKEN)    one "glasses" slot,                      standby, then
                              reviews, settings                                       copies session output to notes          the pitch
```

- **notes-service is the phone's only backend.** The phone never holds the speech-service token. notes-service already keeps a reconnecting, authorised socket to speech-service (`PrepLink`, `notes-service/src/prep.ts`); it gets used in both directions.
- **Standby on the glasses.** Opening Subtext no longer starts a pitch:
  - `LiveSession` gets a standby phase. It opens the same `/session` socket, with the same retries, and sends `device_hello` (agent version, battery, screen size, and whether it supports settings).
  - The lens shows "Ready · start on your phone".
  - On `device_start {talk_id, session_id, settings}`, it sends `session_start` with that `session_id` (`LiveOptions.sessionId` exists) and starts the mic.
  - `LIVE.talkId` stays only as the simulator fallback.
- **One glasses slot.** Every client shares one token, so speech-service can't tell owners apart. It keeps a single "glasses" socket, the last one to send `device_hello`, and reports `device_status {connected}` when that socket opens or closes. One pair of glasses is enough for the demo.
- **notes-service makes the `session_id`** in `device_start`, so the mirror and the review match the Start it sent.
- **The way back.** For a live session, speech-service sends a copy of everything it sends the glasses (`cue_*`, `pause_*`, `service_status`, `session_review`) plus `device_status` to notes-service's PrepLink socket. notes-service:
  - creates the session row on Start, so the existing `putReview` accepts the review;
  - feeds the copies through the same G2 `SessionModel` the phone already uses;
  - serves `GET /talks/:id/glasses` → `{connected, phase, session_id, lens, status, review_ready}`.

  The phone polls that endpoint every 500 ms on the Live screen, as `live.ts` already redraws.
- **Settings travel once.** notes-service puts the whole settings object in `device_start`. The glasses apply the lens part and copy the object into `session_start.settings` (an extra field passes the shared validator). Speech-service reads the server part (pause, VAD, gap, cue types, time cues) in `startSession` and maps it into `SessionDeps`, clamped by one `normalizeSettings()`. Nothing is echoed back.
  - Changing a setting mid-pitch (`settings_update`, Q&A mode) is P1. Until then, change means End, then Start again.
- **One pitch at a time.** notes-service keeps a run state per talk: idle, starting, live or ending.
  - **Start is refused** ("a pitch is already running") unless the state is idle and the glasses are connected.
  - **A repeated `device_start`** with the same `session_id` is ignored.
  - **No `session_start` within 10 s:** the phone shows "Glasses didn't start. Is Subtext open?" and the state returns to idle.
  - **A second phone** sees the same state.
- **Who may end a pitch.** There's one shared token and no owners, and none are planned. End sends `device_end` to the glasses. If no review arrives within 5 s (the glasses are offline), notes-service sends `session_end` for that `session_id` itself, which `server.ts:221-224` allows.
- **A reopened glasses page does not rejoin** (cut for Dec 20). Closing Subtext still ends the pitch cleanly, and the review still reaches the phone. The reopened page says hello, and the phone shows "Glasses closed, pitch ended" and offers Start again.
- **Contract work.** The new types go in `docs/contract.md` (section 4, or a new 8c, following the section 9 rule). Each one also needs:
  - a `REQUIRED` entry in `glasses-app/src/contract/validate.ts`. Unknown types are rejected both ways, and speech-service's `emit()` drops invalid messages silently;
  - a type in `events.ts`;
  - the `INBOUND` set in `speech-service/src/server.ts`;
  - `npm run sync-g2` for the Rokid copy;
  - the G2 app's tests, since it shares the contract.

| Message | Path | Purpose |
|---|---|---|
| `device_hello` | glasses → server | Open and ready; version, battery, screen, settings support |
| `device_start {talk_id, session_id, settings}` | phone → notes → server → glasses | Start this pitch with these settings |
| `device_end` | phone → notes → server → glasses | End the pitch |
| `lens_action {hide \| show}` | phone → notes → server → glasses | Hide or recall a cue |
| `device_status` and copies of session output | server → notes | Connected or not, the live mirror, the review |

### 6a. What the phone shows when something's off (P0, small)
| Situation | Phone shows |
|---|---|
| **No glasses** | "Glasses not connected · open Subtext on the glasses". Start is disabled; Rehearse on the laptop is offered. |
| **Glasses drop mid-pitch** | "Glasses reconnecting · the pitch keeps running". After 60 s: "Lost the glasses · End now to keep the review". |
| **The laptop can't reach speech-service** | "Cue server unreachable", with Retry |
| **After End** | "Building your review…" until it arrives. After 30 s: "Review not ready · check again". |
| **An old glasses build** (no settings support in its hello) | "These glasses ignore lens settings · update the agent" |

---

## 7. Order of work

| When | Abhi | Adhvik |
|---|---|---|
| **Wed Dec 17** | <ol><li>Agree the section 6 messages and his two jobs with Adhvik.</li><li>The setup fix (notes-service → Railway).</li><li>speech-service: `device_*` routing, the glasses slot, copying output to notes, settings mapped into `SessionDeps` (+ tests with a fake glasses socket).</li><li>notes-service: PrepLink both ways, session row on Start, review stored, `GET /talks/:id/glasses`.</li><li>Check-in by 10 PM.</li><li>**Redeploy speech-service tonight (needs Abhi's OK)**, so Adhvik can test on Dec 18.</li></ol> | Key probe, real pitch (with Abhi's OK), readability (try Large). Starts the glasses standby and `device_*`. |
| **Thu Dec 18** | <ol><li>Phone, P0 first: Start picks its mode, End, review on the phone, error states.</li><li>Then the Settings tab with presets and preview, and the live mirror.</li></ol> Second redeploy only if a bug needs it. | Standby, Start and End on the real device against the Dec 17 server, then the lens settings. Device checklist below. |
| **Fri Dec 19** | P1: practice mode, coach note, review metrics, sample pitch card, more settings. Full rehearsal; record the video. **No deploys after today.** | Full rehearsal on the device; footage through the lens. |
| **Sat Dec 20** | Buffer. Description, deck (with a teleprompter comparison slide), recorded pitch. Submit by 11:59 PM ET. | Buffer, retakes. |

**If time runs short:** cut the live mirror and mid-pitch settings first. Start, End and the review on the phone, plus the P0 settings, are the demo.

**Testing the settings:**
1. **speech-service:** unit tests for `normalizeSettings()` (clamps every number, fills defaults), plus one test per server setting showing it changes the outcome:
   - with a 2 s wait, no cue fires at 1.5 s;
   - with a 10 s gap, a second cue at 8 s is blocked;
   - with a cue type switched off, the next rule wins.
2. **glasses-rokid:** `lib/` tests with a fake clock for auto-hide, the status-line option, and text size against `fit.ts`. `ink-syntax.test.ts` must pass.
3. **phone:** each preset maps to the values in section 4a.
4. **Device checklist (Adhvik, Dec 18):** change text size, the status line, a cue type and auto-hide on the phone; confirm each on the lens; record the results in `step6-selftest.md`.

---

## 8. Video storyboard (about 2:20; real device, unedited timing)

| Time | Shot |
|---|---|
| 0:00–0:08 | Hook: a student blanks mid-pitch and looks down at phone notes. Title. |
| 0:08–0:22 | Phone: upload the deck → what it learned → **Settings**: a preset, then text size, with the lens preview |
| 0:22–0:40 | "Hi Rokid, open Subtext". The lens shows "Ready · start on your phone", the phone shows "Glasses connected", then Start. Split screen of the speaker and the lens; the lens is **blank** while they're fluent (caption it). |
| 0:40–0:55 | A pause, then **NEXT**. Eyes stay on the audience. |
| 0:55–1:10 | A wrong number, then **CHECK** with the right figure |
| 1:10–1:35 | A judge's question, then **ANSWER** from the deck |
| 1:35–1:45 | A time cue or a coach note; one tap hides it |
| 1:45–2:05 | End on the phone → review: time per section, questions, wrong numbers, missed points, cue log |
| 2:05–2:20 | Comparison card: notes (look down) vs. teleprompter (whole script, falls behind) vs. Subtext (blank, follows meaning, answers) |

**Labelled in the video and the description:**
- practice-mode questions read by the phone (a simulated judge);
- any replayed audio (SIM on the lens);
- anything said close to the wearer because of the far-field limit.

---

## 9. Don't build
- **A native app.** Rokid's phone SDK can't talk to AIUI agents, and its cloud push is China-only.
- **Catching the double tap or one-finger swipes.** Rokid's docs say the double tap is the system's back.
- **Rejoining a reopened glasses page** mid-pitch.
- **Distracting feedback:** live meters on the lens, audio cues, or several feedback types at once.
- **Web-app extras:** service workers or offline mode, push notifications, iOS haptics.
- **Full multilingual support,** accounts or logins.

## 10. Decisions for Abhi
1. **The relay** in section 6 (phone → notes-service → speech-service → glasses), with the setup fix first.
2. **Adhvik's two new jobs** (glasses standby and `device_*`, and the lens settings), or keep them yours.
3. **Settings scope for Dec 18:** the P0 rows only, or P0 + P1.
4. **The redeploy of speech-service on Dec 17,** so Adhvik can test the new flow on Dec 18.
