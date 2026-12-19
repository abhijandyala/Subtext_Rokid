# Abhi ↔ Adhvik event contract — v0 DRAFT

**Status:** proposal from Abhi, **waiting for Adhvik's review**. The meaning of each message is what
we need to agree on now; field names and wire format can still change.
Source of truth in code: `glasses-app/src/contract/` (`events.ts` types, `audio-frame.ts` binary
codec, `validate.ts` runtime checks, `samples/first-customer-48h.jsonl` sample exchange).

---

## 1. Who owns what
| Decision | Owner |
|---|---|
| When a pause starts/ends (1 s rule, 0.8 s breath ≠ pause, mic gap ≠ pause) | **Adhvik** |
| Which cue, its wording, when it's spoken/stale (`cue_clear`) | **Adhvik** |
| When a teammate note's substance was spoken (`note_spoken`) | **Adhvik** |
| What the lens shows, layout, focus, tap/double tap | **Abhi** |
| Capturing audio, reporting gaps and dead mics | **Abhi** |
| Teammate notes: pairing, delivery, display, withdrawal | **Abhi** |
| Approved facts: only via `correction_confirmed` (phone or bot) | Speaker, sent by **Abhi** |

## 2. Transport (proposal)
- Adhvik's service hosts the WebSocket. The app connects as a client, because the phone WebView
  can't host a server.
- One socket per live session: **JSON text frames** for events and **binary frames** for audio
  (§5). Prep messages (`talk_upsert`, `source_*`, `prep_result`, `conflicts`) use the same shapes
  over this socket or HTTP; Adhvik's choice.
- Every JSON message has `v` (0), `type` and `msg_id`. **Receivers ignore a `msg_id` they have
  already processed**, so replays and reconnects never double-count.

## 3. Time
- All `*_ms` fields are **milliseconds since session start on the audio timeline**, computed from
  the `sample_offset` in the audio frames (16 samples = 1 ms).
- `*_wall` fields are ISO-8601 wall-clock times, for logs only.
- Gaps appear as jumps in `sample_offset` and are also announced with `capture_gap`.

## 4. Messages

### Abhi → Adhvik
| Type | When | Meaning |
|---|---|---|
| `talk_upsert` | prep | Title, team (presenters + their sections), wearer, optional `time_limit_s`. No limit = never warn about lateness. |
| `source_upsert` | prep | A source and its units (slide/page/paragraph/notes), each with `readable`. A **new revision retires** facts and cues built from older revisions of that source. |
| `source_remove` | prep | Stop using that source, even if earlier summaries contained its text. |
| `correction_confirmed` | prep | The speaker resolved a conflict: use option N, a custom value, or exclude it. Takes priority over every source for the session. |
| `session_start` | Start | Audio format plus mic source. Binary audio follows. |
| *(binary audio)* | live | 100 ms PCM frames, **including silence**. |
| `capture_gap` | live | Audio missing for `from_ms`–`to_ms`. **Never treat this span as silence or a pause.** |
| `capture_status` | live | `broken` when frames stop arriving, `resumed` when they return. |
| `ui_feedback` | live | Wearer hid or recalled a cue. **UI only; it never means "spoken."** Use it or ignore it. |
| `teammate_note` / `teammate_note_withdrawn` | live | Copy of a Telegram note so Adhvik can report `note_spoken`. Newest `revision` wins. **Never a fact.** |
| `session_end` | End | A second End for the same session is a no-op. |

### Adhvik → Abhi
| Type | When | Meaning |
|---|---|---|
| `prep_result` | prep | Sections, points, details, sources, unreadable units. `basis` lists the source revisions used; results from older revisions are discarded. |
| `conflicts` | prep | Disagreeing facts (13 vs 30), each option with a source and excerpt. The phone and the bot both read this. |
| `pause_start` / `pause_end` | live | The pause decision. `pause_start` is sent **even with no AI cue**, since a teammate note may be waiting. Carries `turn_id`. |
| `transcript_update` | live | Same `utterance_id` replaces the earlier text. `speaker`: wearer, other or uncertain. |
| `cue_show` | live | A cue ready for the wearer (§6). May arrive **during speech**; the app holds it for the next pause. |
| `cue_update` | live | Same `cue_id`, new text or sources. Never reopens a cue the wearer dismissed in the same pause. |
| `cue_clear` | live | Authoritative removal: `spoken`, `stale`, `superseded` or `expired`. |
| `note_spoken` | live | The teammate note's substance was said. The app clears the teammate line. |
| `service_status` | live | `degraded` or `down`. The app shows a visible degraded state instead of pretending. |
| `session_review` | after End | Transcript, gaps and debrief. Every item links to `utterance_ids` and/or `sources`. |

