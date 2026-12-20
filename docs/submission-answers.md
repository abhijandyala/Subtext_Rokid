# Final submission: answers to paste

Answers for every question on the Rokid Glasses Hackathon final submission form
(forms.gle/XrssKAL5asLe5RD89), due **Saturday, December 20, 2026, 11:59 PM ET**. Paste each one into its
field. Anything in **[square brackets]** is yours to fill in or confirm before you submit.

**Check before you paste:**
- **[ ] Teammate notes and rejoin on the device:** both are in rokid-1.4.4, but the notes only record them
  in the simulator. If you saw a Telegram note land on the lens or reopened Subtext mid-pitch during
  device testing, move them to "Tested on the glasses" in question 11.
- **[ ] Contributions (question 6):** check each person's line is how you'd describe it.
- **[ ] Timestamps (question 20):** fill them in from the final AR demo video.
- **[ ] Phone:** which phone and OS you ran Hi Rokid on (question 12).

---

## About the team

**1. Team name:** Subtext

**2. Your full name:** [your full name]

**3. Your email address:** [the email from your original application]

**4. Project title:** Subtext

**5. Describe your project in one sentence.**

Subtext puts the next line of your talk on your Rokid Glasses and answers the questions you get, so you
can present without looking down at notes or losing your place when someone interrupts.

**6. Final team members and contributions**

- **Abhi Jandyala ([email]):** the speech service (speech to text, matching what you say to your deck,
  answers from the deck, the web and the team), the phone app, the spoken script lines, the review, the
  lens text and timing, and the demo video, deck and pitch.
- **Adhvik Vala ([email]):** the Rokid AIUI agent's first build and device testing on the real glasses,
  the temple controls, the AR real-device demo recording, and the early speech-service work.

---

## Project description

**8. Who is your project for, and what problem does it solve?**

Subtext is for anyone giving a talk that matters and might get interrupted: students at demo days and
class presentations, founders pitching to judges or investors, and people in job interviews or project
reviews.

The problem is losing your place. You practiced the talk, then someone cuts in with a question, you
answer it, and when you turn back your next point is gone. The usual fix is to look down at notes or a
laptop, which means looking away from the people you're trying to convince. A teleprompter doesn't help
either, because it scrolls a fixed script and loses you as soon as you paraphrase, skip ahead or take a
question.

**9. How are Rokid Glasses used?**

1. **Before the talk (phone):** you upload your slides (PDF, PowerPoint or Word) in the Subtext phone app.
   It pulls out every point and number, asks you which number is right when two slides disagree, and
   turns each slide into a sentence you'd say out loud. You can play it back, edit it, and pick how much
   help you want (Coach me, Standard or Calm).
2. **On the glasses:** you say "Hi Rokid, open Subtext". The lens shows a big "Ready · Start on your phone".
3. **Start (phone):** the glasses' mic starts streaming to our speech service. The lens shows your next
   line: one sentence from your own slides.
4. **During the talk (glasses):** the line moves on as you make each point, by meaning rather than exact
   words, so you can say it your own way or skip ahead. It waits for a half-second pause before changing,
   so it never talks over you. If you say a wrong number, the lens shows the right one. A clock in the
   corner counts down and warns you when you run over.
5. **Questions (glasses):** in Q&A mode the glasses' mic hears the whole room. When someone asks a
   question, the lens shows a one-sentence answer from your slides. If your slides don't cover it, it
   searches the web and labels the answer "ANSWER · WEB". If there's still nothing, the question goes to
   your teammates on Telegram, and their reply shows up on your lens.
6. **Controls (glasses):** a tap on the temple hides whatever is on the lens; a swipe brings it back; two
   swipes forward end the talk. The "Hi Rokid" wake word is blocked while Subtext is open.
7. **After the talk (phone):** a review of your time against the limit, each slide's time, what you
   covered and skipped, numbers you left out, every question you got, your pace and the transcript.

