# Step 6: the self-test, ready for the glasses (December 9, 2026)

**In one line:** the agent now has a self-test page that checks on the glasses what the simulator can't, and shows each result on the lens. Once the glasses arrive, Step 6 is: install it, run it twice (Wi-Fi on, then off), do four gestures, say "Hi Rokid", and photograph the lens. It costs nothing to run: the socket never starts a pitch, so nothing is transcribed.

## What it checks

| Line | What it tests on the glasses | Pass looks like | If it fails |
|---|---|---|---|
| **PAGE** | Where the page runs: its target (`_blank` is full screen, `_current` the chat card) and the size the runtime reports | `OK _blank · 480×352` | `_current`: double-tap the card to go full screen. The mic only works there, and both pages now start it again when the page goes full screen (`onTargetChanged`). A size other than 480 × 352 answers our open layout question. |
| **NET** | Which route the glasses use: `navigator.connection.transport` | `proxy (through the phone)` with the glasses' Wi-Fi off; `direct` with it on | If SOCK still works, ignore it. Otherwise the phone isn't linked: open Hi Rokid. |
| **SOCK** | The `wss://` socket to speech-service on Railway: does the native `wx.connectSocket` send the `Authorization` header, does it answer the server's 30 s pings, and does it carry a pitch's audio (32 KB/s) for 3 minutes | `OK header · open 180/180 s · ~5,600 KB up` | `?token (no header)`: the glasses drop headers. Still works (the cue page falls back too), but tell Rokid. `dropped after 30–60 s`: pings aren't answered. Add an app-level keepalive and raise the server's heartbeat. `no connection` with Wi-Fi off: sockets don't take the phone route, so the glasses need Wi-Fi or a hotspot for pitches. |
| **MIC** | `getRecorderManager` in PCM: frame size, frame interval, byte order, and a live level meter | `OK 8000 B · 250 ms · LE` | Another size or interval: Deepgram still copes, but tell us (pause timing assumes 250 ms). `not LE`: swap the bytes in `lib/rokid-io.ts`. `no audio frames in 3 s`: the page isn't full screen, or another app has the mic. |
| **KEYS** | Which `event.code` each temple gesture sends, and that `preventDefault()` keeps the page open | `OK tap Enter · dbl Backspace · fwd Down · back Up` (the swipe arrows may be the other way round) | Different codes: update `lib/taps.ts`, `lib/nav.ts` and `lib/end-swipe.ts`. If the page closes on the double tap, `preventDefault` doesn't stop Rokid's back gesture. |
| **WAKE** | Whether saying "Hi Rokid" reaches the page (`onVoiceWakeup`) and is blocked | `OK seen "…", blocked`, and Rokid's assistant doesn't appear | The event never fires, or the assistant covers the lens: wake can't be blocked in `_blank`. Ask Rokid, and tell students not to say it mid-pitch. |
| **BATT** | Battery level at the start and after 3 minutes with the mic streaming (the load of a pitch, without the transcription) | A few points at most | `n/a`: the runtime has no battery API. Read the level in Hi Rokid before and after instead. |

The top line counts the seconds and says what to do next. When the 3-minute hold is over and the four gestures are done, it reads `SELF-TEST DONE · all OK` (or how many failed), and a double tap closes it. The page also logs everything as one `[selftest] {…}` line in the console (no token or URL in it).

**Also checked by eye:** whether the lens is readable. Is the 13 px text sharp? Can you read it against a bright window?

## On arrival: how to run it

1. **Build the self-test copy** (outside the repo; it reads the token from `~/.subtext-token` and never prints it):
   ```bash
   cd glasses-rokid
   npm run live -- --server wss://speech-service-production-7a254c33.up.railway.app --selftest
   ```
   This writes `~/subtext-rokid-selftest`, which opens on the self-test page.
2. **Install it.** Use one of these:
   - **Studio:** in AIUI Studio Global, New Agent → Import from local folder → `~/subtext-rokid-selftest`. Then Build & Review → Save → in Hi Rokid, Settings › Developer Options › AIUI › Update glasses resource. Open it by name on the glasses.
   - **ADB** (needs the dev cable or wireless ADB, plus `brew install android-platform-tools`): run `aix install ~/subtext-rokid-selftest`. Then run `aix launch-page ~/subtext-rokid-selftest pages/selftest/index`.
