# Section 3 — The phone (Abhi)

**Scope.** Everything the speaker touches on the phone:
- create a talk, upload or paste material, and see what was read
- add, remove or correct context, and fix conflicting facts
- set the team, sections and an optional time limit, and invite teammates
- Start and End, with a live status
- after End, the review: the full transcript, strengths, pacing, answered questions and missed points

A speaker who trusts the material can start without editing anything.

**Not in scope:**
- **Adhvik:** extracting points from material, finding conflicts, recognition, coverage, and writing the
  review. The phone sends material and decisions to him and shows what he returns. Until his service is
  connected, a fake one stands in, and everything it produces is labelled simulated.
- **Section 4 (prep conflicts in the bot):** the Telegram side of conflicts. It reads and writes the same
  conflict record that this section builds (P5).
- **Section 1 and 2:** the lens, gestures, audio and Telegram notes are done. This section replaces the
  temporary dev panel with real screens and reuses the notes-service phone API (T10).

**Deadline context.** Submission is Sun Nov 29, 2:59 p.m. ET (PRD p.28), and today is Nov 27. Section 4
also needs time. So this plan has a **must-ship path** for the video (marked ★). Everything else is cut
first if time runs out.

**Why it matters for judging** (PRD p.30):
- **25% read and write:** "Resolve a factual collision by voice or touch and update a shared bot card.
  Demonstrate that the confirmed decision arrives at the actual service." That's P5, together with section 4.
- **20% technical execution:** "trace the cue to a real slide". That needs source references on the phone
  (P2, P4). "A judge should be able to set up the app from the repo" (P0, P11).
- **The video** (PRD p.34) opens on the phone, 0:00–0:35: "Show the deck and the disputed number on the
  phone. Correct it once." It closes on the phone, 2:15–2:45: "End and show the phone transcript, one
  useful recovery and one missed point."

---

## Status (Nov 27, 11 p.m. ET)

| Card | State | Where |
|---|---|---|
| P0 phone shell, setup link, WebView check | ✓ done | `f1cc279`, `evidence/p0/` |
| P1 talk store and prep relay | ✓ done | `f1cc279` |
| P2 paste text and PDF upload | ✓ done | `957cf78`, `evidence/p2/` |
| P4 What the AI knows, quick start | ✓ done | `f7c7ac6`, `evidence/p45/` |
| P5 fix conflicting facts | ✓ done | `f7c7ac6`, `evidence/p45/` |
| P7 before Start, live, End | ✓ done | `945a0fb`, `evidence/p78/` |
| P8 review | ✓ done | `945a0fb`, `evidence/p78/` |
| **P6 team, sections, time limit, invites** | ✓ Nov 28: `src/phone/team.ts`; evidence `evidence/p6/` | Timing cues ("20 s left · move to ask") need a time limit and section owners from the phone |
| P9 Phone stage in `sim-test` | ✓ Nov 28: `tools/phone-stage.ts`, `evidence/p9/` | 13 tapped steps, each checked |
| P10 demo clip | **merged into the final video** | `00-finish-line.md`, card F2 |
| P11 judge setup from the repo | **moved** | `00-finish-line.md`, card F3 |
| P3 PowerPoint, Word, image-only pages | ✓ Nov 28: `src/phone/office.ts`, `office.test.ts` | |
| P13 spoken correction | ✓ Nov 28: `src/phone/voice.ts`, speech-service `src/voice.ts`; `evidence/p13/` | |
| P12 Save to Notion | ✓ Nov 28: notes-service `src/notion.ts`; tested against a fake Notion API | needs your integration to try for real |
| P8b | cut | |

**What changed on Nov 27:** Adhvik handed his half (speech and AI) to Abhi.
- His `speech-service/` is on branch `adhvik`. It answers this section's prep link unchanged.
- I checked this by relaying the sample deck and script through it: 8 sections and the 13-vs-30 conflict came back.
- The rest of his half is planned in `05-speech-and-ai.md`, and section 4 (Telegram prep conflicts) in
  `04-telegram-prep.md`.
- The order across everything is in `00-finish-line.md`.

## What the PRD and the brief require (read this first)

