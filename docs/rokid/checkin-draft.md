# Midpoint check-in: draft answers (Step 7)

**Due:** Wednesday, December 17, 10:00 PM ET (moved from Dec 10 by Sihan's email of Dec 8). It's a written Google Form, emailed closer to the date. It asks for progress, next steps, technical or device blockers, and a link to the work in progress. Paste these answers into the form's fields and adjust them to its questions. Update anything that changes before the 17th, especially if the glasses arrive.

**Final submission:** Saturday, December 20, 11:59 PM ET. It needs a project description, a 1–3 minute video of the core workflow on Rokid Glasses, a presentation deck and a recorded pitch.

---

**Project name:** Subtext

**Team:** Abhi Jandyala, Adhvik V.

**Link to work in progress:** https://github.com/abhijandyala/Subtext_Rokid (branch `abhijandyala`). The Rokid agent is in `glasses-rokid/`, and the progress notes are in `docs/rokid/`.

## One-line summary

Silent speaking cues for students pitching at demo days and competitions. You upload your pitch deck. While you talk, the glasses stay quiet. When you pause or lose your place, the lens shows your next point, a number from your own slides, or the answer to a judge's question, in a few words.

## Progress so far

- **The Rokid agent (AIUI):** a full-screen cue page in Rokid's monochrome green. It shows the label, cue, teammate note and status lines at the bottom of the lens, with the top kept clear.
  - Temple controls: a tap hides a cue, a double tap brings it back, and two swipes forward end the pitch.
  - The wake word is blocked during a pitch.
  - All 26 cue types and statuses render in AIUI Studio's simulator and in `aix preview`. `aix check` is clean, and the agent has 97 tests.
- **Live cues, end to end in the simulator:** the agent records audio with `wx.media.getRecorderManager` (16 kHz PCM, 250 ms frames) and streams it over `wss://` with an access token to our backend on Railway. The backend transcribes it (Deepgram), matches it to the student's deck (OpenAI) and sends cues back. The lens shows them through the same cue rules as our Even G2 version.
  - In a test streaming a recorded 59-second pitch from the Rokid runtime, every cue arrived and the session ended cleanly.
  - Cues arrived 28–125 ms after a pause was detected (median 63 ms), about 1.0–1.1 s after the speaker stopped, by design.
- **The backend:** deployed on Railway with token auth, usage limits, reconnect handling and a remote test tool.
- **The phone app for students:** upload your pitch deck, see what it learned (each point and number linked to its slide), press Start, then get a review in the order judges care about:
  - time per section;
  - questions you answered or left open;
  - numbers you got wrong;
  - points you missed.

  A first-time student gets from upload to Start in a few seconds. Teammates can send a quiet note to the lens through Telegram.
- **Found and handled on Rokid's runtime:**
  - Ink's TypeScript can't run `private`/`readonly`, optional parameters or `declare const`; when it hits one, the page silently fails to load. We guard against these with a test.
  - `SocketTask.send()` takes the data directly.
  - `aix preview` can't send WebSocket headers, so we fall back to a token in the query.

## Next steps (to December 20)

1. Install the agent on the glasses as soon as they arrive. A self-test page is already built and tried in the simulator. It checks the real microphone's frames, the WebSocket through the phone with Wi-Fi off (header, pings and 3 minutes of audio), the temple keys, wake blocking and battery, and shows pass or fail on the lens. Then a real pitch on the glasses.
2. Tune when cues fire, based on real latency on the device.
3. Record the 1–3 minute demo on the glasses, the presentation deck and the recorded pitch, wearing Subtext.

## Blockers and questions

- **Device:** our loaner glasses haven't arrived yet, and we have no tracking number (we understand ours is in the batch shipping from mainland China). Everything above runs in the simulator, but the on-device checks and the demo video need the glasses. Any shipping estimate would help us plan.
- **Questions for the Rokid team** (also posted in the Discord channel):
  1. Do WebSocket connections (`wx.connectSocket`) go through the phone's connection when the glasses' Wi-Fi is off, the way `fetch`/`wx.request` do?
  2. Does `getRecorderManager` in PCM mode give 16-bit little-endian samples? Can it record in `far-field` or `omnidirectional` mode, so a judge's question from across the room is picked up?
  3. Does the glasses' native `wx.connectSocket` send custom headers (`Authorization`)? Does the socket answer server ping frames, so long connections aren't dropped?
  4. In the full-screen `_blank` page, does `preventDefault()` in `onVoiceWakeup` and `onKeyUp` reliably stop the assistant and Rokid's back gesture?
  5. When will the agent-building skills and workflow from Weiqi's workshop be shared?