**Rokid features used:** an AIUI agent with a full-screen page on the monochrome green lens, the
microphone through `getRecorderManager` (16 kHz PCM, set to omnidirectional so it hears the room), a
WebSocket to our server, the temple touchpad keys, and wake-word blocking.

**Why glasses:** they're the only place your notes can sit in front of you while you keep looking at your
audience, and their mic is already where the conversation is.

**What runs where:** the lens, mic and controls run on the glasses (AIUI agent). Speech to text
(Deepgram), matching speech to the deck and writing answers (OpenAI), pause detection and the review run
in our speech service on Railway (cloud). Pitches, settings, reviews and Telegram notes are kept by a
service on the presenter's laptop. Upload, rehearsal, Start, the live mirror and the review are in the
phone app.

**10. What did you build during this hackathon?**

Subtext started as a smaller project for the DoraHacks Heads Up hackathon (first commit November 24,
2026) on Even G2 glasses: the first speech service, the laptop service and a first lens app that showed a
cue only when you paused.

During the Rokid Glasses Hackathon (from December 3) we built:

- **The Rokid AIUI agent** (versions 1.0.15 to 1.4.4): the full-screen lens, the mic stream, the temple
  controls, wake-word blocking, a self-test page for the device, and the relay that lets the phone start
  and end talks on the glasses.
- **One line that follows you:** the next line stays on the lens and moves on as you make each point,
  following your meaning instead of your exact words.
- **Spoken script lines:** each slide turned into a sentence you'd actually say, with a Script screen on
  the phone to read, hear and fix them.
- **Q&A:** the room mic, answers from the slides, the conversation and the web, and unanswered questions
  sent to the team on Telegram, with their replies on the lens.
- **Timing:** the lens clock, over-time warnings and a Q&A timer.
- **The redesigned phone app and review**, presets (Coach me, Standard, Calm), rejoining a talk after
  Subtext is reopened, and teammate notes on the Rokid lens.
- **Fixes from testing on the real glasses:** the room mic, whole sentences over up to four rows, cues
  that stay up at least 6 seconds, answers that wait for the AI instead of swapping mid-read, and no false
  number checks or jumps ahead.

Technologies: TypeScript, Rokid AIUI (Ink), Node 22, Deepgram, OpenAI, Railway, Telegram Bot API.

**11. What works today, and what are the limitations?**

**Tested on the Rokid Glasses (December 16 to 19), working:**
- Installing the agent through AIUI Studio and opening it with "Hi Rokid, open Subtext".
- Starting and ending a talk from the phone, with the mic streaming to our server over the phone's
  connection.
- The next line on the lens moving on as the speaker talks, in whole sentences.
- Questions asked from across the room being heard (after switching the mic to omnidirectional in 1.4.4)
  and answered on the lens, including a web answer about which computers the CrowdStrike outage hit.
- Number checks, the lens clock, the temple controls and wake-word blocking.
- The review on the phone after a real talk.