| Requirement | Source | Card |
|---|---|---|
| Upload or paste material, see what was read. **First milestone: a PDF deck plus pasted text.** Show which formats work, label unreadable pages. | brief p.1 | P2 ★ |
| Several sources per talk, each with **a name and a preview**. Replace an old deck, remove an attachment, add a correction in your own words. | PRD p.6 | P2 ★ |
| Text PDF, pasted script and plain text first. **PPTX speaker notes and DOCX next.** Show support per format. An image-only page gets OCR if available, or a request for pasted text. **Unreadable ≠ empty.** | PRD p.6 | P2 ★, P3 |
| Each fact keeps its page, slide or paragraph and a short excerpt. Speaker notes are labelled as notes. | PRD p.6 | P2, P4 |
| **Replacing a source** retires facts and cues from its old version. **Removing one** stops its use, even if a summary held its text. | PRD p.6, contract `source_upsert` / `source_remove` | P1 ★ |
| Optional **"What the AI knows"** view: section names, key facts, sources, assigned presenter, estimated duration. Add, delete, correct by typing. | PRD p.7 | P4 ★ |
| **Quick start:** if the speaker accepts the extracted context, one Start is enough. Unresolved material is excluded from live factual prompts, with an explanation on the phone. | PRD p.7, brief p.1 | P4 ★, P7 ★ |
| Conflict screen: "13 in slide 3; 30 in script paragraph 6". Show both excerpts. **Use either, enter another value, or exclude.** A spoken correction gets a read-back. | PRD p.8 | P5 ★ |
| Recency alone can't decide which number is true. | PRD p.8 | P5 |
| **The phone and the bot read the same conflict record.** Only the speaker may change approved facts. A teammate tip stays separate. | PRD p.8 | P5 (+ section 4) |
| "Resolve 13 vs 30 on the phone while the bot still has the old prompt open. **A stale Telegram selection must prompt a refresh** and keep the latest decision." | PRD p.8 | P5 (record) + section 4 (bot) |
| **"Show when that correction takes effect."** | brief p.1 | P5 ★ |
| Team: number of presenters, names, sections, and who wears the glasses. | PRD p.18 | P6 |
| Optional total duration and **section budgets**, from the speaker or from material length, with time reserved for the close. No limit = never "late". | PRD p.17 | P6 |
| Invite a teammate from the phone with a short-lived link. | PRD p.16 | P6 (API done in T10) |
| Explain what goes to transcription and AI providers **before Start**. Tell participants a transcript is made. Show recording state. Transcript access is visible before the session starts. | PRD p.19, p.23 | P7 ★ |
| "Mic disconnected", **offer reconnect on the phone**, mark gaps. Degraded service is visible. | PRD p.23 | P7 |
| End: overview with strengths, **pacing by section**, questions answered and outstanding, points missed. **Each links to a timestamp and source.** | PRD p.19, brief p.1 | P8 ★ |
| Transcript with timestamps and uncertainty. **Gaps marked as missing, never filled from the script.** Correcting transcript text is allowed. | PRD p.19 | P8 ★ (correcting: P8b) |
| **Deletion on the phone. Sharing the transcript is an explicit speaker action.** Teammates get only their own notes and delivery state. | PRD p.19 | P8 |
| Reopening Review never restarts audio or creates a session. | PRD p.21 | P8 |
| Optional: save a corrected fact or the debrief to a **Notion** page "when chosen by the speaker" (the AI Assistants & Work track's core). | PRD p.27 | P12 (stretch) |
| Use a synthetic deck and consenting people in demo footage. | PRD p.23 | P10 |

## Platform facts that shape the design

Checked Nov 27 2026 against the installed SDK (`@evenrealities/even_hub_sdk` 0.0.16, its README and types)
and npm. *Unverified* means we haven't run it on a real phone yet.

| Fact | Consequence | Card |
|---|---|---|
| The phone screen **is the same web page** as the glasses app, running in the Even app's **Flutter WebView** (`flutter_inappwebview`). | The phone UI lives in `glasses-app/` as DOM screens next to the lens code. One build, one app. | P0 |
| The SDK's own pickers return **images only**: `pickImageFromAlbum()` (single select) and `captureImageFromCamera()` give `{name, mimeType, size, base64}`. **Nothing for PDFs.** | A PDF must come through a normal `<input type="file">`. | P0, P2 |
| Whether `<input type="file">` opens a picker in Even's WebView is **unverified**. iOS WKWebView usually shows one. On Android it only works if the host app implements a file chooser (the Flutter plugin can; we don't know if Even enabled it). Even's docs don't mention it. | **Pasted text always works.** The same page also runs in any normal browser: on the laptop it's `http://localhost:5173`, on the phone it's the LAN URL. A PDF can be added there, and the Even app reads the same talk from the service. P0 checks the WebView on a real phone if one is available. | P0, P2 |
| Storage: `bridge.setLocalStorage` / `getLocalStorage` (strings) are in the host. Browser `localStorage` also works in the simulator. | Talks, sources and decisions live in **our service**, not the phone. The phone keeps only its owner token and the last open screen. | P0, P1 |
| The Even app enforces the `network` whitelist in `app.json` on a real phone. The simulator doesn't. The server must also send CORS headers (notes-service already does, T10). | Before running on a real phone: whitelist the laptop's LAN address for the service, plus Adhvik's gateway. Start the service with `NOTES_HOST=0.0.0.0`. | P0, P11 |
| **pdf.js** (`pdfjs-dist` 6.5.438, Nov 1 2026) extracts text per page in the browser. `getTextContent()` gives the text, and the operator list shows whether a page paints images. A worker thread keeps the UI smooth. A `legacy` build exists for older engines. | Extract on the phone or browser and send **text units, not the file**, to the service. Then the original PDF never needs storing (privacy, PRD p.23). Page with images but no text = **"image only, can't read"**. Page with neither = **"empty"**. If the WebView's engine is too old for pdf.js 6, use the legacy build, or extract on the service with `unpdf` 2.2.3 (also pdf.js). | P2 |
| **PPTX** is a zip: slide text is in `ppt/slides/slideN.xml`, speaker notes in `ppt/notesSlides/notesSlideN.xml`. `jszip` 3.10.2 reads it. **DOCX**: `mammoth` 1.13.0 gives paragraphs. | Both are next after PDF + paste (P3). They're small, browser-only libraries. | P3 |
| **OCR**: `tesseract.js` 7.0.0 runs in the browser, but it's large (it downloads a language model) and slow on phones. | Optional for image-only pages. The default is "can't read: paste its text". | P3 |
| The prep messages (`talk_upsert`, `source_upsert`, `source_remove`, `correction_confirmed` → `prep_result`, `conflicts`) are already typed in `src/contract/events.ts`. **The fake gateway doesn't answer them yet.** | P1 adds a fake prep responder, labelled simulated, so the phone works before Adhvik's service does. | P1 |
| The contract has **no way to say "this correction is now in use"**, and no message for correcting transcript text. | Two small contract additions to agree with Adhvik (open decision 4): `prep_result.basis` lists the `correction_id`s it used, and an optional `transcript_correction`. | P5, P8b |

