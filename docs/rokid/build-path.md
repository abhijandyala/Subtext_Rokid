# Subtext on Rokid Glasses: which build path

Decision document for the Rokid Glasses Hackathon (final submission **December 17, 2026, 11:59 PM ET**). Written December 4, 2026, from [aiui-notes.md](aiui-notes.md); every Rokid fact below is cited there with its doc page. **Status: approved by Abhi on December 4, 2026: path A, with B kept as the fallback. Step 1 finished December 4: the hello-lens skeleton runs in AIUI Studio's simulator. Step 2 finished December 4: every cue type is drawn on the Rokid lens and driven by the temple controls, in aix preview and in Studio's simulator.**

## What has to happen, in any path

A student pitches with the glasses on. Our speech service hears the pitch (and the judges), our cue engine decides what to show at each pause, and the lens shows one short cue. The student taps to hide it and double taps to bring it back. The phone app handles setup (the deck, the talk, the teammates) exactly as it does today.

What already exists and carries over unchanged:
- **speech-service**: WebSocket session, binary audio frames (32-byte header + PCM s16le 16 kHz mono), Deepgram nova-3 streaming with keyterms, cue engine (NEXT, ANSWER, CHECK, BACK TO, TIME), review.
- **notes-service**: talks, decks, teammates, Telegram notes.
- **glasses-app phone web app**: setup screens, review screens, and **Rehearse mode** (`bridge/browser-mic.ts`), which records the phone or laptop's own mic and sends it "in the glasses' format, 16 kHz mono PCM s16le, so the speech service can't tell the difference".
- **Session logic**: `session/derive.ts` (state to lens view), `LensView`, dismiss, recall and the exit flow, all independent of the device.

What's new for Rokid in every path: an **AIUI agent** (an immersive full-screen page, `_blank`) that draws the cues and reads taps, plus the backend deployed somewhere the glasses can reach (**the Railway "subtext" project**; no LAN access). (aiui-notes: Basics, Q2, Q3, Q4)

## The three paths

### (A) The agent records the mic and draws the cues

The cue page opens the glasses' microphone, streams audio up a `wss://` WebSocket to our speech service, and gets cues back on the same socket to draw.

**What works (from the docs):**
- **Mic:** `wx.media.getRecorderManager().start()` gives **raw PCM, 16 kHz, mono, 250 ms chunks** by default. That's our wire format, so we only add our 32-byte header. Permission is `RECORD_AUDIO`. Capture works in the `_blank` full-screen target. (Q1)
- **Network:** `wx.connectSocket({ url: 'wss://…', header: { Authorization } })` keeps a two-way socket open for the life of the page. With no Wi-Fi, requests **automatically go through the phone** (Hi Rokid over Bluetooth). (Q2)
- **Display and input:** `<text>` lines + `setData`, 480 × 352, green opacity steps; `Enter` (tap), `GlobalHook` (temple button), arrows, `Backspace`. (Q3, Q4)
- Rokid's own `realtime-voice-intelligence` sample does live mic capture (far-field by default) in a page. That's proof the pattern is intended. (Q4)

**Unknown:**
- Whether a **WebSocket** (not just `fetch`) is routed through the phone with Wi-Fi off. (Q2)
- **Judge pickup:** the default `wearer` mic mode favours the wearer. `far-field` is documented on `getUserMedia`, not on the wx recorder; the fallback is `MediaRecorder` with WAV or Opus. (Q1)
- The PCM bit depth (s16 is very likely: 8,000 bytes per 250 ms).
- End-to-end delay over Bluetooth and the phone, and battery over a pitch.

**Effort:** about **4–5 days**: the agent page and input (2), the audio uplink and socket (1), deploy and integration (1), on-device tuning (1).

**Risk before December 17:**
- **Medium.** Everything is documented, but the two biggest unknowns (sockets over the phone route, judge pickup) only show up on real glasses.
- If the glasses arrive late (expected around December 8–13), there's little time to tune.
- If the WebSocket fails over the phone route, Wi-Fi on the glasses is the workaround.

### (B) The phone records the mic, the agent only draws cues

The phone runs our web app's Rehearse-mode capture and streams audio to the speech service. The Rokid agent opens its own WebSocket just to **receive** cues for the same talk and draw them.