## 4b. Reconnects and restarts (added Nov 26, G16–G17)
- **Same session, new socket.** After a dropped connection, or after the app restarts mid-session,
  the app sends `session_start` again with the **same `session_id`** and
  `resumed: "reconnect" | "app_restart"`. Please treat it as "this socket now carries that session",
  not as a new session.
- **Audio resend.** After a reconnect the app resends the last ~2 s of frames with their **original
  `seq`**, because frames written to a dying socket may never arrive. **Receivers ignore audio
  frames whose `seq` they already have.** After an app restart, `seq` jumps by 50, because the saved
  position may be up to a second old.
- **Missing audio** is always reported with `capture_gap`. The new reason `app_restarted` covers a
  restart; `network` and `queue_overflow` cover an outage longer than the app's 10 s buffer.
- **Your messages during an outage:** if you send them late after a reconnect, the app drops
  anything stale. That covers a cue for an older turn, a `pause_start` whose `at_ms` is more than
  **2.5 s** behind the app's audio clock, and that pause's cues. A late pause still retires older-turn
  cues.

## 5. Binary audio frame
32-byte little-endian header, then PCM s16le 16 kHz mono (normally 3,200 bytes = 100 ms).

| Offset | Type | Field |
|---|---|---|
| 0 | u8 | version (0) |
| 1 | u8 | frame_type (1 = audio) |
| 2 | u8 | source: 0 glasses, 1 phone |
| 3 | u8 | speaker_role: 0 unknown, 1 self, 2 other (Even app's own guess; a hint only) |
| 4 | i16 | direction tag from the glasses, −1 = none |
| 6 | u16 | reserved |
| 8 | u32 | segment_id: increments after every gap or mic restart |
| 12 | u32 | seq: +1 per frame for the whole session |
| 16 | u32 | sample_offset: samples since session start |
| 20 | u32 | pcm_bytes |
| 24 | f64 | captured_ms: when the app received the frame |

Within a segment, `sample_offset` advances by exactly the samples sent. A new segment starts at the
offset matching the elapsed time, so a gap is a visible jump. The `speaker_role` and `direction`
hints come from the Even SDK; they may help with "speaker uncertain" but aren't identity.

## 6. Display rules (what the app does with Adhvik's messages)
1. **Holding:** a `cue_show` with no `pause_id` waits for the next `pause_start` with the same
   `turn_id`. One with a `pause_id` is shown only during that pause.
2. **Staleness:** the app drops a cue if
   - its `turn_id` is lower than the turn of the current pause, or
   - any of its `sources` cites an older revision than the latest `source_upsert` for that source,
     or a removed source.
3. **Persistence:** a shown cue stays through `pause_end` and unrelated speech. Only `cue_clear` or
   the wearer removes it.
4. **Dismissal:** a tap hides the cue for the rest of that pause. `cue_update` for it is ignored
   until the pause ends. Double tap brings it back if no `cue_clear` arrived.
5. **Recipient:** cues whose `recipient_presenter_id` isn't the wearer never take the main line.
6. **Competition:** if two cues are eligible, higher `priority` takes the main line. Timing and
   handoff cues go on the small status line beside it.
7. **Teammate line:** a note shows at the next pause (or immediately if a pause is open), even with
   no AI cue. It clears on `note_spoken`, withdrawal, or a tap.

## 7. Sample exchange
`glasses-app/src/contract/samples/first-customer-48h.jsonl` is the integration check from both
briefs. Each line has `phase`, `from`, `t_ms` and a `note` explaining it.

| t (ms) | From | Message | Lens shows |
|---|---|---|---|
| prep | Abhi | `talk_upsert`, `source_upsert` (slide 4: "First customer within 48 hours at $30 per month") | — |
| prep | Adhvik | `prep_result` (slide 5 unreadable) | — |
| 0 | Abhi | `session_start`, then audio | `Listening` |
| 2650 | Adhvik | `transcript_update` "We signed our first customer in" (partial) | — |
| 2900 | Adhvik | `cue_show c-1` "First customer · 48 hours" (held: speech is ongoing) | — |
| 3600 | Adhvik | `pause_start pz-1` | **DECK · SLIDE 4 / First customer · 48 hours** |
| 4400 | Adhvik | `pause_end pz-1` | cue stays |
| 5650–5700 | Adhvik | final "…in two days", `cue_clear c-1 spoken` | cue clears |
| 6000 | Abhi | `teammate_note` "Mention the pilot" (during speech, held) | — |
| 8400 | Adhvik | `pause_start pz-2`, **no AI cue** | **Adhvik · Mention the pilot** |
| 10900 | Adhvik | `note_spoken` after "…running a pilot…" | teammate line clears |
| 12000 | Abhi | `session_end` | `Ended · review on phone` |
| after | Adhvik | `session_review` | phone review |

The app's tests check that every line validates, that `msg_id`s are unique, and that time never
goes backwards. Adhvik can use the same file as a replay fixture.

## 8. Questions for Adhvik
1. **Socket:** OK for your service to host one WebSocket per session, with JSON plus binary frames?
   Prep over the same socket, or HTTP?
2. **Turns:** when does `turn_id` increase? Proposal: when a different speaker starts a question,
   and when the wearer resumes after it. Is cue tagging by turn workable for you?
3. **Holding cues:** fine to send cues during speech without a `pause_id` and let the app hold
   them for the next pause?
4. **Priority:** a 1–10 scale fine?
5. **Audio:** are 100 ms frames fine, or do you want them batched? Will you use the
   `speaker_role` and `direction` hints?
6. **`ui_feedback`:** useful for ranking, or should we drop it?
7. **Anything missing** for timing warnings, handoffs, or Q&A answers?
8. **Reconnects (§4b):** OK to resume a session with `session_start` + `resumed`, and to dedupe audio
   by `seq`? Will you hold your messages during an outage and send them on reconnect, or drop them?
9. **`pause_start.at_ms`:** is it the start of the silence or the moment you decided? The app treats a
   pause more than 2.5 s behind its audio clock as over.

## 8b. Prep link and additions (section 3, added Nov 27; agreed and implemented in speech-service Nov 28, S1)
**How prep travels now.** Our notes-service (it owns talks and material) opens **one WebSocket to your
prep endpoint**. By default that's `ws://localhost:8787/prep` (the speech service), set with `NOTES_PREP_URL`. The
fake gateway's stand-in is on `ws://localhost:8786/prep`.
- **It sends:** `talk_upsert`, `source_upsert`, `source_remove` and `correction_confirmed`.
- **You send back:** `prep_result`, `conflicts` and `session_review`.
- **On every (re)connect it replays each talk's full state** with stable `msg_id`s:
  - `su-<source>-r<revision>`
  - `sr-<source>-r<revision>`
  - `cc-<correction_id>`
  - `tu-<talk>-<hash>`
  So dedupe by `msg_id`, and nothing is lost while you're down.
- **We keep a result only if its `basis` matches the talk's current sources exactly.** A result about an
  old revision, or one that still cites a removed source, is dropped.
- The fake gateway (`:8786`) answers on `/prep` with simple, predictable rules, and marks everything
  `simulated`. The phone labels it that way.

**Additions** (optional fields, so nothing breaks). All four are implemented by `speech-service/`
(tests: `speech-service/tests/corrections.test.ts`; evidence: `evidence/s1/`):
1. **`prep_result.applied_corrections: string[]`:** the `correction_id`s this result uses: the latest
   decision per conflict or point that still exists. A correction to something no longer in the
   material isn't listed, so it stays "Sent". The phone shows Saved → Sent → **In use** (brief p.1:
   "Show when that correction takes effect").