## Architecture decision

```
 Phone screen (glasses-app, same page)  ──HTTP──►  notes-service  (rename later: "talk service")
   talk · sources · outline · conflicts            SQLite: talks, presenters, sources + revisions + units,
   team · invites · Start/End · review              corrections (versioned), prep results, conflicts,
        │ pdf.js / paste → text units               sessions, notes, reviews
        │                                                  │ prep messages (contract)
        └──WebSocket (live, unchanged)──► Adhvik's gateway ◄┘  prep_result, conflicts, session_review
                                          (fake gateway until connected: simulated)
```

- **Our service owns the talk.** notes-service already has talks, presenters and an owner-token phone
  API (T10), and section 4's bot reads conflicts from it too. Sources, corrections and stored results go
  there as well. One SQLite file, one process, so it runs on the laptop like section 2.
- **The phone extracts, and the service stores text units**, each with a `ref` (`slide 4`), a `kind` and
  a `readable` flag (contract `source_upsert`). Files never leave the device.
- **The service relays prep to Adhvik** and stores what comes back. It keeps only results whose `basis`
  matches the current source revisions, so a reply about an old deck is discarded (contract
  `prep_result`).
- **Corrections are versioned records** with an author (`phone` or `telegram`). A decision made against
  an old version is refused with "this changed: here's the latest". That's PRD p.8's stale-selection
  test, and the bot in section 4 uses the same rule.
- **Live is unchanged:** Start and End drive the existing session code (section 1). The review screen
  reads Adhvik's `session_review` (stored by the service) and the session's notes (T10 API).