3. **Run 1, Wi-Fi on.** Open it full screen. When KEYS says, do **tap**, **double tap**, **swipe forward**, **swipe back**, then say **"Hi Rokid"**. Talk normally, then from across the room, watching the MIC level meter. Wait for `SELF-TEST DONE`, about 3 minutes. Photograph the lens.
4. **Run 2, Wi-Fi off** (phone route): turn off the glasses' Wi-Fi in Hi Rokid, keep the phone on mobile data, and run it again. NET should say `proxy`, and SOCK should hold for the full 3 minutes.
5. **Then a real pitch:** the normal live copy (`npm run live -- --server … --talk <id>`), the sample pitch, with Wi-Fi off. That's the only step that spends credit (Deepgram and OpenAI, a few cents).

## Tried in the simulator (aix preview, December 9)

The self-test copy ran against the deployed speech-service. A recording of the 59-second sample pitch stood in for the mic, and the gestures came from the keyboard.

**Result:** `SELF-TEST DONE · 1 to check` ([1-running.png](shots/step6/1-running.png), [2-done.png](shots/step6/2-done.png)). The one to check is SOCK's `?token`, which is expected in the preview.

| Line | Simulator result | What it means |
|---|---|---|
| NET | `direct · unknown · offline` | The preview's navigator says offline even while connected, so NET only warns and SOCK is the real test. |
| SOCK | `?token (no header) 126 ms · open 180/180 s · 4,578 KB up`, 0 send errors | The preview's browser socket refuses headers, so it fell back to `?token=`. Railway kept the socket for the full 3 minutes and through six ping rounds, carrying 586 audio frames with no session and no cost. |
| MIC | `OK 8000 B · LE`, 586 of 586 frames read as little-endian | The analysis works on real speech. The interval showed 308 ms, not 250, because the hidden preview tab runs its timers slow. That isn't a mic result. |
| KEYS | `tap Enter · dbl Backspace · fwd Down · back Up` | The keyboard stood in for the temple. These are the codes we expect from the glasses. |
| WAKE | not tested | The preview has no voice wake. |
| BATT | `n/a` | The preview has no battery API. |

**Fixed while trying it:**
- Byte order: a level-only test called loud speech "not LE", so it now also compares smoothness. All 236 frames of the recording read correctly both ways round.
- A mic with no frames waited forever. It now fails after 3 s.
- Frames that stop mid-run now show as a warning.
- One short last frame is allowed.
- The NET and KEYS lines were shortened to fit the lens.

**What the simulator can't tell us** (the reason for this page): the glasses' route, whether the native socket sends the header and answers pings, the real mic's frames, the real temple keys, wake blocking, and the battery. The preview runs on the browser's WebSocket, which refuses headers and always answers pings. It has no battery API, and it reports `offline` while connected.

## Results on the glasses, Dec 16–17

### Run 1 (Dec 16): phone route over Bluetooth, glasses Wi-Fi on

| Check | Result on the device | Verdict |
|---|---|---|
| PAGE | 480 × 352 once `"target": "_blank"` was added (448 × 168, a card, before) | ✅ fixed |
| NET | proxy, through the phone, Bluetooth, online | ✅ |
| SOCK | `Authorization` header accepted, connected in 578–798 ms, held 180 / 180 s, 5,623 KB sent | ✅ |
| MIC | 8,320-byte frames every 260 ms (not 8,000 / 250), little-endian, about −30 dB speaking, plus 5 odd-sized frames | ✅ nothing depends on 8,000 |
| WAKE | "Hi Rokid" seen and blocked; the assistant didn't cover the page | ✅ |
| BATT | 79 %, down 4 points in 3.6 min | ✅ |
| KEYS | see below | ✅ mapped; double tap can't be kept |

### Temple keys (self-test 1.0.4, Dec 16, 20:42 and 20:47 UTC)

Read from the speech-service log on Railway (project subtext, `probe t=` lines), not off the lens. Each code arrives as key-down, then key-up. Times are key-up, seconds since the page opened (20:47 run).

| Gesture | Codes, in order | Timing |
|---|---|---|
| Tap | `GlobalHook`, `Enter` | `Enter` ~0.55 s after the hook (t=4.71 → 5.28) |
| Swipe forward | `GlobalHook`, `ArrowRight`, `ArrowDown` | arrows 20 ms apart (6.77, 6.79) |
| Swipe back | `GlobalHook`, `ArrowLeft`, `ArrowUp` | arrows 30 ms apart (11.31, 11.34) |
| Double tap | `GlobalHook`, `GlobalHook`, `Backspace` | hooks ~0.15 s apart, `Backspace` ~0.3 s later (12.99, 13.16, 13.45) |