2. **`correction_confirmed.point_id`:** a correction to one outline point instead of a conflict.
   - `exclude` drops the point. Its section goes too if it was the only point.
   - `custom_value` replaces the point's text with the speaker's wording, and its details with the values
     in that wording. It keeps its source references.
   - A cue on the lens built from that point is cleared `stale`. That includes an answer built from it.
3. **Stable point IDs.** A point keeps its ID when another source changes, when its own source gets a
   new revision, when the model re-extracts it, and across restarts (`speech-service/.state/`). New ideas
   get IDs never used before, so an old correction can't land on a different idea.
4. **`conflicts` lists every current disagreement, decided or not.** The phone and bot show the decision
   beside it (with Change). A conflict leaves only when the sources agree. A decision also rewords the
   losing sentence in `prep_result` ("13 paying customers" → "30 paying customers"); source excerpts
   keep what the material says.
5. **`simulated: true`** on `prep_result`, `conflicts` and `session_review` from a fake. The real service
   never sets it.
6. **`talk_upsert.section_budgets`** (P6, Nov 28): `[{title, seconds}]`, sent only with `time_limit_s`.
   - A section whose title matches gets that budget.
   - The rest share what's left by material length.
   - When team `sections` are exact outline titles (as the phone sends them), only exact titles assign
     owners.