- **UI:** plain TypeScript and DOM, as in section 1, with a tiny render helper and no framework. That
  keeps the bundle small and the WebView risk low. **Preact 11.2.0** (about 4 kB) is the alternative if
  the screens grow (open decision 2). Dark theme to match Even's surfaces, sized for a 390 px phone.

---

## Order and dependencies

```
A Foundation   P0 ★ → P1 ★
B Material     P2 ★ → P3
C Prepare      P4 ★ · P5 ★ · P6
D Live         P7 ★
E Review       P8 ★ (P8b transcript correction)
F Proof        P9 → P10 ★ → P11
Stretch        P12 Notion export · P13 voice correction
```

**Must-ship path (★):** P0 → P1 → P2 → P4 → P5 → P7 → P8 → P10. That's enough for the video's phone beats
and for "read and write".

Rough calendar:
- **Nov 27 night:** P0, P1
- **Nov 28 morning:** P2, P4, P5
- **Nov 28 afternoon:** P7, P8, P9
- **Nov 28 evening:** P10, then section 4
- **Nov 29 morning:** P11 and the submission video

P3, P6's budgets, P8b and the stretch cards are first to go.

---

## A · Foundation

### ✓ P0 ★ · Phone shell, setup and the WebView check
**Goal:** Real phone screens replace the dev panel, in the simulator, a phone browser and (if available)
the Even app.

**Build**
- `glasses-app/src/phone/`: screens **Talks → Talk (Material · What the AI knows · Conflicts · Team) →
  Live → Review**. Hash routing. Plain DOM with a small `h()` helper.
- Back stays in the page. The current dev controls move under a hidden "dev" toggle.
- **Connecting to the service:** the phone needs the service URL and the owner token.
  - Dev: `npm run app-url` already prints a URL, and it gains `phone_token`.
  - Phone: a one-time setup QR printed by `npm run phone-setup` in notes-service.
  - The token is saved with `bridge.setLocalStorage`, falling back to `localStorage`, and the URL is then
    cleaned with `history.replaceState`.
  - The token is never logged and never shown in screenshots.
- **WebView probe** (dev toggle): does `<input type="file">` open a picker, and with which `accept`
  types? Are clipboard paste, fetch to the service's LAN address, and `bridge.setLocalStorage` available?
  Results go to the dev panel and `evidence/p0/`.
- Add the `network` permission to `app.json` with the laptop's LAN origin (dev) and Adhvik's gateway.
  Explain it in the README.

**Done when:**
- The shell loads the talk list from the service in the simulator and in a 390 px browser.
- The probe report is saved, including the Even app on a real phone if one is available.
- Otherwise the report says "not run on a phone".

### ✓ P1 ★ · Talk store and the prep relay
**Goal:** Talks, sources and decisions survive restarts, and reach Adhvik's service in the contract's
shape.

**Build** (notes-service, migration V3):
- **New tables:**
  - `sources` (source_id, talk_id, name, format, active, revision)
  - `source_units` (source_id, revision, ref, kind, text, readable)
  - `corrections` (correction_id, talk_id, conflict_id?, resolution, option_index?, value?,
    author_presenter_id, via, version, at)
  - `prep_results` and `conflict_sets` (raw JSON plus basis)
  - `reviews` (session_id, JSON)
- **Talk fields:** `time_limit_s?` and `wearer_presenter_id`. Presenters get ordered `sections`.
- **API:**
  - `PUT /talks/:id` (extended)
  - `POST /talks/:id/sources` (units in the body; a new source or a new revision)
  - `DELETE /talks/:id/sources/:sid`
  - `GET /talks/:id/prep` (latest valid result, conflicts and corrections)
  - `POST /talks/:id/corrections`
  - `GET /sessions/:id/review`
- **Relay to Adhvik:** every change sends the matching contract message (`talk_upsert`,
  `source_upsert`, `source_remove`, `correction_confirmed`), each with a stable `msg_id`. Results whose
  `basis` doesn't match the current revisions are dropped and logged.
- **Fake prep responder** (fake gateway, labelled simulated):
  - one section per slide or paragraph group
  - points = sentences that hold a number or a named fact
  - a fixture rule that finds the "13 vs 30 paying customers" conflict
  - a canned `session_review` after End, built from the session's transcript lines