**Tested in the simulator only:** [teammate notes on the Rokid lens and rejoining after Subtext is
reopened; move these up if you've seen them on the device]. `npm run sim:rokid` runs the whole loop with
the real code and simulated glasses.

**Known limits:**
- A double tap is Rokid's back gesture and closes Subtext; an agent can't block it. The talk keeps running
  on the server for 60 seconds, so reopening Subtext carries on.
- The laptop has to be on, and the phone has to be on the same Wi-Fi as the laptop.
- It can't tell who is speaking, so in Q&A it treats any question as one to answer.
- Speech recognition can mishear a word or number.
- Updating the glasses package sometimes failed with "failed to download"; giving each upload a new file
  name fixed it.
- Battery use over a long talk hasn't been measured.

**Simulated or prerecorded in our videos:** [list anything in the final demo video that isn't the real AR
recording, or write "None: the demo is a real-device AR recording"].

**12. What additional dependencies does your project have?**

- **Hardware:** Rokid Glasses, paired with the Hi Rokid app on a phone ([phone model and OS]). A laptop
  for the notes service, on the same Wi-Fi as the phone.
- **Rokid:** a Rokid AIUI Studio account to upload the agent package (rokid-1.4.4).
- **Software:** Node 22 or newer on the laptop.
- **Cloud services and paid APIs:** our speech service on Railway (must stay running for judging),
  Deepgram (speech to text) and OpenAI (matching and answers). Both are paid APIs with usage limits.
- **Optional:** a Telegram bot for teammate notes.
- **Internet:** required for the glasses (through the phone or Wi-Fi), the phone and the laptop.

---

## Presentation materials

**14. Real-device demo video link (1–3 minutes):** [link to the AR demo video; YouTube unlisted or Google
Drive set to "Anyone with the link"]

**15. Presentation deck link:** [Canva link set to "Anyone with the link can view", or a PDF on Drive]

**16. Recorded project pitch link:** [link to the pitch recording]

---

## Testing and verification

**18. How can judges verify your project?** Recorded real-device demo with supporting documentation.

**19. Test build or access link**

N/A. The glasses package has our server's access token built in, so we can't share it publicly. The demo
video is an AR recording from the Hi Rokid app showing the full workflow on the real glasses, and the
repository (github.com/abhijandyala/Subtext_Rokid) has the complete source, the build steps for anyone
who wants to run their own copy, and `npm run sim:rokid`, which runs the whole loop with simulated
glasses and no paid APIs. The submitted version is rokid-1.4.4.

**20. Setup and testing instructions**

**Running your own copy** (full steps in the README):
1. `git clone https://github.com/abhijandyala/Subtext_Rokid.git`, then `npm run setup`.
2. Put Deepgram and OpenAI keys and an access token in `speech-service/.env`, and run the speech service
   somewhere the glasses can reach over `wss://` (we use Railway).
3. On the laptop, point `notes-service/.env` at the speech service and run `npm run demo:up -- --no-sim`.
   It prints the phone link.
4. Build the glasses package with `npm run live -- --server wss://<host>` in `glasses-rokid/`, pack it with
   `aix-cli`, upload it in AIUI Studio (Device Debug), and in Hi Rokid choose Settings → Developer
   Options → AIUI → Update glasses resource.
5. Say "Hi Rokid, open Subtext", upload a deck on the phone, and press Start.

**Without glasses:** `npm run sim:rokid` runs five pitches through the real code with simulated glasses
and prints its checks.

**What the demo video shows:**
- **[0:00]** Opening Subtext on the glasses: the lens shows "Ready".
- **[0:00]** Pressing Start on the phone: the lens shows the first line.
- **[0:00]** Talking: the next line moves on as each point is made.
- **[0:00]** A question from across the room, and the answer on the lens.
- **[0:00]** [A web answer, a teammate note, the clock, or other moments you kept in the cut.]
- **[0:00]** Ending the talk, and the review on the phone.

**Known limits:** see question 11. No test account is needed.

**21. Source code or supporting materials**

https://github.com/abhijandyala/Subtext_Rokid (the `main` branch). The README covers the architecture,
setup and limits, and `docs/rokid/` has our device-test notes and what we learned about the platform.

---

## Final checks and public showcase

**23 and 26 (confirmation and terms boxes):** read them and tick them yourself.

**24. Additional notes for the judges (optional)**

We tested on the real glasses from version 1.0.15 to 1.4.4, and the device tests changed the design: the
mic now hears the whole room, the lens waits for a half-second pause before changing, and answers stay up
long enough to read. Slide 6 of our deck compares Subtext with Rokid's built-in teleprompter, which is
great for reading a speech but isn't built for talks where people interrupt.

**25. Public showcase materials (optional):** [for example: "Same demo video, deck and pitch. Credit:
Abhi Jandyala and Adhvik Vala."]
