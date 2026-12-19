# Subtext on Rokid Glasses: demo video script

For the Rokid Glasses Hackathon final submission (due Saturday, December 20, 11:59 PM ET). Length: **about
2:30**; the limit is 3:00. The earlier Even G2 script is kept in [demo-video-script-g2.md](demo-video-script-g2.md).

**Rules for this video**
- **The pitch is filmed on the real glasses.** Nothing in the PRESENT chapter comes from a simulator.
- **How the lens gets on screen:** the phone's live screen mirrors the lens (same messages, same rules).
  Screen-record it during the take and place it in a corner, captioned "Live mirror of the lens". If you
  also film through the lens, say so in a caption. Never present the mirror as a shot through the glasses.
- **Use the sample deck** so the cues are the same every take.
- **Tap once.** Two quick taps are Rokid's back gesture and close Subtext. If that happens in a take, say
  "Hi Rokid, open Subtext": the pitch carries on within a minute. That recovery is worth showing once.
- **A real pitch costs a few cents** of speech-to-text. Each run needs Abhi's OK.

## Structure

| Time | Chapter | What it shows | Judging row it serves |
|---|---|---|---|
| 0:00–0:15 | Hook | One question and a student loses their place | Use case |
| 0:15–0:45 | PREPARE | Upload the deck, check what it learned, press Start | Workflow |
| 0:45–1:50 | PRESENT | Blank lens, then a cue at each stall, on the real glasses | Role of the glasses |
| 1:50–2:15 | REVIEW | The review on the phone | Workflow |
| 2:15–2:30 | Why glasses | Not a teleprompter; end card | Role of the glasses |

## Beat by beat

### Hook (0:00–0:15)
| Time | Picture | Voiceover |
|---|---|---|
| 0:00 | A student pitching to two judges, slide up behind them | "You rehearsed this twenty times." |
| 0:05 | A judge interrupts: "How many paying customers?" The student freezes and looks at the laptop | "Then one question, and your place is gone." |
| 0:10 | Title: **Subtext** · silent cues on Rokid Glasses | "Subtext gives it back, without anyone seeing." |

### PREPARE (0:15–0:45), phone screen recording
| Time | Picture | Voiceover |
|---|---|---|
| 0:15 | **New pitch** → your name → **Upload your deck** | "The night before, give it your deck." |
| 0:22 | **What it learned**: points and numbers, each linked to a slide | "It learns your points and your numbers, and shows you where each came from." |
| 0:30 | A fact that disagrees: tap **Use 30** | "If two slides disagree, you decide once." |
| 0:36 | Glasses on: "Hi Rokid, open Subtext". Lens: "Ready · start on your phone" | "Open Subtext on the glasses." |
| 0:41 | Phone: **Start**. Lens: "Listening", then blank | "Press Start. It says it's listening, then gets out of the way." |

### PRESENT (0:45–1:50), one continuous take on the real glasses
Record at the same time: the camera on the speaker, and the phone's live screen. Clap once to line them up.

| Time | Speaker | Lens (mirror in the corner) | Voiceover |
|---|---|---|---|
| 0:45 | Pitching fluently through slides 1–2 | blank | "While you speak well, the lens is empty. That's the point." |
| 0:55 | Stalls, pauses | **NEXT · SLIDE 3** / Traction · school pilot | "Stall, and your next point is there. A few words, not a script." |
| 1:05 | Judge: "How many paying customers?" | **ANSWER · SLIDE 3** / 30 paying customers | "A judge asks. The answer comes from your own slides." |
| 1:15 | "We have 13 paying customers…" | **CHECK** / Deck says · 30 customers | "Say the wrong number and it checks you, quietly." |
| 1:24 | Taps the temple once | cue hides | "One tap hides a cue. A swipe back brings it back." |
| 1:30 | Teammate sends a Telegram message | **Adhvik · Mention the pilot** | "A teammate can send one line from Telegram." |
| 1:38 | Near the time limit | **TIME** / 0:30 left · wrap up | "And it keeps an eye on the clock." |
| 1:45 | Phone: hold **End** | "Ended · review on phone" | — |

The lens wording above is indicative: use what the take shows. Keep only the cues that fire in the take.
Don't fake one in the edit.

### REVIEW (1:50–2:15), phone screen recording
| Time | Picture | Voiceover |
|---|---|---|
| 1:50 | The review opens: time per section | "Afterwards, the phone shows how it went." |
| 1:58 | Questions answered and left open; the wrong number | "The question you answered. The number you got wrong." |
| 2:06 | Points missed, pace and fillers | "What you skipped, and how you sounded." |

### Why glasses (2:15–2:30)
| Time | Picture | Voiceover |
|---|---|---|
| 2:15 | Split: a teleprompter scrolling a script · the blank lens with one cue | "A teleprompter makes you read. Subtext stays out of the way until you need it, and it listens to the room." |
| 2:24 | End card: Subtext · the repo link · "Built on Rokid Glasses with AIUI" | — |

## Captions that must appear
- "Filmed on Rokid Glasses." on the PRESENT chapter.
- "Live mirror of the lens" wherever the phone's mirror stands in for the lens.
- If a part is not from the device (for example a rehearsal run with the phone's microphone), say so on
  screen.

## Before recording
1. A fresh glasses build from `main` is installed and opens to "Ready · start on your phone".
2. `npm run demo:up -- --no-sim` on the laptop; the phone page is open; the Start screen says "Glasses ready".
3. Settings: the preset you will demo (Standard), text size as chosen in the readability test.
4. One full rehearsal with the sample deck, including a deliberate close and reopen.
5. Close every simulator or preview window that holds a live copy of the glasses app.