**Done when** tests show:
- A replaced source makes results from the old revision disappear.
- A removed source is gone from `GET /prep`, even though an older stored result mentioned it.
- A restart keeps everything.
- Replaying a message changes nothing.

---

## B · Material

### ✓ P2 ★ · Paste text and PDF upload, with what was read
**Goal:** The brief's first milestone: a PDF deck plus pasted text, each showing exactly what was read.

**Build**
- **Add material:** "Paste text" (always available) and "Upload PDF". Before picking, the screen
  shows what works:

  | Format | Status |
  |---|---|
  | PDF with text | ✓ |
  | Pasted text | ✓ |
  | PPTX notes, DOCX | soon (P3) |
  | Image-only pages | can't read, paste their text |

- **PDF:** pdf.js in a worker turns each page into one unit (`page N`, or `slide N` when the name
  says deck). For each page:
  - text → readable
  - images but no text → **"image only · can't read"**
  - neither → **"empty"**
- **Pasted text** splits on blank lines into `para N` units. A line starting `Notes:` becomes
  `speaker_notes`.
- **Each source card:** its name (editable), format, unit count, a preview of the first readable unit,
  and a badge per unreadable unit. Tapping a unit shows its full text.
- **Actions:** **Replace** (a new revision of the same source), **Remove** (with confirmation), and
  "Add a note in my own words" (a pasted source named "Speaker note").
- **Fixture:** `fixtures/pitch-deck.pdf`, synthetic, made by a script with `pdf-lib`.
  - Slide 3: "13 paying customers this month"
  - Slide 4: "First customer within 48 hours at $30 per month"
  - Slide 5: image only
  - Slide 6: empty
  - Plus `fixtures/script.txt`, whose paragraph 6 says "30 paying customers this month".

**Done when:**
- In the simulator and a 390 px browser, the fixture deck shows 6 units, with slide 5 "image only" and
  slide 6 "empty".
- The script shows its paragraphs.
- Replace gives revision 2, and Remove clears it everywhere.
- Screenshots of each go to `evidence/p2/`.

