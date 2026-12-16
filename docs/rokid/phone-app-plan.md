# Phone app plan: one clean place to control Subtext on Rokid Glasses (December 16, 2026)

**Owner:** Abhi. Adhvik tests the glasses ([handoff.md](handoff.md)); everything here is the part his testing doesn't cover.

**Goal:** a student uses **only the phone and the glasses**, with no laptop and no rebuilding the agent. They pick a pitch, set how Subtext behaves, press Start, see what the lens shows, press End, and read the review, all on the phone.

**Status:** this is a plan. Nothing here is built yet.

---

## 1. What we found (research, December 16)

### Rokid gives us no phone-side control of an AIUI agent
- **Hi Rokid has no settings page for an agent**, and agents have no storage shared with the phone. Storage is "scoped to the agent" (AIUI docs `0-guide/basic/storage`). The docs also say there's "no public API for … peer-to-peer communication" (`0-guide/basic/network/lan`).
- **Rokid's phone SDK (CXR-L)** does work with Hi Rokid, at least on Android. But it can't talk to an AIUI agent:
  - it either draws its own Android-style layouts on the glasses, or launches a **native Android app on the glasses** (CXR-S);
  - custom commands and key events reach the phone only through that native app;
  - iOS with Hi Rokid is unconfirmed.

  Using it would mean rewriting Subtext outside AIUI. **Not feasible by Dec 20.**
- **Cloud push exists** (`documentation/5-cloud/`): a server can send a notification that opens one of our pages with parameters, or leave one cached message the page reads once. It needs a developer secret key and the user's Rokid account id, and account authorization is documented as China-only. **Stretch goal at most.**
- **Pages can take launch parameters.** A page's `schema.data` lets Rokid's voice assistant open it with arguments, which arrive in `onLoad(query)`. Cheap to add, and useful as a fallback.

### The touch strip can't carry the controls
- Rokid's native-app docs (CXR-S, Buttons) say a **double tap "cannot be intercepted; this is the back/exit action"**, and a long press starts the assistant. Only **two-finger** swipes are documented.
- That matches the device today: the double tap closed our page, and swipes never arrived.
- So **recall and End can't rely on the glasses.** A single tap (`Enter`) is the one gesture we can count on. Everything else moves to the phone.

### Our own code: the phone can't see or steer a Rokid pitch today
- The phone app (`glasses-app/src/phone/`) was built for the Even G2, where the phone and the lens are **one web page**. Start, End, the live screen and forwarding the review all happen inside that page (`glasses-app/src/main.ts`, lines 200–332).
- On Rokid, the glasses open **their own** socket to speech-service:
  - speech-service sends cues and the review **only to that socket** (`speech-service/src/server.ts`, line 166);
  - the agent never contacts notes-service, so no session is recorded, no review is saved, and Telegram notes aren't relayed;
  - `POST /v0/messages` accepts only prep messages.
- **The phone app needs the laptop.** It's served by the Vite dev server on the same Wi-Fi (`npm run phone-setup` prints a QR), and notes-service runs on the laptop. Nothing is hosted.
- **Almost no behaviour is a setting.** The time limit, presenters and section budgets are editable on the phone. Everything else is hard-coded or an environment variable:
  - the 1 s pause before a cue (`speech-service/src/live/pause.ts:88`);
  - the 30 s cue cooldown (`live/session.ts:154`);
  - which cue types show;
  - the lens text and position, the debug line, and the wake guard (constants at the top of `glasses-rokid/pages/cue/index.ink`);
  - which pitch the glasses run (baked in at build time).

---

## 2. The design: speech-service as the relay

The glasses already keep a `wss://` socket to speech-service on Railway, proven on the device: through the phone over Bluetooth, header auth, held 3 minutes. So the server can be the bridge:

```
 Phone app (hosted, https)  ──wss /control──►  speech-service (Railway)  ◄──wss /session──  Glasses agent
   pick pitch, settings,                        holds: the linked glasses,                     opens on "Hi Rokid,
   Start / End, live view,                      settings per talk, live                        open Subtext", waits
   hide / recall, review                        session, last review                           for Start, shows cues
```