7. **`teammate_handoff`** (T14, Nov 28), app → service: `name`, `presenter_id?`, `sent_wall`.
   - A paired teammate sent `/next` in Telegram.
   - The service moves section timing to that presenter's next section. Without a presenter ID, it
     moves to the next section that isn't the wearer's.
   - The app shows "<name> is taking over" on the status line at the next pause, for 10 s.
   - It is never a note and never a fact.
8. **`session_review`** comes on the session socket. The app forwards it to notes-service
   (`PUT /sessions/:id/review`).

## 8c. Device relay and per-pitch settings (Rokid, added Dec 16)
The phone runs the Rokid glasses through the speech service (plan: `docs/rokid/phone-app-plan.md`
section 6). Types: `glasses-app/src/contract/events.ts` (`DeviceHello` … `DeviceStatus`) and
`contract/settings.ts`. Implemented in `speech-service/src/server.ts` (tests: `speech-service/tests/device.test.ts`).
Under section 9 this is **additive**: six new types and one optional field, so `v` stays 0, and the G2 app
and older Rokid builds see no change. It still needs both of us before it is final.

```
glasses ──device_hello──────────────────────────────▶ speech-service (one glasses slot)
notes-service ──controller_hello / device_start / device_end / lens_action──▶ speech-service ──▶ glasses
speech-service ──device_status + a copy of every live-session message──▶ every controller
```

**Sockets.** Both sides use the normal `/session` WebSocket with the normal token.
- **Glasses:** a socket that sends `device_hello {device_id, agent_version, settings_support?, battery?,
  screen?}`. The server keeps **one** glasses socket, the last one to say hello. Re-send it after every
  reconnect and about every 30 s. An idle glasses socket is never ended by the idle limit (that only
  applies to sessions); it only has to answer the heartbeat ping.
- **Controller:** a socket that sends `controller_hello {name?}`, or any `device_start`, `device_end` or
  `lens_action`. It gets `device_status` at once and on every change.

**`device_status`** (server → controllers): `{connected, device?, session_id?, talk_id?, phase, error?,
about_session_id?}`.
- `connected`: a glasses socket is open. `device`: what its last hello said.
- `phase`: `idle` (standby), `live` (a session started on the glasses socket) or `ended`. `session_id` and
  `talk_id` come with `live` and `ended`, and stay with `connected: false` while a dropped glasses socket
  has its 60 s to come back.
- Sent when: glasses say hello (also the 30 s re-hello), the glasses socket closes, a session starts on
  it (`live`), and that session ends (`ended`, right after its `session_review`). The next hello after
  `ended` goes back to `idle`.
- **Refusals** are a `device_status` to the sender only, with `error` and `about_session_id`:
  - `no_glasses`: `device_start` with no glasses socket, or `lens_action` for a session whose glasses
    socket is gone;
  - `busy`: the glasses are already running another live session (also while they are back on a new
    socket but haven't resumed it yet);
  - `session_ended`: `device_start` reuses a session_id the server already has;
  - `unknown_session`: `device_end` or `lens_action` for a session the server doesn't have (never
    started, or forgotten 10 min after it ended). A controller must not treat this as a failed Start:
    a `lens_action` or `device_end` can reach the server before the glasses' `session_start` does.
  - `server_full` (to every controller, not only the sender): the glasses' `session_start` was refused
    for the live-session limit; their socket is then closed.

**Start.** `device_start {talk_id, session_id, settings}`: notes-service makes the `session_id`. The
server remembers `settings` for that id and forwards the message unchanged to the glasses. The glasses
answer with `session_start` (same `talk_id` and `session_id`, `settings` copied in) on their socket and
start the mic. A repeated `device_start` for the session already live is ignored (the sender gets the
current status).

**The mirror.** Every message the server sends the glasses for a live session (`cue_*`, `pause_*`,
`transcript_update`, `service_status`, `note_spoken`, `session_review`) also goes to every controller, as
the same JSON with the same `msg_id`. `prep_result` and `conflicts` are not copied. Controllers get the
copies for every live session, the G2 app's included, so filter by `session_id`.