### ✓ P3 · PPTX speaker notes, DOCX and image-only pages
**Result (Nov 28):**
- **PowerPoint:** jszip 3.10.2. Slides in presentation order, and speaker notes as `notes N` (only the
  notes' body: no slide image or number). A slide that is only a picture is unreadable.
- **Word:** mammoth 1.13.0. Paragraphs, with "Notes:" kept as the speaker's.
- **Picture-only pages:** "Type this page's text" saves a new version with that page readable.
- **Samples:** a PowerPoint and a Word file, next to the sample deck and script.
- Tried in the browser; 3 tests.
- **OCR was not built.**

**Build**
- **PPTX** with `jszip`: slide text plus `speaker notes N` units, kept as notes.
- **DOCX** with `mammoth`: paragraphs.
- **Image-only pages:** "Paste this page's text" opens a box tied to that unit.
- **Optional OCR** with `tesseract.js`, on request only. The result is labelled "read by OCR · check it".
- The format table updates to match.

**Done when:** a fixture PPTX shows slides and notes separately, a DOCX shows paragraphs, and an
image-only page can be filled by pasting.

---

## C · Prepare

### ✓ P4 ★ · "What the AI knows" and quick start
**Goal:** The speaker can see, and trust or fix, what the live cues will draw on.

**Build**
- **Outline:** renders the latest `prep_result`.
  - Sections with title, presenter and estimated duration.
  - Points with their key details.
  - Every detail shows its source: "slide 4 · 'First customer within 48 hours…'". Tapping it opens that
    unit.
  - Unreadable units are listed at the bottom.
- **Edits by typing:**
  - **Delete a point:** an `exclude` correction for that point.
  - **Correct a detail:** a `custom_value` correction.
  - **Add a fact:** a "Speaker note" source unit.
  - Each edit shows "waiting for update" until a newer `prep_result` arrives.
- **Quick start:** a **Start** button on the talk screen, always enabled.
  - If conflicts are unresolved, a line under it says "2 facts are unresolved: they won't be used for
    live prompts".
  - That line links to Conflicts.
- **"Simulated" banner** whenever the result came from the fake responder.

**Done when:**
- The fixture shows sections and points with source links.
- Deleting a point removes it after the next result.
- Start works with the conflict unresolved, and the explanation is shown.

### ✓ P5 ★ · Fix conflicting facts
**Goal:** PRD p.8's screen. A correction that both the phone and the bot can make, the latest one
wins, and the speaker sees when it takes effect.

**Build**
- **Conflicts list** from the latest `conflicts`: subject ("Paying customers this month") and each option
  with its value, source and excerpt ("13 · slide 3 · '13 paying customers this month'").
- **Actions:** **Use 13**, **Use 30**, **Other value…** (typed), **Don't use this fact**.
- **Read-back before confirming:** "Use 30 paying customers for this talk? (from script ¶6)".
- **Saving** goes to `POST /talks/:id/corrections` with the conflict's current `version`.
  - A stale version gets **409 + the latest decision**.
  - The phone then shows "This was changed in Telegram a moment ago: 30 (script ¶6). Keep it or change it?"
  - Section 4's bot does the same.
- **When it takes effect:** each correction shows a status.
  1. **Saved**
  2. **Sent to the assistant** (relayed)
  3. **In use** (a `prep_result` whose basis includes this `correction_id`; contract addition, open
     decision 4)
  - Until Adhvik's service sends that, "in use" comes only from the fake, labelled simulated.
- **Approved facts** can be changed only by the speaker (owner token or a paired presenter with that
  role). A teammate's live note never appears here.

**Done when** tests and screenshots show:
- 13 vs 30 resolved on the phone.
- A second, stale decision refused with the latest shown.
- The status going Saved → Sent → In use.
- Corrections listed with author and time.

### ✓ P6 ★ · Team, sections, time limit and invites
**Result (Nov 28):**
- The Team tab sets presenters and who wears the glasses, an owner for each outline section, an optional
  time limit, and per-section seconds. Saving sends one `talk_upsert`, with the new optional field
  `section_budgets`.
- The real speech service then re-timed the talk: "The ask" 30 s (as set), Adhvik's, and the rest shared
  the remaining 150 s.
- Exact section titles from the phone now beat the service's keyword guesses. That was a bug found here:
  "The ask" pulled in sections that merely mentioned asking.
- **Invites:** a QR and link from the service (`qr_svg`), with Copy, Share and Done. The page watches for
  the teammate to join.
- **Teammate list:** status, and a Remove button.
- **Tests:** notes-service `prep.test.ts` (round trip, budget limits, QR) and speech-service `prep.test.ts`
  (budgets, exact titles).
- Pairing itself is T2's, unchanged. It wasn't re-run with real Telegram, because your account showed a
  login alert.

**Build**
- **Team:** presenters (name, who wears the glasses), and sections assigned by drag or picker from the
  outline. The result is sent as `talk_upsert`.
- **Time limit (optional):**
  - A total, plus section budgets.
  - With no budgets, they're filled from material length, with 30 s kept for the close; the speaker can
    edit them.
  - With no limit there are no budgets and no lateness.
- **Invite a teammate:** a link and QR from the T10 API, with copy and share buttons.
- **Teammate list:** each teammate with status (active / removed / blocked) and a Remove button.

**Done when:**
- A two-presenter talk with assigned sections and a 3-minute limit round-trips through `talk_upsert`.
- An invite QR shows on the phone and pairing works (T2).

---

## D · Live

### ✓ P7 ★ · Before Start, Start, live status and End
**Build**
- **Before Start (once per talk, then a link):** what is sent where.
  - Audio goes to the assistant service for transcription.
  - Material goes to it for prep.
  - Teammates see only their own notes.
  - A transcript is created, and you can delete it.
  - It also states the recording state, and that the transcript appears in Review after End.
- **Live screen:**
  - big **End**, the elapsed clock and time left
  - mic level and source, the assistant link, Telegram notes (from section 2)
  - the last cue and note in small text, and any degraded state
  - **Reconnect mic** when the mic has stopped (PRD p.23)
  - This reuses the existing session and uplink code. Nothing about the lens changes.
- **End:** goes to Review. A second End returns the same session.

**Done when:**
- Start → live → End works in the simulator from the new screens.
- The mic-loss scenario shows "Mic disconnected" plus Reconnect.
- Existing `npm run sim-test` stays green.

---

## E · Review

### ✓ P8 ★ · Review after End
**Build**
- **Overview**, from `session_review`:
  - strengths
  - **pacing by section** (planned vs actual, or actual only when there was no limit)
  - questions answered and open
  - **missed points**
  - Each item shows its timestamp ("01:14") and source. Tapping it jumps to that transcript line or
    source unit.
- **Transcript:** time, speaker label (wearer / other / uncertain) and text.
  - **Gaps show as "audio missing 00:41–00:47"** and are never filled.
- **Teammate notes:** each with sender, text, revisions and final state, from the T10 session-notes API.
- **Actions:**
  - **Copy transcript** (the explicit share)
  - **Delete session**, which removes the transcript, review and notes (T10's delete plus reviews)
  - Reopening Review never restarts anything.
- **Until Adhvik's review arrives:** "Review pending". With the fake, the review is labelled simulated.

**Done when:**
- The sample session shows an overview with linked items, a transcript with a marked gap, and its notes.
- Delete removes it.
- Screenshots go to `evidence/p8/`.

### P8b · Correct the transcript
Edit a transcript line. Needs a `transcript_correction` contract message (open decision 4), so it's done
only if Adhvik agrees. Coverage changes come back from him.

---

## F · Proof

### ✓ P9 · Automated checks and evidence (done Nov 28)
**Result:** `npm run phone-stage`, also the "Phone screens" stage of `npm run sim-test`.
- **How it drives the screens:** each step taps a visible button or link in the simulator's WebView
  (the `tap:<label>` dev hook, fake gateway only). The app then reports the screen's text
  (`dev_phone`), the step checks it, and a WebView screenshot is saved.
- **The path:** talks → the sample deck read by pdf.js in the WebView → the script → the outline →
  Use 30 → Confirm → team → Start now → Live → End twice → the review.
- **Stable:** 13 of 13, three runs in a row.
- **Found and fixed:** Start waits for the glasses' mic, which in the simulator can take about 10 s.
  The button now says "Starting…" and "Turning on the glasses’ microphone".

- **Vitest + happy-dom** for screen logic:
  - PDF unit classification (with a fixture PDF)
  - the stale-version flow
  - quick-start exclusion text
  - gap rendering
- **A "Phone" stage in `npm run sim-test`.**
  - It drives the screens in the simulator's WebView: tap via DOM in the page, with a dev hook.
  - It saves phone screenshots next to the lens frames.
  - If the simulator can't show the phone page, it uses a headless 390×844 browser.

**Done when** sim-test passes unattended with the Phone stage, and its README links the screenshots.

### P10 · Section 3 demo clip (→ merged into F2, the final video)
- The PRD's phone beats with the synthetic deck:
  1. The disputed number on the phone (slide 3 says 13, script ¶6 says 30) → corrected once.
  2. Status "In use".
  3. Start → lens → End.
  4. Review: one recovery, one missed point and the transcript.
- The AI side is the fake and labelled simulated, unless Adhvik's service is connected by then.

**Done when** `evidence/p10/demo.mp4` exists and the README links it.

### P11 · A judge can set it up from the repo (→ moved to F3)
- **README quick start:** install → `npm run dev` (service) → `npm run dev` (app) → simulator → open the
  phone screen → load the fixture deck.
- One script, `npm run demo:setup`, seeds the fixture talk.
- Tested from a fresh clone, signed out.

**Done when** a fresh clone gets to the review screen by following the README only.

---

## Stretch (only if the ★ path is done)

### ✓ P12 · Save to Notion (built Nov 28; not yet tried on a real workspace)
**Result:**
- **Save debrief to Notion** on Review, and **Save decided facts to Notion** on Conflicts.
- Each shows only when notes-service has `NOTION_TOKEN` and `NOTION_PARENT_PAGE_ID`, and does nothing
  until pressed.
- It uses Notion API 2026-03-11:
  - `POST /v1/pages` under the shared page: title, then the first 100 blocks
  - `PATCH /v1/blocks/{id}/children` for the rest
  - text split at 2,000 characters
- The debrief page has what went well, questions, missed points, pacing, teammates' notes, and the
  transcript with "Not sure who" and gaps.
- Errors are plain: a bad token, or a page not shared with the integration.
- Tested against a fake Notion server (`tests/notion.test.ts`).
- **To try it for real:**
  1. Create an internal integration at notion.so/profile/integrations.
  2. Share a page with it (••• → Connections).
  3. Put the secret and the page link in `notes-service/.env`.

"Save debrief to Notion" and "Save corrected facts to Notion" (PRD p.27, the AI Assistants & Work core).
- Uses a Notion integration token **on the service only**.
- The speaker presses it; nothing is automatic.
- Needs a Notion workspace and integration (your call).

### ✓ P13 · Spoken correction (done Nov 28)
**Result:**
- On a conflict card, **Say it** records up to 6 s. Where the WebView can't record, you pick a
  recording instead.
- notes-service sends the clip, with the conflict's options, to the speech service's
  `/v0/voice-correction`. Deepgram (pre-recorded, `mip_opt_out`) hears it, and code matches it:
  - a value that's an option → use it
  - another value → your value
  - "don't use it" → exclude
- The phone reads it back ("You said “Use 30”. Use 30 customers for …?"), and only Confirm saves it,
  through `/corrections`.
- Real Deepgram on three macOS-spoken clips: "Use 30." → option 2, "Make it 31 customers." → your
  value, "Don't use it." → exclude, in 0.2–1.3 s.
- Phone read-back: `evidence/p13/phone-readback.jpg`. The clip was fed through the file fallback:
  there's no human voice in this browser.
- **Dec 17: off the phone.** A conflict card now shows the **Use** buttons and one slim **Type a
  value**. **Say it** and **Don't use** were taken off the card; the services' `/v0/voice-correction`
  and `exclude` still work and are tested, they just have no button.
- Tests in speech-service and notes-service. The audio is never stored or logged.

Correct a conflict by voice, with a read-back (PRD p.8). It needs Adhvik's recognition and a contract
message, so it comes after his service is connected.

---

## Open decisions for Abhi
1. **Do you have a phone with the Even app?** It's needed for P0's WebView check and the network
   whitelist. Without one, the phone screens are shown in the simulator and a phone browser, and the
   README says so.
2. **UI framework:** plain DOM (recommended: small, no new risk in the WebView) or Preact (about 4 kB,
   easier if screens grow)?
3. **Where PDF upload happens if the Even WebView can't pick files:** in a normal browser on the laptop
   or phone, with the talk syncing through the service (recommended), or text-only on the Even app?
4. **Two contract additions to agree with Adhvik:**
   - `prep_result.basis` lists the `correction_id`s it applied, so the phone can say "in use".
   - Optional `transcript_correction`.
5. **When will Adhvik's prep and review be connected?** The brief says the final competition demo
   should use the connected service. Until then the phone shows the fake's output, labelled simulated.
6. **Notion export (P12):** in or out? It helps the primary track's "core integration" story, but it
   needs a Notion integration.
7. **Name:** keep `notes-service` or rename it `talk-service` now that it holds the whole talk? Renaming
   touches docs and scripts, so I'd rename after submission.

## Sources
- **Abhi's brief** (Abhi-Product-Brief.pdf): p.1 (the phone, Telegram, yours to decide), p.2 (good demo),
  p.3 (shared agreement).
- **PRD** (G2-Speaking-Assistant-PRD.pdf): pp.5, 6, 7, 8, 9, 16, 17, 18, 19, 21, 23, 27, 28, 30, 34, 35.
- **Contract:** `docs/contract.md` §4 (prep messages, `session_review`) and
  `glasses-app/src/contract/events.ts`.
- **Even SDK 0.0.16** (installed `README.md` and `index.d.ts`): album and camera pickers return images,
  host storage, Flutter WebView runtime.
- **WebView file pickers:**
  - [Median docs: file uploads](https://docs.median.co/docs/camera-and-file-uploads)
  - [flutter_inappwebview changelog (onShowFileChooser)](https://pub.dev/packages/flutter_inappwebview/versions/6.2.0-beta.3/changelog)
  - [Android WebView file input (Medium)](https://medium.com/the-missing-bit/file-upload-on-android-for-javascript-app-85cfb1ebcd33)
- **npm, checked Nov 27 2026:**
  - pdfjs-dist 6.5.438
  - unpdf 2.2.3
  - jszip 3.10.2
  - mammoth 1.13.0
  - tesseract.js 7.0.0
  - pdf-lib 1.17.1
  - preact 11.2.0