- **The double tap closes Subtext** even with `preventDefault()` on both key-down and key-up (seen in both runs, and twice by hand). Rokid handles it before the page can, so the page can't keep it.
- **Each swipe sends two arrows**, where Studio's simulator and aix preview send one (`ArrowDown` / `ArrowUp`). Read naively, one swipe forward would count twice and could arm and confirm the end at once.

**What changed on the pitch page** (`adhvik-vala`):

- **Recall moved from the double tap to swipe back** (`lib/taps.ts` `recall()`). The double tap is left to Rokid everywhere: it closes Subtext, which ends the pitch (`session_end` from `onUnload`).
- **One physical swipe is one swipe** (`lib/swipe.ts`): each `GlobalHook` starts a new gesture, and after it more arrows in the same direction, however late, are the rest of that swipe. Without a `GlobalHook` (aix preview), an arrow the same way within 800 ms (`SWIPE_PAIR_MS`) is the rest of the swipe. The first version paired by time alone (150 ms); the key-log run below showed that's not enough.
- **End stays "swipe forward twice within 3 s"** (`lib/end-swipe.ts`). A swipe back no longer cancels the arm; it recalls a line and the arm runs out by itself.
- Demo mode: swipes still step through the frames; the hint now reads "Tap to hide · swipe for the next frame".

### Key-log demo build on the glasses (version 1.0.6, Dec 16, 21:50–21:51 UTC)

The cue page in demo mode (sample frames, no pitch, no cost), built with `npm run live -- --keylog`. It sends every key and what the page did with it to the server log (`lib/keylog.ts`). Five runs, each closed with a double tap:

| Run (UTC) | Gestures | Result |
|---|---|---|
| 21:50:07 | 2 × swipe forward, tap, double tap | ✅ one frame per swipe; tap hid the cue; double tap closed Subtext |
| 21:50:19 | tap, double tap | ✅ |
| 21:50:30 | swipe forward, swipe back, "Hi Rokid", double tap | ✅ one frame per swipe; wake blocked |
| 21:50:45 | 2 × swipe forward, swipe back | ❌ **each swipe moved two frames** |
| 21:51:05 | 2 × swipe forward, swipe back, tap, double tap | ✅ |

- **Slow swipes split in two.** In the 21:50:45 run the two arrows of each swipe came **430–570 ms apart** (20–30 ms in every other run), past the first version's 150 ms window. In a live pitch one such swipe forward would have armed and confirmed the end at once.
- **Every gesture started with its own `GlobalHook`, and none came between the two arrows of a swipe** (all 13 swipes). So the pairing now uses the `GlobalHook` (`lib/swipe.ts`, above); all five runs are in `lib/swipe.test.ts` and count one swipe per gesture.
- The socket connected up to ~7 s after the page opened in the first run; the key log queues notes until then, so nothing was lost.


### Packages that wouldn't install (Dec 16, 22:05–22:40 UTC)

After an update, saying "open Subtext" got Rokid's "Subtext is not installed, please check your mobile network", though the phone's network was fine. Hi Rokid only says "Update command sent to glasses"; the glasses then download the package themselves, and a package they reject leaves no Subtext at all. Restarting the phone and the glasses didn't help. Bisected with one sync per package:

| Studio version | Package | Unpacked | Installed? |
|---|---|---|---|
| 1.0.9 | plain demo (no token) | 94,128 B | ✅ |
| 1.0.13 | key log at `434043f` (= 1.0.6) | 97,213 B | ✅ |
| 1.0.14 | key log at `2f393f0` (swipe fix) | 97,429 B | ✅ |
| 1.0.8, 1.0.10 | key log at `923424a` (build stamp) | 97,579 B | ❌ |
| 1.0.11 | `b1bfdf0` (stamp, no nested template literal) | 97,734 B | ❌ |
| 1.0.12 | `b749da2` (stamp, self-test left out) | 78,274 B | ❌ |

- **Not size:** 78 KB failed and 97.4 KB installed.
- **The build stamp is what the glasses refused:** a `build` value in `lib/config.ts`, a module-level `HINT` const in the cue page used in `data` and in `draw()`, and the build in the key log's "open" line. Which of those it was isn't isolated; all four stamp commits were reverted, so the code on `adhvik-vala` is again `2f393f0`, the 1.0.14 that installs.
- **`aix check`, `aix preview` and the unit tests all passed the refused packages.** Only the glasses tell. So: change one thing at a time between syncs, and if "not installed" appears, go back to the last package that installed.
- 1.0.7 (`2f393f0` packed the first time) most likely never reached the glasses: the 22:00 runs still split slow swipes the way 1.0.6 does.