**What works:**
- **The audio side already exists and is tested:** `bridge/browser-mic.ts` captures and downsamples to 16 kHz s16le, and the speech service accepts it.
- **The agent is simpler:** no microphone, no `RECORD_AUDIO`, only a receive socket, `setData` and taps.
- The phone mic is a known quantity, and it can be held or placed near the judges.

**Unknown and new work:**
- **The speech service must send one talk's cues to a second connection.** Today one session socket carries audio up and cues down. We'd need a "display" subscriber that joins by talk ID, plus pairing between the phone tab and the agent (a code or a talk link).
- **Phone browser limits:** a phone web page's mic generally **stops when the screen locks or the tab goes to the background** (iOS Safari in particular). The student would have to keep the phone awake and unlocked on the table during the pitch.
- Taps on the glasses must travel back to the phone's session (dismiss and recall are session state), which needs another message type, or the agent applies them locally.

**Effort:** about **4 days**: agent page and input (2, same as A), the server change to fan out cues and handle pairing (1), the tap round-trip and phone keep-awake (1).

**Risk before December 17:**
- **Medium–low technically** (no unknown Rokid audio APIs), but **weak as a product and a demo**. The hackathon video must show "the core workflow on Rokid Glasses", and "keep your phone unlocked on the table" undercuts it.
- It doesn't use Rokid's glasses mic, which Rokid's judges will notice.

### (C) The Agora voice agent handles audio

Audio goes through Agora's voice-agent product. Weiqi mentioned it at the workshop for "audio input/output".

**What works:**
- **Nothing documented:** Agora appears **nowhere** in the AIUI docs. (Q1)
- The only reference is the workshop remark and an Agora hackathon event in Seoul on December 6.

**Unknown:** everything. How an AIUI agent connects to Agora, the audio format, whether our Deepgram cue engine can sit behind it, accounts, pricing, and latency.

**Effort:** unknown. Likely **5+ days** of learning a new SDK, plus an Agora account.

**Risk before December 17:** **high.** A new third-party dependency with no docs in our hands, 13 days out. It would also replace a speech pipeline (Deepgram + keyterms + our endpointing) that already works.

## Comparison

| | A: agent records mic | B: phone records mic | C: Agora |
|---|---|---|---|
| Uses the glasses' mic | **Yes** | No | Yes (via Agora) |
| Rokid APIs documented | **Yes** (Q1–Q4) | Yes (display only) | **No** |
| Reuses our speech pipeline | **Yes, unchanged** | Yes, plus a cue fan-out | Probably not |
| New server work | Deploy only | Fan-out, pairing, tap relay | Unknown |
| Phone must stay unlocked | No | **Yes** | No |
| Hears judges | To test (`far-field`) | Yes, if the phone is near them | Unknown |
| Effort | about 4–5 days | about 4 days | 5+ days, unknown |
| Risk | Medium (device unknowns) | Medium–low tech, weak demo | High |
| Demo story | **"Just wear the glasses"** | "Glasses + phone on the table" | Unclear |

## Recommendation

**Path A, with B kept as a fallback.**

- A is the product we're pitching: wear the glasses, pitch, and cues appear. Every API it needs is in Rokid's docs, the audio arrives in the exact format our backend already takes, and Rokid's own `realtime-voice-intelligence` sample shows live mic capture in a page.
- B's audio half already exists (Rehearse mode). If A's mic or socket fails on the device, we can switch the audio source to the phone with about a day of server work (the cue fan-out) and still ship on December 17.
- C is dropped unless Weiqi replies with a strong reason.

Built so the switch is cheap: the agent's **display and input** code is the same in A and B. Only "where audio comes from" differs. So Step 2 is identical either way.

## Exact open questions

To answer on the real glasses (marked ★ = blocks path A):

