# Subtext for Rokid Glasses (AIUI agent)

The lens side of Subtext on Rokid Glasses, built as an AIUI agent. See [docs/rokid/build-path.md](../docs/rokid/build-path.md) for the plan (path A) and [docs/rokid/aiui-notes.md](../docs/rokid/aiui-notes.md) for the Rokid facts behind it.

**Right now (Step 4, simulator):** the same page runs in two modes. **Demo** (as committed): the Step 2 demo frames below. **Live:** it streams the glasses' mic to the deployed speech-service and shows the server's real cues; see [Live mode](#live-mode) and [docs/rokid/step4-result.md](../docs/rokid/step4-result.md).

The page: one full-screen page, `pages/cue/index.ink`, that draws the Subtext lens in Rokid's monochrome green (`#40ff5e`, hierarchy by opacity 100 / 60 / 40 %). From top to bottom of the cue block, at the bottom of the screen, with the top kept clear so the room stays visible:

```
NEXT · SLIDE 6                  label     13 px, 60 %
The ask · two introductions     cue       24 px monospace bold, 100 %
Adhvik · Mention the pilot      teammate  15 px, sender at 60 %
Listening                       status    13 px, 40 %
```

- **What it shows:** 26 demo frames (`lib/demo.ts`) covering every cue type and status: NEXT, ANSWER, CHECK (outlined highlight card, since there's no red), BACK TO, TIME, teammate notes, Listening, Ready, Connecting, Service offline, Mic disconnected, Reconnecting, Cues offline, Cues limited, the worst-case and too-long strings, SKIPPED, YOUR ANSWER, HANDOFF, Time up, SIM, and Ended.
- **Fitting:** labels are always "KIND · REF" (`SCRIPT · PARA 6`), and long lines are shortened to the 456 px line without changing what they say (`lib/fit.ts`). CSS "…" is the safety net.
- **Screenshots** of every frame are in [docs/rokid/shots/step2/preview/](../docs/rokid/shots/step2/preview/).

## Temple controls

As on the G2 app (`lib/taps.ts`, `lib/swipe.ts`, `lib/nav.ts`; [step2-lens-spec.md](../docs/rokid/step2-lens-spec.md)), with recall moved off the double tap after the Dec 16 device test ([step6-selftest.md](../docs/rokid/step6-selftest.md)):

- **Tap** (`Enter`): hides the line in focus, the cue first, then the teammate note, one line per tap. When the focus is on the note (the note is drawn brighter), the note goes first. While anything is hidden, a dim "1 hidden" / "2 hidden" follows the status. A tap that finds nothing to hide (the cue already auto-hid) lights the status line for a moment, so the student doesn't tap again: two quick taps are a double tap. Before Start and after End, a tap does nothing.
- **Swipe back** (the glasses send `ArrowLeft` then `ArrowUp`; the simulators only `ArrowUp`), during a pitch: the same rule as the phone's Show (`bringBack()` in the cue page): a cue that auto-hid comes back first, then a cue hidden by a tap, then the last hidden line. With nothing hidden, the status line shows for a moment so the student knows the swipe registered.
- **Swipe forward** (`ArrowRight` then `ArrowDown`; the simulators only `ArrowDown`), during a pitch: arms the end (see Live mode). The two arrows of one swipe arrive 20–570 ms apart and count as one swipe: each gesture starts with its own `GlobalHook`, which `lib/swipe.ts` uses to tell swipes apart (in aix preview, with no `GlobalHook`, arrows the same way within 800 ms are one swipe).
- **Swipes in demo mode:** next / previous demo frame, stopping at the first and last. A new frame shows every line again.
- **Double tap** (two `GlobalHook`s, then `Backspace`): **Rokid's back, always.** On the real glasses it closes Subtext even with `preventDefault()` on key-down and key-up, so the page doesn't handle it. With `--talk`, closing ends the pitch (`session_end`). In a phone-run pitch it doesn't: the page sends nothing, the server keeps the pitch for 60 s, and a reopened Subtext is handed it back (`device_start` with `resume_at_ms`, answered with `session_start` resumed `app_restart`).
- `GlobalHook` (sent before every gesture) is swallowed, and the same key twice within 100 ms is ignored as a repeat.
- **"Hi Rokid", "乐奇" or a touch wake** don't open Rokid's assistant while the cue page is open: `onVoiceWakeup` calls `preventDefault()` (Events docs page). Still to verify on the glasses.

## Live mode

- **Standby (the phone runs the glasses):** a live copy built without `--talk` opens in standby. The page connects, sends `device_hello` (device id, `AGENT_VERSION`, battery, 480 × 352; again every 30 s and after each reconnect) and the lens says "Ready · start on your phone". The phone's Start (`device_start`) starts the pitch with the phone's session id and settings, End (`device_end`) ends it, and Hide / Show (`lens_action`) hide the cue or bring it back. After the review (or 5 s without one) the page goes back to standby on a fresh socket, so the next Start works without reopening Subtext. A repeated `device_start` is ignored. At Start, and after a rejoin, the status line shows "Listening" for 3 s whatever the settings say. `device_replaced` (another device took the glasses' place, or this one tried to join a running pitch) stops the page asking, and the lens says "Subtext is open on another device". Teammate notes arrive as `teammate_note` from the server and show at the next pause; the page answers `note_state` (delivered, then shown).
- **Lens settings** (from `device_start`, `lib/lens-settings.ts`): text size (fonts passed to `lib/fit.ts` too), status line only for problems (the lens is blank while you're fluent), brighter faint lines, auto-hide a cue after N s (`lib/auto-hide.ts`), debug line, position, which lines show, slide number on the label, teammate notes, tap does nothing, block "Hi Rokid" during the pitch, and the repeat cooldown (`SessionModel` `cooldownMs`). Before Start the page looks as it always did.
- **With `--talk`** (aix preview, simulator tests): opening the page starts that pitch at once. It connects to `wss://<speech-service>/session` with the token, sends `session_start` (mic source glasses), and streams 250 ms frames of 16 kHz mono PCM from `wx.media.getRecorderManager()`, each with the contract's 32-byte header. It shows the server's cues through the Even G2 app's cue rules (`lib/g2/`, generated copies).
- **Timer and Q&A (Dec 19, `rokid-1.4.0`):** from the server's `session_clock` the page ticks a small clock once a second in the corner away from the cue block (top right; bottom right when the block is at the top), in its own row so it never covers a line (`lib/clock.ts`). Setting `lens.timer`: `left` ("3:12", then "+0:12" full and bold past the limit; counts up with no limit), `elapsed` ("1:48"), or `off`. In Q&A it shows "Q&A 0:45". Never outside a pitch or on the big status screens. Over-time reminders ("Time's up · wrap up", "Over 0:30 · wrap up") are bold on the status line and show even when it is for problems only. `question_asked` is the controller's and changes nothing on the lens.
- **Status line:** Connecting, Listening, Reconnecting (with growing retry delays; audio while down is dropped and reported as a gap), Mic disconnected, Cues offline / limited, and Ended · review on phone.
- **Ending:** from the phone (End), or on the glasses with two swipes forward within 3 s. After the first swipe the lens says "Swipe forward again to end"; without a second swipe it runs out after 3 s (a swipe back recalls a line and doesn't cancel it). Closing Subtext, or a double tap (Rokid's back), ends it too. Tap and swipe back work as above, the phone's Hide / Show do the same from the phone, and a new cue on the lens shows every line again.
- **The live build:** `lib/config.ts` stays empty in the repo. `npm run live -- --server wss://<domain> [--talk <talk_id> [--prep outline.json]]` writes a live copy to `~/subtext-rokid-live` (outside the repo, mode 700) with the token read from `~/.subtext-token`, never printed. Preview it with `npx --yes @yodaos-pkg/aix-cli@0.13.0 preview ~/subtext-rokid-live --dev`, import it into Studio with **Import from local folder**, or pack it for the glasses. **Never commit or share that folder.**
- **Simulator test:** add `--replay <file.wav>` to stream a recording in place of the mic.
- **Key-log build (checking the temple controls on the glasses):** `npm run live -- --server wss://<domain> --keylog` writes `~/subtext-rokid-keylog`: the demo frames, no pitch, no cost, and every key plus what the page did with it goes to the server log (`lib/keylog.ts`). Read it with the Railway log, `logs{service=speech-service message:"probe t="}`.
- **Rokid runtime limits:** no `private`/`readonly`, no optional parameters, no `declare const` (`lib/ink-syntax.test.ts`).

## Self-test (Step 6)

A second page, `pages/selftest/index`, checks on the glasses what the simulator can't, and shows each result on the lens:
- **NET:** the route (phone or own Wi-Fi).
- **SOCK:** the header, the 30 s pings, and 3 minutes of audio up. It never starts a session, so it costs nothing.
- **MIC:** frame size, interval, byte order and a level meter.
- **KEYS:** each gesture's `event.code`.
- **WAKE:** "Hi Rokid" blocked.
- **BATT:** the battery level.

Build it with `npm run live -- --server wss://<domain> --selftest`, which writes `~/subtext-rokid-selftest` opening on that page. Add `--replay <file.wav>` to try it in aix preview. How to run it on the glasses, and what each failure means: [docs/rokid/step6-selftest.md](../docs/rokid/step6-selftest.md).

## Switches

At the top of `pages/cue/index.ink`:

| Constant | Default | What it does |
|---|---|---|
| `DEMO` | on unless live | Swipes step through the demo frames, and a dim "Tap to hide · swipe for the next frame" hint sits under the status line. Off: the arrows are left to Rokid and there's no hint. |
| `DEBUG` | `false` | A small line with the frame id (or stage and link) and the last key or wake word, to check the real glasses' key mapping. The phone's debug setting turns it on for one pitch. |
| `WAKE_GUARD` | `true` | Blocks voice and touch wake on the cue page. |
| `LENS_HEIGHT` | `'viewport'` | `100vh`: the cue block sits at the bottom of whatever screen height the host gives (352 in aix preview and in Studio's simulator). A number pins it in px. See aiui-notes Q3, "Layout height". |
| `START_FRAME` | `0` | The demo frame the page opens on. |

## Files

| File | What it is |
|---|---|
| `AGENTS.md` | The agent's identity and description (how Rokid's assistant knows to open it) |
| `app.json` | Registers the cue page (opens first) and the self-test page |
| `app.js` | App lifecycle (nothing yet) |
| `pages/cue/index.ink` | The cue page: markup, styles, switches and key handling |
| `pages/selftest/index.ink` | The Step 6 self-test page |
| `lib/selftest.ts` | The self-test's checks (mic frames and byte order, socket hold, keys, route, battery) |
| `lib/view.ts` | `LensView`, `TeammateLine`, `EMPTY_VIEW` and `STATUS`, copied from the G2 app (`glasses-app/src/lens/view.ts`, `session/derive.ts`) |
| `lib/lines.ts` | Turns a `LensView` (plus which lines are hidden) into the lines the page draws (role, fitted text, opacity, CHECK and bold flags), and `pageRows()` into the rows the page renders with `ink:for` |
| `lib/fit.ts` | Shortens a line to the 456 px lens without changing what it says (never drops numbers, "not" or "up to"). Ported from G2's `lens/fit.ts`, with Rokid font widths measured in aix preview |
| `lib/demo.ts` | The 26 demo frames, copied from the G2 fixtures (or written in their style, marked "new"), ending on `Ended · review on phone` |
| `lib/nav.ts` | Demo navigation: swipes step through the frames, clamped at both ends |
| `lib/taps.ts` | Tap, double tap, undo and recall, as on G2. Pure, so it can be tested |
| `lib/live.ts` | Live mode: standby and the phone's `device_*` messages, socket, session, audio frames, reconnects and End, around the G2 cue rules |
| `lib/lens-settings.ts` | The phone's lens and control settings → fonts, classes and the shaped view the page draws, and the corner timer's row (`timerRow`) |
| `lib/clock.ts` | The corner timer: "m:ss" formatting, which text for `lens.timer` and the phase, the local tick from the last `session_clock` |
| `lib/auto-hide.ts` | Auto-hide: a cue leaves the lens N s after it shows |
| `lib/g2/*.ts` | Generated copies of G2's cue model, view derivation, state, contract types and audio frame (`npm run sync-g2`; `lib/g2-sync.test.ts` checks them) |
| `lib/rokid-io.ts` | `wx.connectSocket` (header, or `?token=` where headers are refused), `wxRawSocket` (no fallback, for the self-test) and the microphone recorder |
| `lib/end-swipe.ts` | Swipe forward twice to end a live pitch |
| `lib/replay.ts` | Simulator tests: a recording in place of the mic |
| `lib/config.ts` | Live settings. Empty in the repo (demo mode); filled in only in the live copy. Also `AGENT_VERSION` |
| `tools/g2-copy.mjs`, `tools/make-live.mjs` | Generate `lib/g2/`; build the live copy (or the self-test copy with `--selftest`) |
| `lib/*.test.ts` | Tests (Node's built-in runner): 206 tests in 21 files |
| `.aixignore` | Keeps tests, README, `.gitignore`, `.DS_Store` and build output out of the package |

## Commands

Needs Node 23.6+ (the tests run TypeScript directly; tested on Node 25). The AIX CLI runs through `npx`, so nothing is installed globally.

```bash
npm test          # 69 tests: fitting, lines, demo frames, taps, swipes
npm run check     # aix check: structure, JS/TS syntax, permissions (expect 0 diagnostics)
npm run preview   # aix preview --dev --launch: local browser preview with simulated temple keys
npm run pack      # aix pack -> subtext.aix (git-ignored; about 13 KB, 13 files)
```

In the preview, the buttons on the right are the simulated temple controls: **Enter** sends `Enter` (tap), **←** sends `Backspace` (Rokid's double tap, which closes Subtext), **↓** sends `ArrowDown` (swipe forward: next demo frame) and **↑** sends `ArrowUp` (swipe backward: previous frame). The preview repaints about once a second, so give it a moment after each press.

`aix check` doesn't run the page. Always open `npm run preview` too: AIUI's TypeScript is stricter than Node's, and some errors only show there.

## Import into AIUI Studio Global

**Option 1: Import from GitHub** (no folder picker needed)
1. Open **https://aiui-global.rokid.com** and sign in. The address must say **aiui-global**. The account must be linked to Hi Rokid (see the quirks below).
2. **Switch Studio to 中文 first** (account menu, bottom left → Language). In English, Studio 1.4.0 has a bug: a branch-plus-folder URL fails with "GitHub ref not found", because its fallback compares against the untranslated Chinese error text.
3. **New Agent → Import from GitHub** (GitHub 导入), paste `https://github.com/abhijandyala/Subtext_Heads_Up_Hackathon/tree/abhijandyala/glasses-rokid`, and confirm.
4. Switch back to English. A GitHub import is read-only: to pick up new commits, import it again.
5. Open **Simulator**, pick **page-Subtext** in the page picker, and use the Temple Controls: Click (tap), Double-click, Swipe forward, Swipe backward.

**Option 2: Import from local folder**
1. Same sign-in, then **New Agent → Import from local folder**.
2. Pick `Desktop/Dorahacks_HeadsUpHackathon/glasses-rokid` (the folder that contains `app.json`) and allow folder access.

**Later, on real glasses** (after the glasses arrive):
1. In Studio: **Build & Review** → package the AIX → **Save** (fill in name "Subtext" and a category first).
2. Phone: **Hi Rokid → Settings → Developer Options → AIUI → Update glasses resource**, and wait for "Agent resource package downloaded successfully".
3. Say "Hi Rokid, open Subtext".

**Self-uploaded packages (Device Debug → Upload AIX package):** give each `.aix` a file name you've never uploaded before. Rokid's download server caches by file name for hours, and a reused name makes the glasses say "failed to download" (docs/rokid/handoff.md).

Or, over ADB with the dev cable: `npx @yodaos-pkg/aix-cli@0.13.0 install .`

## Known Rokid quirks hit so far

- **AIUI's TypeScript can't mix a type and a value in one import.** `import { a, type B } from '…'` fails at runtime with "Unsupported TypeScript feature: mixed type/value imports". Split it into `import { a }` plus `import type { B }`. `aix check` doesn't catch this; only `aix preview` does.
- **Rokid's temple gestures on the real glasses** (Dec 16, self-test 1.0.4): every gesture sends `GlobalHook` first, then a tap sends `Enter`, a swipe forward `ArrowRight` + `ArrowDown`, a swipe back `ArrowLeft` + `ArrowUp` (each pair within ~30 ms), and a double tap a second `GlobalHook` then `Backspace`. **Rokid closes the page on the double tap even when it's prevented.** Studio's simulator differs: one arrow per swipe (`ArrowDown` / `ArrowUp`).
- **The page is 480 × 352 in both aix preview and Studio's simulator.** Studio draws that 480 × 352 page mid-way down a 480 × 640 picture of the glasses' screen, so the cue looks mid-screen there, but it's at the bottom of the page. The real lens height is still to check on the glasses. Ink also shrinks a block taller than the screen to fit.
- **Ink draws a `<text>` nested inside another `<text>` on top of it**, instead of inline. Put differently styled parts side by side as sibling `<text>`s in a flex row (the teammate line does this).
- **`.DS_Store` and `.gitignore` get packed** unless they're listed in `.aixignore`.
- **Studio needs the developer account linked to a Hi Rokid account.** Until it is, Rokid's agent list API answers code 40003 "必须绑定海外账号" (must link an overseas account), so Studio shows "No agents yet", import fails with "云端智能体列表尚未就绪" (the cloud agent list isn't ready) and "Create with AIUI Coding" fails with "新建智能体失败". Fix: open `https://account-web.rokid.com/?lang=en&checkbind=1`, then in **Link Hi Rokid Account** enter the Hi Rokid app's email and the 6-digit code it sends.