### GlobalHook pairing on the glasses (1.0.14 = `2f393f0`, Dec 16, 22:55 UTC)

One run: 2 slow and 2 fast swipes forward, a slow swipe back, a tap, a double tap.

| Gesture | Key-ups (s since open) | Page |
|---|---|---|
| Swipe forward | hook 5.35 · Right 6.13 · Down 6.16 | ✅ one swipe, frame 0 → 1 |
| Swipe forward, slow | hook 6.86 · Right 7.39 · Down **8.85** | ✅ one swipe, frame 1 → 2 (arrows **1.46 s** apart) |
| Swipe forward | hook 10.21 · Right 10.40 · Down 10.43 | ✅ frame 2 → 3 |
| Swipe forward | hook 10.89 · Right 11.01 · Down 11.04 | ✅ frame 3 → 4 |
| Swipe back | hook 13.15 · Left 13.86 · Up 13.88 | ✅ one swipe, frame 4 → 3 |
| Tap | hook 15.17 · Enter 15.68 | ✅ hide-cue |
| Double tap | hook 16.84 · hook 17.12 · Backspace 17.38 | ✅ left to Rokid, Subtext closed |

- **The slow swipe's arrows came 1.46 s apart**, past any time window (the first version's 150 ms, the simulators' 800 ms), and it still counted once: the GlobalHook pairing is what holds it together.
- Five swipes, five moves. "Hi Rokid" was blocked twice in the 22:49 run.


### The merged phone-run build installs (1.0.15, Dec 16, 23:06 UTC)

After merging `abhi-jandyala` (the phone runs the glasses) into `adhvik-vala`, the standby copy (`npm run live -- --server …`, no `--talk`; 118,247 bytes unpacked) installed and opened to "Ready · start on your phone". Railway logged `[device] glasses rokid-mxqqogrd (rokid-1.1.0) connected`, so `AGENT_VERSION` in `lib/config.ts` is fine on the glasses.


### First phone-run pitch (Dec 16, 6:39 PM ET, session `rk-mxqrvhnd-ZpQz`)

Phone page in a browser on the laptop (`npm run demo:up`, `notes-service/.env` pointed at Railway), Standard preset (1.5 s pause, auto-hide 8 s). Abhi OK'd the cost.

| Handoff 5.4 | Result |
|---|---|
| 1. Standby and Start | ✅ "Ready · start on your phone"; Start reached the glasses and the pitch ran (mic: glasses, Deepgram) |
| 2. Hide / Show / End from the phone | ✅ Hide and Show moved the lens; End (hold) ended the pitch and the review reached the phone |
| 7. The temple tap | ⚠️ The only cue (NEXT · SLIDE 1, at 0:24) was auto-hidden at 0:32, so later taps found nothing to hide. A few quick taps were read as a double tap and **Rokid closed Subtext at 0:53**, ending the audio |
| 3. Second pitch without reopening | not tried: Subtext had been closed |

- **Reopening mid-pitch doesn't rejoin it:** the reopened page got a new device id and came up in standby; the server waited 60 s for the old socket, and End then ended the pitch server-side ("no glasses socket"). Passed to Abhi.
- **A second copy with the same token bumps the real glasses:** an aix preview of the live copy left open kept connecting as glasses. Close previews of live copies before testing on the device.

- Not yet on the glasses: a second pitch without reopening, settings on the lens (text size, status line, auto-hide off), readability, and a full pitch with the sample deck (handoff 5.4 tests 3–9).

## Files

- `glasses-rokid/lib/selftest.ts` holds the checks: `MicCheck`, `SocketCheck`, `KeyCheck`, the NET and BATT lines, and the summary. Its 13 tests are in `lib/selftest.test.ts`. These include byte-order detection on loud and quiet audio. On the real 59-second recording, all 236 frames read correctly whichever way round the bytes are.
- `glasses-rokid/pages/selftest/index.ink` is the page.
- `glasses-rokid/lib/rokid-io.ts` gains `wxRawSocket`, a socket with exactly the given headers and no fallback, so the test can tell whether the header got through.
- `glasses-rokid/tools/make-live.mjs` gains `--selftest`: no talk needed, and the copy opens on the self-test page.
- The repo's `app.json` lists both pages, with the cue page first, so the normal agent is unchanged.