**Hide and show.** `lens_action {session_id, action: 'hide' | 'show'}` is forwarded to that session's
socket. The glasses treat it like a tap.

**End.** `device_end {session_id}` is forwarded to that session's socket; the glasses end as usual
(`session_end`). If the session hasn't ended 5 s later, or there is no open socket for it, the server ends
it itself. Either way `session_review` reaches the controllers through the mirror. A `device_end` for a
session that already ended sends its review again.

**Settings** (`contract/settings.ts`, `SubtextSettings`). The server reads `session_start.settings`, or
else the settings of the `device_start` for that session_id, runs `normalizeSettings()` and applies:
- `cues.wait_ms` → the pause threshold (the other pause values as before);
- `cues.noise` → the VAD: quiet min RMS 200 / ratio 2.5, normal 300 / 3 (or `VAD_MIN_RMS` and
  `VAD_NOISE_RATIO`), noisy 600 / 4;
- `cues.types` → a switched-off rule is skipped, so the next allowed rule gets the pause. The rules:
  `check` (contradiction), `answer`, `finish` (the rest of a sentence, and a missing figure), `back_to`,
  `skipped`, `your_answer` (a deferred question), `next`, `time`, `handoff`. `notes` is for the lens:
  teammate notes are not server cues;
- `cues.min_gap_s` → no new main cue until this long after the last main cue was hidden: cleared by the
  server, hidden by the wearer, or `lens.auto_hide_s` after it showed. A cue still on the lens may be
  replaced at a pause as before;
- `timing.time_cues` → `off`: no "move to …" TIME cues; `end`: only when the closing section is at risk;
  `behind_or_end`: also when behind plan (as before);
- `timing.warn_60 / warn_30 / warn_0` → status cues `TIME · 1:00 left`, `30 s left`, `Time up` (kind
  `timing`), each at most once, only with a time limit longer than the mark, in the last section too. One
  stays 10 s after it shows; it comes before the other TIME cue.

A `session_start` without settings, and with no `device_start` settings for its id, runs exactly as before
(1 s wait, no gap, every rule on), not with `DEFAULT_SETTINGS`. The lens, controls and review parts are not
read by the server. `cues.repeat_cooldown_s` is the lens's.

**Fillers.** The server asks Deepgram for filler words, so "um" and "uh" now appear in
`transcript_update` and the review's transcript. Cue matching ignores them.

### 8c, added Dec 18: rejoin, a replaced device, teammate notes
All additive: three optional fields and two new types, so `v` stays 0 and builds from Dec 16 keep working.

**Rejoin after Subtext was reopened.** A page that closes during a phone-run pitch sends no `session_end`.
The server keeps the pitch for its usual 60 s.
- `device_hello` gains `session_id?`: the pitch this page is running now. A hello without it, from a socket
  that isn't running the device's live pitch, is a reopened page.
- The server answers such a hello with `device_start` for the running pitch: same `talk_id`, `session_id`
  and `settings`, plus `resume_at_ms`, the point the pitch has reached.
- The glasses then send `session_start` with `resumed: 'app_restart'` and number their audio from
  `resume_at_ms`. A build that ignores `resume_at_ms` and starts from 0 is moved there by the server.
- A reconnect of the same page (`session_start` with `resumed: 'reconnect'`) is unchanged.

**`device_replaced {reason}`** (server → one glasses socket).
- `newer`: another device said hello and took the glasses' place.
- `busy`: this device said hello while another one is in a pitch and has sent audio in the last 3 s. It
  takes nothing.
- A replaced page stops helloing and reconnecting, and its lens says so.

**Teammate notes on Rokid.** The Rokid page has no notes relay of its own.
- A controller (notes-service) sends `teammate_note` and `teammate_note_withdrawn` (section 5's shapes)
  for a live session; the server uses them as before and passes them on to that session's glasses.
- The glasses answer `note_state {session_id, note_id, revision, state}`: `delivered` when they hold the
  note, `shown` when it is on the lens. The server passes it to every controller. A `note_state` from any
  socket but the session's glasses is dropped.
- The server keeps notes that were not yet shown and sends them again to a reopened page.
- notes-service resends a note until it is `delivered`, and mirrors it to the phone once.

## 9. Changing the contract
Changes to message meanings, cue IDs or timing ownership need both of us. Bump `v` on breaking
changes. Layout, bot wording, speech models and ranking can change independently.
