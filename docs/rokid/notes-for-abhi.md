# Notes for Abhi

Running list from Adhvik's glasses testing. Newest at the bottom of each section. Times are ET.

## Branches and code

- **Latest (Dec 18):** you merged `adhvik-vala` into `main` on Dec 17. I've since merged your newer `main` (redesign, settings audit, 3D glasses) back into `adhvik-vala`. That merge was clean, and the tests pass: glasses-rokid 165/165, glasses-app 388/388. `adhvik-vala` now adds only these notes and the device-test write-up in `docs/rokid/step6-selftest.md`. It changes no code, so merging it into `main` is safe.
- **The midpoint check-in is submitted.** The repo is public now. Before it went public I scanned every commit on every branch for our token and for OpenAI / Deepgram / Telegram / Railway keys, and found none.
- **The phone-run flow wasn't on `adhvik-vala` or `main`**, only on `abhi-jandyala`. I merged `abhi-jandyala` into `adhvik-vala` (merge `13097a2`) and pushed it (`adhvik-vala` at `6a1a8b4`). `main` is untouched.
- **Merge conflicts were all in `glasses-rokid/`** (cue page, `taps.test.ts`, `make-live.mjs`, README). Your standby / Start / End / Hide / Show / settings / auto-hide / battery code is kept as is, combined with the temple controls tested on the glasses today.
- **`taps.ts`:** your `hideFocus` / `showHidden` set `lastTap`, which no longer exists (the double-tap undo is gone, see below). I dropped that field; your Hide/Show test passes unchanged.
- **Checks after the merge:** glasses-rokid 165 tests, `aix check` 0 diagnostics; speech-service 135; notes-service 172; glasses-app 325; `npm run sim:rokid` 60/60.
- **Possibly flaky phone-app test:** glasses-app had 1 failure on the first run, then passed 325/325 on two reruns. I didn't catch which test; the merge didn't touch glasses-app.

## Temple controls (measured on the real glasses, Dec 16)

- **What the strip sends:** tap = `GlobalHook`, `Enter`. Swipe forward = `GlobalHook`, `ArrowRight`, `ArrowDown`. Swipe back = `GlobalHook`, `ArrowLeft`, `ArrowUp`. Double tap = `GlobalHook` ×2, `Backspace`.
- **The double tap always closes Subtext.** `preventDefault()` on key-down and key-up doesn't stop it. Closing ends the pitch. Your handoff 5.4 already says this.
- **Each swipe sends two arrows**, usually 20–30 ms apart but up to 1.46 s on a slow swipe. Counting arrows naively made one swipe count twice (a single swipe forward could arm and confirm the end). Fixed: each `GlobalHook` starts a new gesture (`lib/swipe.ts`), confirmed on the glasses.
- **Controls now:** tap hides (your `controls.tap: 'nothing'` still turns it off). Swipe back brings back the last hidden line, and, like your Show, first brings back a cue auto-hide removed. Two swipes forward within 3 s end the pitch. Double tap is left to Rokid.
- **Note:** your phone Show brings the cue back first; swipe back brings back the most recently hidden line (the G2 recall). Tell me if you want them identical.
- **"Hi Rokid" wake is blocked** on the cue page (seen several times).
- Full write-up: `docs/rokid/step6-selftest.md`.

## Installing on the glasses (important for anyone changing `glasses-rokid/`)

- **The glasses silently refuse some packages.** After the sync, "open Subtext" gives Rokid's "Subtext is not installed, please check your mobile network", even with a working network. Hi Rokid only shows "Update command sent to glasses". `aix check`, `aix preview` and the unit tests all passed the refused packages.
- **Bisected:** it wasn't size (78 KB failed, 118 KB installs). It was a build-stamp change I made (a `build` value in the `LIVE` config plus a hint line in the cue page); I reverted it. Which exact part the glasses disliked isn't known.
- **Your `AGENT_VERSION` export is fine:** the merged standby build (Studio 1.0.15) installs and opens to "Ready · start on your phone", and Railway logged `glasses … (rokid-1.1.0) connected`.
- **Advice:** change one thing between syncs. If "not installed" shows up, go back to the last package that installed. Studio's current version is the merged standby build.

## First phone-run pitch on the real glasses (Dec 16, 6:39 PM, session `rk-mxqrvhnd-ZpQz`)

Run from the phone page in a browser on my laptop (`npm run demo:up`, `notes-service/.env` pointed at Railway). You OK'd the cost.