1. ★ With the glasses' Wi-Fi **off**, does `wx.connectSocket('wss://…railway.app')` open and stay open through Hi Rokid? Does `navigator.connection.transport` say `proxy`? (Q2)
2. ★ Does `getRecorderManager().start({ format: 'pcm' })` give **8,000-byte** chunks every 250 ms (s16, 16 kHz, mono)? (Q1)
3. ★ Can a judge's question from about 3 m away be transcribed? Compare the wx recorder (default mode) with `getUserMedia({ audio: { microphoneMode: 'far-field' } })` → `MediaRecorder` WAV. (Q1)
4. End-to-end delay: pause → cue visible, over the phone route versus glasses Wi-Fi. Target under 1.5 s. (Q2, Q3)
5. What `event.code` do a tap, a fast double tap, a forward and a back swipe, and the function key produce? Does `preventDefault()` stop the defaults in `_blank`? (Q4) **Simulator answer (December 4):** `GlobalHook` first, then tap = `Enter`, double tap = `Backspace`, forward = `ArrowDown`, back = `ArrowUp`; `preventDefault()` on `Backspace` keeps the app open. Still to confirm on the glasses, plus the function key. (aiui-notes: Studio simulator) **Step 2:** the full cue page is built on this mapping and behaves identically in aix preview and Studio; `preventDefault()` on `Enter`, the arrows and `Backspace` works in both. **Answered on the glasses (December 16, self-test 1.0.4, [step6-selftest.md](step6-selftest.md#temple-keys-self-test-104-dec-16-2042-and-2047-utc)):** `GlobalHook` first, then tap = `Enter`; swipe forward = `ArrowRight` + `ArrowDown`; swipe back = `ArrowLeft` + `ArrowUp` (each pair within ~30 ms, so one swipe sends two arrows); double tap = a second `GlobalHook`, then `Backspace`. `preventDefault()` keeps `Enter`, `GlobalHook` and the arrows, but **not the double tap: Rokid closes Subtext on it** even when it's prevented on key-down and key-up. So recall moved to swipe back, one swipe's two arrows count once (`lib/swipe.ts`), and ending stays two swipes forward. The function key is still untested.
6. Does `onVoiceWakeup` + `preventDefault()` keep Rokid's assistant off the cue page? (Q4) **Step 2:** built (`WAKE_GUARD`), as the Events docs page describes, for voice and touch wake. Untested: neither aix preview nor our Studio run triggered a wake.
7. Readability of 24 px monospace and 13 px labels at 30° FOV and 1500 nits; characters per line. (Q3) **Step 2:** characters per line measured in aix preview and Studio (identical fonts): 31 for the 24 px cue, about 63 digits / 81 sentence characters for 13 px, 71 for 15 px (aiui-notes Q3). Readability and the device's own fonts still need the glasses.
8. Battery drain over a 5-minute pitch with mic + socket + screen on.
9. Install route: does Studio import → Package and Save → Hi Rokid "Update glasses resource" deliver our agent? Does `aix install` over ADB work, and with which cable? (Debug and ship) **Half answered:** the Studio GitHub import works once the account is linked to Hi Rokid (and in 中文 mode, for a branch-plus-folder link); `aix pack` makes a 13.90 KB, 13-file package. The sync to the glasses is untested.

To ask Rokid (already in the email to Weiqi on December 4, no reply as of the end of December 4): mic format and rate, streaming to our own server versus Agora, lens update latency, touch events, a 5-pin dev cable, and the "新建智能体失败" error. **That last one is solved:** the account wasn't linked to Hi Rokid (aiui-notes: Debug and ship).

## Step 1 result (December 4, 2026)

- **Hello-lens skeleton:** `glasses-rokid/` (commits 2d69721, 592ffa1). `aix check` 0 diagnostics, 10 unit tests pass, runs in `aix preview --dev`, packs to a 3.78 KB `subtext.aix`.
- **AIUI Studio:** imported from GitHub and **runs in Studio's simulator**. Tap hides the cue, double tap brings it back and keeps the app open, and a double tap on a showing cue exits. Two blockers were found and worked around: the account had to be linked to Hi Rokid, and Studio's English mode breaks branch-plus-folder GitHub imports (import in 中文). (aiui-notes: Debug and ship; Studio simulator)
- **Key mapping corrected:** a Rokid double tap arrives as `Backspace`, and `GlobalHook` comes before every gesture, so it can't be our recall. `lib/taps.ts` follows this now.
- **Weiqi:** no reply yet. Sihan (loan glasses): no agreement or tracking yet.

Step 2 already has its skeleton, page, input and Studio import from Step 1. What's left is below.

## Step 2: the first real lens in the simulator

**Goal:** every cue type Subtext can show, drawn correctly on the Rokid lens and driven by temple controls, in `aix preview` and in Studio's simulator. **No microphone, no server, no glasses.** Changes only `glasses-rokid/` (plus a doc note).

1. **Lens view model.** Add `glasses-rokid/lib/view.ts` with the same `LensView` shape as `glasses-app/src/lens/view.ts` (`label`, `cue`, `mate`, `status`, `focus`, `sim`). Copy it rather than import it: AIUI can't reach outside the agent folder, and our `.ts` must avoid mixed type/value imports.
2. **Lens lines.** Add `glasses-rokid/lib/lines.ts`: a pure function from `LensView` to the page's lines (label, cue, teammate, status), each with its opacity step (100/60/40 %) and a `check` flag for the CHECK outline. Unit-test it for NEXT, ANSWER, CHECK, BACK TO, TIME, teammate note, Listening and empty.
3. **Demo script.** Add `glasses-rokid/lib/demo.ts` with the frames from `glasses-app/src/lens/fixtures.ts` (`LENS_FIXTURES`) and `glance.ts` (`GLANCE_FRAMES`), in order: NEXT → ANSWER → CHECK → BACK TO → TIME → teammate note → Listening.
4. **Cue page.** Draw the label, cue, teammate and status lines from `setData`; CHECK gets a 1 px green border; each line is one line with an ellipsis. In demo mode, **Swipe forward (`ArrowDown`) / Swipe backward (`ArrowUp`)** step through the demo frames, with `preventDefault()`.
5. **Layout height.** Try anchoring the block to the bottom of 640 px (the simulator's height) versus 352 px (the docs' `_blank` canvas). Keep both behind one constant and pick on the glasses in Step 6. Keep the top of the view clear either way.
6. **Input.** Keep `lib/taps.ts` as tested: `Enter` hides, `Backspace` on a hidden cue shows it, `Backspace` on a showing cue exits, `GlobalHook` swallowed. A new cue arriving makes the lens visible again, as on G2. Add `onVoiceWakeup` + `preventDefault()` so "Hi Rokid" doesn't cover the cues (to confirm on the device).
7. **Debug line.** Keep `key <code>` but behind a `DEBUG` constant, on for now, off for the demo video.
8. **Checks.** `npm test`, `npm run check` (0 diagnostics), `npm run preview` (screenshot each cue type at 480 × 352 and 480 × 640), `npm run pack`.
9. **Studio check.** Push, re-import from GitHub (Studio in 中文 for the import), pick "page-Subtext", and step through every frame with the Temple Controls. Screenshot each one into `docs/rokid/shots/step2/`.
10. **Notes.** Add what we learn to `aiui-notes.md`, and commit and push to `abhijandyala`.

**Done when:** all seven cue types show correctly in Studio's simulator, tap, double tap and swipes behave as above, and every check passes.

## Step 2 result (December 4, 2026)

**What works, in aix preview and in AIUI Studio's simulator alike:**
- **The cue page** (`glasses-rokid/pages/cue/index.ink`) draws label, cue, teammate and status lines in Rokid green at 100 / 60 / 40 %, anchored to the bottom of the page (`100vh`), with the top clear.
- **26 demo frames** (`lib/demo.ts`) cover every cue type and status: NEXT, ANSWER (with and without a figure), CHECK (2 px highlight card), BACK TO, TIME, Time up, teammate notes (with G2's focus swap), note-only, Listening, the four before-Start and during-pitch states, worst-case, too-long, negation, SKIPPED, YOUR ANSWER, HANDOFF, SIM, and Ended.
- **Swipes** step through the frames, stopping at both ends. **Tap** hides the line in focus (cue, then note), with a dim "1 hidden" marker. **Double tap** brings lines back one at a time, undoing a tap from the previous 350 ms first. With nothing to bring back, it flashes the status line and never closes Subtext mid-pitch. **Double tap before Start or on Ended** closes Subtext.
- **Text fitting** (`lib/fit.ts`, a port of G2's) keeps numbers, "not" and "up to". Labels are always "KIND · REF".
- **Voice and touch wake** are blocked on the cue page (`WAKE_GUARD`); this is untested.
- **Checks:** **69 tests** pass, `aix check` reports 0 diagnostics, and `aix pack` makes **subtext.aix, 13.90 KB, 13 files** (no tests, README, `.gitignore` or `.DS_Store`).
- **Screenshots:** `docs/rokid/shots/step2/preview/` (26), `studio/` (26), `height-352/` and `height-640/`.

**Decisions Abhi made** (all the recommended options; [step2-lens-spec.md](step2-lens-spec.md)):
1. Long lines are shortened in code, like G2, with CSS "…" as the safety net.
2. A double tap never closes Subtext mid-pitch.
3. One tap hides one line (cue first).
4. CHECK uses Rokid's highlight card.
5. The status line is 13 px.
6. The demo includes the rarer cue types.

After the review:
- Labels are always "KIND · REF".
- A "N hidden" marker shows while lines are hidden.
- A double tap with nothing to bring back flashes the status line.
- A double tap before Start closes Subtext (as on G2).
- The faint label and status stay as they are until the glasses.

**Learned on the way** (aiui-notes):
- The account has to be linked to Hi Rokid before Studio works.
- Studio's English mode breaks GitHub branch-plus-folder imports.
- Studio draws the page at 480 × 352 inside a 640 px frame.
- Ink draws nested `<text>` elements on top of each other.
- Ink shrinks a too-tall block to fit the screen.
- The preview repaints about once a second.
- Chrome blocks aiui-global from posting to localhost.

**Still unknown until the glasses arrive:** the real key codes and the function key; whether `preventDefault()` on `Backspace` and the wake guard hold on the device; the device's fonts and characters per line; readability of the 13 px / 40 % lines at 30° and 1500 nits; where a page sits on the real lens and its height; and the install route to the glasses.

## Step 3: the backend on Railway "subtext"

**Goal:** speech-service reachable over `https://` and `wss://` from the internet, so the glasses (through the phone) can stream to it in Step 4. Railway project **"subtext"** (id `5eeff2c5-139a-45ce-a301-df9eababe595`, environment `production`). **Nothing is deployed without Abhi's explicit OK, and nothing ever goes to the "speaknow" project.**

What speech-service is today (from the code): a Node HTTP server plus a WebSocket server on the same port (`PORT`, default 8787), started with `npm start` (`tsx src/main.ts`). Routes: `GET /health`, `GET /v0/talks/:id`, `POST /v0/messages`, `POST /v0/voice-correction`, and the WebSocket (`/session` for audio and cues, `/prep` for notes-service). It reads `DEEPGRAM_API_KEY`, `OPENAI_API_KEY` (or the Anthropic keys), `AI_PROVIDER`, `SEMANTIC` and `STATE_DIR`. **It has no authentication.**

1. **Add an access token (code change in `speech-service/`, needs Abhi's OK to touch it).** A public URL with no auth would let anyone stream audio and spend our Deepgram and OpenAI credit. If `SUBTEXT_TOKEN` is set, require it on the WebSocket upgrade (`Authorization: Bearer …`, which `wx.connectSocket` can send, with a `?token=` fallback) and on the `/v0/*` routes. Leave `/health` open. Unset keeps today's local behaviour. Add tests.
2. **Decide state storage.** `.state` (point IDs, model extractions) is lost on every Railway redeploy. Either use `STATE_DIR=off` for the hackathon, or attach a Railway volume at `/data` and set `STATE_DIR=/data`. Recommendation: a volume, so a prepared talk survives a redeploy.
3. **Decide notes-service.** The phone setup flow (talks, decks, teammates, Telegram) needs notes-service, which calls speech-service at `NOTES_PREP_URL` (default `ws://localhost:8787/prep`). For the Rokid demo: run notes-service on the laptop pointed at the Railway URL, or deploy it as a second Railway service in "subtext". Recommendation: a second service, so the demo doesn't depend on the laptop.
4. **Relink the Railway CLI first.** This folder is linked to "speaknow". Run `railway link` and choose project **subtext**, environment **production**, then confirm with `railway status` that it says `subtext` before any other Railway command.
5. **Create the service** in "subtext" with root directory `speech-service`, start command `npm start`, and Node 22 or later. Railway provides `PORT`.
6. **Variables.** Check (names only, never values) that the "subtext" variables are present: `DEEPGRAM_API_KEY`, `OPENAI_API_KEY`, plus `TELEGRAM_BOT_TOKEN` for notes-service. Abhi adds `SUBTEXT_TOKEN` in Railway, the same way as the other keys. I never type keys into Railway.
7. **Ask Abhi for the OK, then deploy** (`railway up` from `speech-service/`, or a GitHub deploy of branch `abhijandyala`) and generate a public domain (`railway domain`).
8. **Smoke test from the laptop:** `GET https://<domain>/health` shows `stt: deepgram` and the AI provider. Then point the G2 phone app's Rehearse mode at it (`VITE_GATEWAY_URL=wss://<domain>/session`) and speak one pause to get a real cue back. Note the latency.
9. **Record it:** the domain (not the token) goes in `build-path.md` and memory. The token for the glasses goes in a git-ignored `glasses-rokid/config.local.ts`. **Changed after Step 2:** a git-ignored file is **not** in a Studio GitHub import (Studio downloads the branch from GitHub). So to try the socket in Studio's simulator, import from the local folder instead, or `aix install` over ADB. Never commit the token to make the GitHub import work.
10. **Costs:** after the smoke test, check usage in Deepgram and OpenAI so a stuck session can't run up a bill unnoticed.

**Done when:** `/health` answers over HTTPS, a `wss://…/session` without the token is refused, and with the token a spoken pause gets a cue back.

After Step 3: Step 4 wires A's mic (`getRecorderManager`, 16 kHz PCM) and the `wss://` socket into the cue page.

## Step 3 result (December 4, 2026)

**Deployed (card 07, Dec 4 evening): speech-service at `https://speech-service-production-7a254c33.up.railway.app`** (`wss://…/session`, `wss://…/prep`), in the Railway project **subtext**/production, with a `/data` volume.
- `/health` answers `"auth":"token"` with no talk ids. A WebSocket or `/v0` call without the right token gets 401.
- The token lives only in Railway's shared variables and `~/.subtext-token`.
- Railway ignored `railway.json`, so the build and start commands now come from `speech-service/railpack.json`. Details and the redeploy command are in [step3-backend-plan.md](step3-backend-plan.md), "Card 07 result".
- The Railway CLI in this folder points at subtext/production; outside the repo it still follows the home folder's link to speaknow.

**Built and tested** (all pushed to `abhijandyala`; details in [step3-backend-plan.md](step3-backend-plan.md)):
- **Access token (card 02).** Optional `SUBTEXT_TOKEN` on every WebSocket (`Authorization: Bearer` or `?token=`) and `/v0/*` (401 without it). It's compared in constant time and never logged. `/health` stays open without talk ids. Unset, everything behaves as before.
- **Limits (cards 02 and 11),** on by default when a token is set: 30-minute sessions; a session with no audio for 2 minutes ends; 5 sessions and 20 sockets at once; 1 MB messages; 10 voice corrections a minute; a 30 s ping. Deepgram reconnects now back off and give up after 8 failures, and an ended session can no longer leave a Deepgram stream open (a real bug, fixed in card 11). Card 02 also fixed a crash on an oversized WebSocket message.
- **Clients (card 03).** glasses-app `VITE_GATEWAY_TOKEN` (sent as `?token=`) and notes-service `NOTES_PREP_TOKEN` (Bearer), both optional. Local end-to-end with a throwaway token: refusals, `/prep`, and a Rehearse-mode session all worked.
- **Deployable (card 04).** `engines` node >=22.12; tsx is a runtime dependency. The lockfile was regenerated with npm 10, because Node 22's `npm ci` refused the npm 11 lockfile. Clean SIGTERM shutdown, optional `HOST`, and `speech-service/railway.json`. Clean copies ran on Node 25 (Mac) and Node 22 (Linux, Docker) with `PORT`, `STATE_DIR=/data` and `docker stop`.
- **Remote check (card 08).** `npm run remote-check -- <domain>` streams `talk.wav` in real time as contract frames over wss. In a keyless local dry run, cues arrived **2–62 ms after the pause began (median 22 ms), about 1.0–1.06 s after the speaker went quiet**, which is the 1 s pause rule plus processing with no network. **On Railway (card 08, one run over wss from the laptop): all checks passed. Cues arrived 28–125 ms after the pause began (median 63 ms), 1.03–1.13 s after the speaker went quiet. The outline was extracted in 9.3 s.**
- **Tests:** speech-service 100 (60 before Step 3), notes-service 141, glasses-app 279, all passing. speech-service typecheck is clean.

**Cost so far: cents for subtext** (build minutes and a few minutes of one small service); about $2–3 a month while it runs.
- **Railway:** the estimate once deployed is about **$2–3 a month** for speech-service (0.2 GB idle at the [pricing page](https://railway.com/pricing)'s $0.00000386 per GB-second), plus $1–2 if notes-service joins. The workspace has used $22.61 of its billing period (to Dec 25), so the Hobby credit is spent and this would be billed. It has a $60 email alert and a $75 hard limit, and the hard limit stops every project in the workspace.
- **Deepgram and OpenAI** bill per use. One remote check is about 1 minute of audio.

**Waiting on Abhi:**
1. Save `SUBTEXT_TOKEN` in subtext's Shared Variables (production) and apply it.
2. Then card 07 runs with the OK already given, followed by card 08's one Railway run (it records the wss delays).
3. Card 09 (notes-service on Railway) needs its own OK and a `NOTES_OWNER_TOKEN` shared variable.
4. Card 10 (the phone app against Railway) needs Chrome for the microphone.

**Unknown until the glasses arrive:**
- whether the agent's `wss://` socket goes through the phone with Wi-Fi off (`navigator.connection.transport`);
- whether Rokid's socket answers WebSocket pings, since the server drops sockets that don't (30 s ping when a token is set);
- the real temple keys, and whether `preventDefault` on Backspace and the wake guard hold;
- the device font, lens height and readability;
- `getRecorderManager` PCM on the device (rate, frame size, mic mode for far-field);
- the install route (Hi Rokid sync or `aix install`).

## Step 4: the glasses' microphone and real cues on the cue page

**Goal:** the `glasses-rokid` cue page records the glasses' mic, streams it to the deployed speech-service over `wss://` with the token, and shows the server's real cues, with the Step 2 demo frames kept as a fallback. Start once card 07 has deployed and card 08 has passed on Railway.

1. **Config, never committed.**
   - A git-ignored `glasses-rokid/config.local.ts` exports `SERVER` (`wss://<speech-domain>`) and `TOKEN`, written from `~/.subtext-token` by a small script, never typed or printed.
   - It sits next to a committed `config.example.ts` (empty values) so `aix check` and tests run without it.
   - The page imports it through one module that falls back to demo mode when it's missing.
2. **Socket.**
   - `wx.connectSocket({ url: SERVER + '/session', header: { Authorization: 'Bearer ' + TOKEN } })` (aiui-notes, WebSocket). If the header doesn't reach the server, use `?token=`; the server accepts both.
   - On open, send `session_start` (`talk_id` from config, `mic_source: 'glasses'`, `audio: s16le / 16000 / 1`).
   - Reconnect with backoff and re-send `session_start` with `resumed: 'reconnect'`, as the G2 gateway client does. Close on page unload.
   - Send `session_end` on the End gesture (or after the 30-minute server limit).
3. **Microphone.**
   - `wx.media.getRecorderManager().start({ sampleRate: 16000, numberOfChannels: 1, format: 'pcm', frameSize: 250 })`, only in the `_blank` target. It returns `undefined` when `lifetime === 'cut'`, so show "Mic unavailable".
   - In `onFrameRecorded({ frameBuffer })`, prepend the 32-byte contract header: `source` glasses, `seq` +1 per frame, `sample_offset` advancing by the samples sent, `segment_id` +1 after any gap, `captured_ms`. Then `socket.send(ArrayBuffer)`.
   - Port `encodeAudioFrame` from `glasses-app/src/contract/audio-frame.ts` into `glasses-rokid/lib/` with a test that its bytes match the original. 250 ms of 16 kHz s16le is 8,000 bytes, far under the 1 MB message limit.
   - Report gaps with `capture_gap` / `capture_status`, as the contract says.
4. **Cues.**
   - Parse `cue_show` / `cue_update` / `cue_clear` / `pause_start` / `pause_end` / `service_status` / `session_review` into the same `LensView` the demo frames use. Port the G2 `session/derive.ts` mapping into `lib/`, with tests that feed recorded server messages, such as those from card 08's run, and check the lines.
   - The cue arrives just before its `pause_start`, without a `pause_id`.
   - Status lines: "Listening", "Connecting", "Reconnecting", "Mic disconnected", "Cues offline" (`service_status: down`), "Cues limited" (`degraded`).
5. **Fallback.** Keep `DEMO` and the 26 frames. With no config, or `DEMO=true`, the page behaves exactly as in Step 2. Live mode turns swipes off (as `DEMO=false` does today) and keeps tap, double tap and recall.
6. **Testing:**
   - **Unit tests:** frame encoding, message → `LensView`, reconnect state.
   - **aix preview** (`npm run preview`): check whether the preview offers a microphone and `wx.connectSocket`. If not, test the socket path with recorded server messages, and the mic path on the device.
   - **Studio simulator:** a GitHub import does **not** include the git-ignored `config.local.ts` (Studio downloads the branch from GitHub). So for the live socket, use **New Agent → Import from local folder** (`glasses-rokid/`) or `aix install` over ADB. Never commit the token to make the GitHub import work. The GitHub import stays demo-only.
   - **On the glasses:**
     - Say "Hi Rokid, open Subtext", then speak a 30 s pitch with pauses, and compare the delays with card 08's numbers.
     - Repeat with the phone's Wi-Fi off, to check the Bluetooth route.
     - Check the server's 30 s ping doesn't drop the socket. If it does, make the heartbeat configurable and turn it off for the glasses.
7. **Record:** `docs/rokid/step4-result.md` with shots and delays; update `aiui-notes.md` and memory with device facts.

## Step 4 result, simulator part (December 9, 2026)

**Done in the simulator:** the cue page streams audio to the Railway speech-service over `wss://` with the token, and draws its real cues through the G2 cue rules (copied into `glasses-rokid/lib/g2/` and kept in sync by a test).
- One run in aix preview streamed the 59 s test pitch from the Rokid runtime. Railway raised the same cues as card 08.
- The lens showed them, and tap, double tap and End all worked.
- 97 agent tests pass, and `aix check` is clean.
- Details, screenshots and the Rokid runtime facts found on the way are in [step4-result.md](step4-result.md). The main facts:
  - Ink can't run `private`/`readonly`, optional parameters or `declare const`;
  - `SocketTask.send(data)` takes the data itself;
  - aix preview can't send socket headers, so the page falls back to `?token=`.

**The live build:** `npm run live -- --server wss://speech-service-production-7a254c33.up.railway.app --talk <talk_id>` writes `~/subtext-rokid-live` (outside the repo) with the token. The repo stays in demo mode.

**Left for the glasses (Step 6):** the real mic through `getRecorderManager`; the header on the native socket; Wi-Fi off (the phone route); the 30 s ping; the real temple keys; and a Studio local-folder import of the live copy.

## Step 5 result: the phone app for student pitchers (December 9, 2026)

The main path is now **upload your pitch deck → what it learned → Start → pitch → review**. A first-time student goes from the sample deck to Start in about 4 s of waiting plus two taps.
- **The pitch screens:** three tabs (Deck · What it learned · Start). Team, teammate notes and facts that disagree are links under the tabs.
- **The sample:** a demo-day deck (Campus Crate).
- **The review, in judges' order:** time per section, questions, numbers you got wrong, points you missed.
- **The server's number reader:** fixed "8 pm", "19 million", "$4.2B", and 19 thousand vs 19 million.

**On Railway:** redeployed with the number fixes on December 9 (deployment ee32f40e). Details and screenshots: [step5-result.md](step5-result.md).

## Step 6 prepared: the self-test page (December 9, 2026)

The glasses haven't arrived, so the agent now carries a **self-test page** that checks on the device everything the simulator can't, and shows each result on the lens:
- NET: the route.
- SOCK: the header, the 30 s pings, and 3 minutes of audio up through the phone.
- MIC: 8,000-byte frames, 250 ms apart, little-endian, with a level meter.
- KEYS: each gesture's code.
- WAKE: "Hi Rokid" blocked.
- BATT: level and drop over the run.

It never starts a pitch, so it costs nothing. Build it with `npm run live -- --server wss://… --selftest`. It works end to end in aix preview against Railway. On arrival: install it, run it with Wi-Fi on and then off, and photograph the lens. Details, what each failure means, and the simulator run: [step6-selftest.md](step6-selftest.md).

## New dates (Sihan's email, December 8, 2026)

- **Midpoint check-in: December 17, 10:00 PM ET** (was Dec 10). A written Google Form with progress, next steps, blockers and a link to the work. Draft answers: [checkin-draft.md](checkin-draft.md).
- **Final submission: December 20, 11:59 PM ET** (was Dec 17).
- **The loaner glasses** come from mainland China through customs. No tracking yet means ours is in that batch.
- **Rokid's Discord channel for the hackathon:** under DEVELOPER, "26-us-hackathon" (invite link in Sihan's email).