**The flow:**
1. **Open Subtext on the glasses.** The page connects and says hello: agent version, battery, screen size. The lens shows **"Ready · start on your phone"**. No session starts and nothing is transcribed, so it costs nothing.
2. **The phone shows "Glasses connected · 82 %".** The student picks a pitch, checks the settings and presses **Start**.
3. **The server tells the glasses** to start talk X with these settings. The glasses send `session_start` exactly as today, and the cues flow.
4. **The phone's live screen mirrors the lens:**
   - the same cue, the timer and time left;
   - **Hide / Show cue** buttons, replacing the double tap;
   - **End**, replacing swipe-twice.
5. **End.** The server ends the session and the glasses show "Ended · review on phone". The server keeps the review, and the phone fetches it and shows the review screen.

**Security:**
- The same `SUBTEXT_TOKEN` guards `/control`. The phone stores it once, through a link or QR from the laptop, just as `phone_token` works today.
- One token is one owner, which is enough for the hackathon.
- Speech-service already applies `session_end` from any authorised socket with no ownership check. The new control channel should add a proper owner check instead of relying on that.

**Contract:** the new messages go into `docs/contract.md` first (section 9). Suggested names:

| Message | Direction | Purpose |
|---|---|---|
| `device_hello` | glasses → server | Linked; reports version, battery, page size |
| `device_status` | server → phone | Glasses connected or lost, battery, the lens state |
| `device_start {talk_id, settings}` | phone → server → glasses | Start this pitch with these settings |
| `device_end` | phone → server → glasses | End the pitch |
| `lens_action {hide \| show}` | phone → server → glasses | Hide or recall a cue |
| `settings_update` | phone → server (→ glasses if live) | Change settings, applied at once if a pitch is running |
| `cue_*`, `session_review` | server → phone (mirror) | The live view and the review |

---

## 3. The phone app: screens

**The bar:** clean, one column, big touch targets, and one primary action per screen. These are the existing phone screens, tidied, plus three new ones.

| Screen | What's on it | New or existing |
|---|---|---|
| **Home** | The glasses card (connected or not, battery, "Open Subtext on your glasses" if not connected), your pitches, + New pitch | Existing list, **new glasses card** |
| **New pitch** | Name, upload the deck, or try the sample | Existing |
| **Pitch** | Tabs: Deck · What it learned · **Settings** · Start | Existing, **plus a Settings tab** |
| **Settings** (per pitch, with a "use for all pitches" toggle) | See section 4 | **New** |
| **Start** | Glasses status, the privacy line, **Start on glasses** (disabled until linked) | Existing, rewired |
| **Live** | A mirror of the lens, the timer and time left, Hide / Show cue, **End** (hold to confirm), the connection state | Existing screen, **new data source** |
| **Review** | Time per section, questions answered or open, wrong numbers, missed points, transcript | Existing, **fed by the server** |
| **Glasses** (from the home card) | Linked yes or no, agent version, battery, last seen, **Send a test cue** (to check readability), lens size preview | **New** |

---

## 4. Settings the phone controls

Only settings whose behaviour we can actually change in our own code (no Rokid API needed):

| Group | Setting | Default | Where it takes effect |
|---|---|---|---|
| **Pitch** | Time limit; section budgets; presenters and who wears the glasses | as today | notes-service (exists) |
| **Cues** | Which cue types show: NEXT, ANSWER, CHECK (wrong number), BACK TO, TIME, teammate notes | all on | glasses (filter) or server |
| | Wait before a cue: 0.8 / 1.0 / 1.5 / 2 s of silence | 1.0 s | speech-service pause detector (per session) |
| | Quiet time between cues | 30 s | speech-service cooldown (per session) |
| | Time warnings: at 1 min left / 30 s left / off | 1 min | speech-service timing rule |
| **Lens** | Text size: normal / large | normal | glasses page |
| | Position: bottom / top | bottom | glasses page (`LENS_HEIGHT`) |
| | Dim lines: normal / brighter (for bright rooms) | normal | glasses page (opacity steps) |
| | Hide a cue on its own after: never / 5 / 10 s | 10 s | glasses page. Matters because recall now lives on the phone. |
| | Debug line | off | glasses page (`DEBUG`) |
| **Controls** | A tap on the glasses: hides the cue (or does nothing) | hides | glasses page |
| | Block "Hi Rokid" during a pitch | on | glasses page (`WAKE_GUARD`) |
| **Privacy** | Opt out of Deepgram model improvement | on | already on server-wide (`DEEPGRAM_MIP_OPT_OUT`) |