- **Worked:** Start from the phone → pitch started on the glasses; the transcript came through; a cue reached the lens ("NEXT · SLIDE 1 / Speaking cues" at 0:24); **Hide and Show from the phone page moved the lens** (seen by Adhvik; the server doesn't log `lens_action`); Hold-to-end ended it; the review showed on the phone.
- **Issue 1, reopening mid-pitch doesn't rejoin.** At 0:53 Subtext closed (confirmed: Adhvik tapped a few times quickly, Rokid read it as a double tap and closed Subtext) and was reopened 20 s later. The new page got a new device id and came up in standby, not in the running pitch. The server said "waiting 60 s for reconnect" for the old socket, then End ended it with "no glasses socket". Ideas: keep the device id across page loads, or have the server re-send `device_start` (resume) to a glasses `device_hello` while that token's pitch is still waiting.
- **Issue 2, a second "glasses" with the same token bumps the first.** An aix preview window I'd left open with a live copy kept connecting as glasses and bumped the real glasses off. The real glasses didn't reconnect after being replaced. Worth knowing when testing: never leave a preview of a live copy open, and maybe show "replaced by another device" on the lens.
- **Issue 3, tap vs auto-hide.** With the Standard preset's 8 s auto-hide, a tap often finds the lens already empty and does nothing visible, so it feels broken. Worth deciding whether Standard should auto-hide, and whether a tap on an empty lens should flash the status line.

- **The biggest risk so far: two quick taps end the pitch.** Repeated taps on the temple are read as a double tap, Rokid closes Subtext, and the pitch stops (that's what happened at 0:53). The page can't block it. A nervous student tapping twice loses the pitch, so Issue 1 (rejoin after reopening) matters more than it looks. The glasses side could remember the running session id across page loads (`wx` storage) and send it in `device_hello`; the server would need to accept that and resume the session. That's a contract change, so it's your call. Until then: tell wearers one tap only, and use the phone's Hide/Show. A smaller glasses-side idea (not done, parked for you to decide): flash the status line when a tap finds nothing to hide, so the wearer sees it registered and doesn't tap again.

## Second phone-run pitch (Dec 16, 10:46 PM ET, session `rk-mxr0pdy7-Kkz2`, new talk `talk-2bd5b98443`)

- Settings: auto-hide Never, Large text, status line Only problems. The server logged `auto-hide 0 s`, so the phone's settings reached the session.
- Only 19 s long. Nothing was `[heard]` and no cue was sent. In the first pitch the first `[heard]` line only arrived at 0:23.
- **What Adhvik saw:** the lens went blank at Start and the standby text came back at End. With "Only problems" that is by design: the lens stays blank while you're fluent. But it reads as "broken". **The wearer can't tell the pitch started.** Suggestion: flash "Listening" (or a status dot) for a couple of seconds at Start even with "Only problems", or for the first run show "Always". Your call, since it touches what the status-line setting means.
- At End the glasses socket dropped and reconnected straight away with the same device id (`rokid-mxr0eon6`). Harmless, just noting it.

## Still open
- The rest of handoff 5.4: settings reaching the lens, readability of Normal / Large, a second pitch without reopening, the judge's question from across the room, latency, Wi-Fi off, battery.
- Your open questions (pause length, Calm preset, fillers, time warnings, cue wording) need a real pitch with the sample deck.

## Fixed on December 18 (Abhi), from the issues above

All of this is in simulation and unit tests only. It needs a fresh build on the glasses and a run.

- **Issue 1, rejoin.** Closing Subtext during a phone-run pitch no longer ends it: the page sends no
  `session_end`, and the server keeps the pitch for 60 s. A reopened Subtext says `device_hello`, and the
  server hands it the same pitch (`device_start` with `resume_at_ms`). The lens says "Listening" again.
  An older glasses build also rejoins (the server moves its audio to the right place). If nobody reopens
  it, the pitch ends by itself after 60 s, or when the phone presses End. The phone says what to do while
  the glasses are away. **To test:** start a pitch, double tap to close, say "Hi Rokid, open Subtext"
  within a minute, check the phone goes back to "Live" and a cue still comes at the next pause.
- **Issue 2, the second device.** A second device on the same token gets `device_replaced` and shows
  "Subtext is open on another device"; it stops asking. A pitch whose glasses are sending audio is never
  taken. Still: don't leave a preview of a live copy open.
- **Issue 3, tap vs auto-hide.** A tap or a swipe back that finds nothing lights the status line for a
  moment, so a tap always does something you can see. Standard keeps its 8 s auto-hide.
- **"The wearer can't tell the pitch started."** The status line shows for 3 s at Start (and after a
  rejoin) even with "Only problems".
- **Show vs swipe back** are now identical: the cue first, then the last hidden line.
- **Two quick taps.** The phone's Start screen says "On the glasses: tap once to hide a cue."
- **Teammate notes** now reach the Rokid lens (Telegram → notes-service → speech-service → glasses), and
  the sender's card says "Shown" when the glasses show it.
- **The server now logs the phone's Hide and Show** (`[device] hide <session> → glasses`).
- **The speech service must be redeployed** for any of this to work on the device, and the glasses need
  a new build. `npm run sim:rokid` is 81/81 locally.