Left out on purpose: the mic mode (wearer versus room) until Adhvik's test 5 shows whether far-field works, and anything that only an environment variable should change (models, limits, keys).

---

## 5. Everything Adhvik's testing doesn't cover

| # | Work | Area | Size |
|---|---|---|---|
| 1 | **The relay:** `/control` socket, linking the glasses, start and end from the phone, cue mirror, keeping the last review per talk (+ tests) | speech-service | M |
| 2 | **Settings model:** stored per talk and default, validated, applied per session (pause, cooldown, time warnings, cue filter) (+ tests) | speech-service, notes-service | M |
| 3 | **The glasses side of the relay:** a `lib/remote.ts` module (hello, wait for Start, apply settings, hide or show, end) with unit tests. Adhvik then runs it on the device. | glasses-rokid | M |
| 4 | **Phone screens:** glasses card, Settings tab, Glasses screen, Live and Review rewired to the server | glasses-app/src/phone | M |
| 5 | **The review reaches the phone and is saved** (notes-service stores it as it does for G2) | notes-service, phone | S |
| 6 | **Hosting, so no laptop is needed:** build the phone app and serve it over https. Deploy notes-service on Railway (card 09). Needs your OK, a `NOTES_OWNER_TOKEN` and about $1–2 a month. | deploy | S–M |
| 7 | **Install on the home screen** (web app manifest and icon), so it opens like an app | glasses-app | S |
| 8 | **Voice launch with a pitch:** `schema.data` on the cue page, so "open Subtext for my demo day pitch" can pass a talk | glasses-rokid | S, stretch |
| 9 | **Submission:** check-in (Dec 17), demo video script, the deck with a teleprompter slide, description, known limits | docs | M |
| 10 | **Tell Adhvik** that the double tap can't be intercepted (Rokid's own docs), so he doesn't spend time trying | — | done in [handoff.md](handoff.md) |

**Already done, not repeated:** deck upload and extraction, what it learned, the review layout, Telegram notes, conflicts.

---

## 6. Order and dates

| When | What | Done when |
|---|---|---|
| **Wed Dec 17** | Check-in submitted (10 PM). Contract messages agreed. Relay (1) and glasses module (3) built and unit-tested. | The phone in a desktop browser starts and ends a pitch in aix preview, with the review back on the phone |
| **Thu Dec 18** | Settings (2), phone screens (4), review saved (5). Redeploy speech-service (**needs your OK**). Adhvik puts the new agent on the glasses. | A full pitch on the real glasses, controlled from the phone |
| **Fri Dec 19** | Hosting (6, **needs your OK**), home-screen install (7), polish. Rehearsal and recording the video. | Works with the laptop closed |
| **Sat Dec 20** | Buffer, submission (9). Stretch: (8). | Submitted by 11:59 PM ET |

**Fallback if time runs out:** keep the phone on the laptop's Wi-Fi as today and skip (6) and (7). Items 1–5 are what make the demo work on the real glasses.

---

## 7. Decisions for Abhi

1. **Approve the relay design** (section 2): speech-service bridges the phone and the glasses.
2. **Hosting:** deploy notes-service and the phone app on Railway (about $1–2 a month, plus a new `NOTES_OWNER_TOKEN`), or demo with the laptop.
3. **Settings scope:** all of section 4, or only Cues plus Lens size and position.
