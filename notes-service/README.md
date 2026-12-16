# notes-service (section 2: Telegram live notes)

A small Node service we own. It runs the Telegram bot that teammates message. It keeps talks, invites,
pairings and notes in SQLite, and it sends notes to the glasses app over its own WebSocket, the
[notes relay](../docs/notes-relay.md). The bot
token stays here: never in the glasses app, never in git. Plan: [`docs/phase-cards/02-telegram-live-notes.md`](../docs/phase-cards/02-telegram-live-notes.md).

## Set up a bot (you do this, once per bot)
1. In Telegram, open **@BotFather** and send `/newbot`. Pick a name and a username ending in `bot`.
2. Copy the token into `notes-service/.env` (copy `.env.example`). `.env` and `.env.demo` are gitignored.
   **Never paste the token into chat, an issue, or a commit.** If it leaks, send `/token` to BotFather to rotate it.
3. Make **two bots**: a dev bot (`.env`) for tests and rehearsals, and the demo bot (`.env.demo`).
4. Optional in BotFather: a profile picture. The service sets the commands menu, description and
   about text itself from [`src/copy.ts`](src/copy.ts).

## Run
```
cd notes-service
npm install
npm run dev            # dev bot (.env)
npm run demo           # demo bot (.env.demo)
npm test               # 115 tests, fake Bot API, no network
npm run typecheck
npm run secret-scan    # no token-shaped string anywhere git can see; .env files ignored
npm run invite -- [--to abhi] [--name Adhvik] [--minutes 15]
                       # dev stand-in for the phone: a single-use invite link + a terminal QR code (demo talk by default)
npm run app-url        # the glasses-app URL for the simulator, with a fresh per-talk relay token (12 h)
npm run owner-token    # the phone's API token (Authorization: Bearer …); treat it like a password
npm run phone-setup    # section 3: a link + QR that connects a phone to this laptop (--local: simulator/browser)
```
`GET http://127.0.0.1:8790/health` returns:
- the bot username, polling state and last update time
- the number of glasses apps on the relay
- `telegram: ok | offline`
- how many card edits are waiting

It returns 503 if polling has stopped. The relay is
`ws://127.0.0.1:8790/relay`.

## How it behaves (T0, T1)
- **Long polling, not a webhook.** It needs no public URL, so it runs on the laptop next to the
  simulator. On boot it calls `deleteWebhook` **without** dropping pending updates, because queued
  updates are teammates' notes.
- **Exactly one poller per bot:**
  - A lock file (`data/bot-<id>.db.lock`) stops a second copy on the same machine, and a lock left
    by a dead process is taken over.
  - A 409 from Telegram (another machine polling) stops polling with a clear message, and `/health`
    turns 503.
  - Never run the bot on the laptop and a server at the same time.
- **One database per bot** (`data/bot-<id>.db` by default). The poll offset and pairings belong to
  one bot, and opening a database with another bot's token is refused.
- **Restarts don't re-handle anything:**
  - The poll offset is saved after every update.
  - Every update is also claimed in `processed_updates` before it is handled. A redelivered update,
    even with a lost offset, does nothing: no rows and no second reply.
- **Zero repeated sends:**
  - A 429 is retried after Telegram's `retry_after`, because Telegram didn't act on it.
  - A 5xx or a network error on a send is **not** retried, because the message may have gone
    through. The service logs it and moves on.
- **The token is redacted** from every log line, including error text that carries a request URL.
- **Private chats only** for now; group mode is the T15 stretch. Blocking the bot ends that user's
  pairing.

### Pairing (T2)
1. The speaker makes an invite. The phone will do this in T10; for now, run `npm run invite`.
   - The token is 22 random base64url characters, which fits Telegram's deep-link rules.
   - It works **once** and expires after **15 minutes**.
   - The link is `https://t.me/<bot>?start=<token>`.
2. The teammate opens the link and Telegram sends `/start <token>`. The bot replies with a card
   showing:
   - the **talk title**
   - **who the notes go to**, and whether they wear the G2
   - how the teammate's name will look on the lens
   - **Join** and **Not me** buttons
   Nothing is paired yet.
3. **Join** pairs the teammate's Telegram `from.id` with that talk and recipient, and the card turns
   into "You're in…".
   - The bot answers every button press before doing anything else, so the teammate never sees a
     spinner.
   - The invite is checked again on Join, because the card may have sat for a while. Using it and
     pairing happen in one transaction.
4. **Not me** cancels the link, because it reached the wrong person.

Refusals, each with its own plain message ending in "ask the presenter for a new one":
- an unknown or malformed link
- an expired link
- a link that's already been used: whoever used it is told they're already in
- a cancelled link
- the second of two people pressing Join on the same link

Other cases:
- **Re-pairing:** a link for another talk says "Joining moves you to this talk", then "You've left …".
- **A double press or a redelivered press** pairs once and edits the card once.
- **The name on the lens** is the speaker's override (`--name`), otherwise the Telegram first name.
  It is cleaned of control characters and cut to its first word if it is longer than 16 characters.
- **Blocking the bot** ends the pairing.
- `removeTeammate()` (for the phone, T10) ends it and tells the teammate politely, once.

### Notes in (T3)
A paired teammate's text **while their talk's session is live** becomes one note:
- The note ID is `tg-<chat_id>-<message_id>`, so the same message can never make two notes. A
  redelivered update is skipped before that.
- The note goes **to the glasses first**, through the relay. Then the bot answers with **one status
  card**, as a reply, and edits it as the note moves (T6). The card is sent once: a failed send
  (5xx) is not retried.
- **Before Start:** "“<talk>” hasn't started yet". **After End:** "…has ended". Neither is queued,
  because an old tip shouldn't surface minutes later.
- **Not text:** "Text only for now". **An unknown /command:** a pointer to /help.
- **Over 80 characters:** accepted, and the card warns that the lens shows a short version.
- **More than 5 notes a minute from one sender:** refused, with one polite message per minute.

### Notes relay (T4)
The full protocol is in [`docs/notes-relay.md`](../docs/notes-relay.md). In short:
- The app says `relay_hello` at Start, which makes the session live.
- Notes go out in the contract's `teammate_note` shape and are resent until the app acks
  `delivered`.
- The app reports `shown`, `hidden` and `spoken`.
- On reconnect, the service resends each non-final note once and the withdrawals. A note withdrawn
  while the app was away is never shown.
- `session_closed` at End expires every note that was never shown.

### Status card (T6)
One card per note, edited in place ([`src/cards.ts`](src/cards.ts)). "Abhi" stands for the
recipient:

| State | Card |
|---|---|
| received | Got it. Waiting for Abhi's next pause. |
| pending | Can't reach Abhi's glasses right now. It'll go through if it's still relevant. |
| delivered | On Abhi's glasses. It shows at the next pause. |
| shown | Shown to Abhi. |
| hidden | Shown to Abhi, then hidden from the lens. (Hiding doesn't mean it was used or ignored.) |
| spoken | Abhi said it. |
| withdrawn | Withdrawn. It won't be shown. / Withdrawn and taken off Abhi's lens. |
| expired | Not shown: the talk ended. / Not shown: it waited over 5 minutes, so it's too old now. |

- Until the note is final, the card has a **Withdraw** button and says "Edit your message to
  correct it". A corrected note says "Updated. …", and a note over 80 characters gets a warning.
- **Edits are coalesced:** at most one per card per second, always the latest state. An unchanged
  state costs nothing.
- **Failed edits:**
  - An edit that fails for network or 5xx reasons is retried later with backoff. That's safe,
    because an edit can't create a message.
  - A 429 waits `retry_after`.
  - "Not modified" counts as success.
  - "Message not found" or a block gives up.
- **Reactions** on the teammate's own message: 👀 when shown and 🫡 when said. 👀 is removed if
  the note is withdrawn. Bots can't use ✅. The card text is always the real status.

### Correct and withdraw (T7)
- **Correct:** editing the original Telegram message makes a new revision, **if the text changed**.
  The new revision is relayed, and on the lens:
  - it updates in place if the note is showing
  - it stays hidden if the wearer hid it in this pause
  - it waits for the next pause otherwise

  Edits after the note was said or withdrawn get a polite "send a new message instead".
- **Withdraw:** any of these works:
  - the card's button, answered at once with a toast
  - `/withdraw` as a reply to the note
  - `/withdraw` as a reply to its card
  - `/withdraw` alone, for your latest open note

  The note leaves the lens even if it's showing. A second press says "Already withdrawn.", and
  after "said" or "expired" the bot explains that nothing changes. **Only the sender** can
  withdraw. **Deleting** a Telegram message does nothing, because bots aren't told about
  deletions, and `/help` says so.

### Lifecycle, expiry and outages (T8)
- **End** (`session_closed`) expires every note that was never shown, and their cards say "the talk
  ended".
- **Expiry:** a note not shown within **5 minutes** (`NOTES_EXPIRE_MIN`) of its newest text
  expires, because its moment has passed. If the app already holds it, the relay withdraws it
  with `reason: expired`. It is never resent, even after a reconnect. A shown note never expires.
- **Glasses unreachable:** notes and cards go to `pending`, and are delivered once each when the
  app is back, if still eligible.
- **Telegram unreachable:**
  - Polling retries with backoff. Telegram keeps updates for 24 h, and replays are deduped.
  - Card edits queue, only the latest state per card.
  - The lens keeps working.
  - `/health` says `telegram: offline`.
- **Service restart:** notes, states and the poll offset come back from SQLite. Cards of live
  sessions are re-checked, and the app's relay reconnects and resumes.

Defaults taken for the open decisions in the phase card (easy to change in `src/copy.ts` and
`src/cards.ts`):
- notes sent before Start are refused, not queued
- unshown notes expire after 5 minutes
- the sender does see "hidden", worded so it doesn't read as ignored

### Security, privacy and the fact boundary (T9)
- **Who can reach the lens:** a Telegram `from.id` with an **active pairing**, during its talk's
  **live session**, and only to **that talk's recipient**. Display names never identify anyone.
  - Strangers get "not paired".
  - Removed or blocked teammates are refused.
  - A teammate of another talk only reaches that talk.
- **Glasses-app tokens are per talk:** `POST /talks/:id/app-token` issues one, valid 12 h. It is
  stored hashed, revocable, and can't open another talk. The token is checked before the talk is
  looked up, so strangers can't probe which talks exist. `NOTES_APP_TOKEN` is only an operator
  override for tests and the dev harness. (Not per session: the app creates its session ID at
  Start, after the phone hands over the token.)
- **Secrets:** the bot token stays in `.env`. It never reaches the app or the logs, and neither do
  the owner token or relay tokens.
- **Fact boundary:**
  - Notes reach the lens only as attributed `teammate_note`s.
  - The service has no code that builds sources, corrections or approved facts, and a test greps
    for it. The relay only ever sends `relay_ready`, `teammate_note`, `teammate_note_withdrawn` and
    `relay_error`.
  - Pairings change only through a Join pressed by that Telegram user, or the owner's API. Nothing
    spoken or transcribed can change them.
  - The invite card says notes are tips that never change the talk's facts.
- **Names can't fake the lens format:** the separator `·` and its lookalikes (`•` `‧` `∙` `⋅` `・`,
  plus `|` and `:`) are removed from names, so "Adhvik · CEO" becomes "Adhvik CEO". Note text keeps
  them, but the line always starts with the real sender.
- **Hostile text:** control characters, RTL overrides, emoji, zero-width characters and
  huge notes all render as one lens-safe, attributed line. A note with nothing showable reads
  "Name · see phone". This is tested in `glasses-app/tests/hostile-notes.test.ts` and in the
  simulator.
- **Privacy:**
  - `/status` shows a teammate **only their own** notes.
  - The welcome and invite texts say the presenter sees their name and notes.
  - Logs hold note IDs and lengths, never text. A test and the simulator check both scan the logs.
  - `DELETE /sessions/:id` (an ended session) removes its notes, revisions and log.

### Phone API (T10)
For section 3. Every route needs `Authorization: Bearer <owner token>` (`npm run owner-token`).
CORS is allowed only for `NOTES_CORS_ORIGINS`, which defaults to the Vite dev server.

| Route | Does |
|---|---|
| `PUT /talks/:id` `{title, presenters:[{presenter_id, name, wears_glasses}]}` | create or update a talk |
| `GET /talks/:id` | a talk and its presenters |
| `POST /talks/:id/invites` `{recipient, name?, minutes?}` | `{url, token, expires_at}`: a single-use link, 15 min by default |
| `GET /talks/:id/teammates` | `[{user, name, recipient_presenter_id, status: active \| blocked \| removed, paired_at}]` |
| `DELETE /talks/:id/teammates/:user` | end the pairing and tell the teammate politely |
| `POST /talks/:id/app-token` | `{app_token, expires_at}` for the glasses app's relay |
| `GET /sessions/:id/notes` | every note with its full text, revisions and delivery log |
| `DELETE /sessions/:id` | delete an ended session's notes and review (409 while live) |

**Section 3 (P1): the talk itself.** Material arrives as text units, because the phone extracts them
and files never leave the device. Every source revision is kept. Decisions are versioned.

| Route | Does |
|---|---|
| `GET /talks` | every talk, with presenters and source count |
| `PUT /talks/:id` adds `time_limit_s?`, `wearer_presenter_id?`, `presenters[].sections?` | the plan; relayed as `talk_upsert` |
| `POST /talks/:id/sources` `{source_id?, name, format: pdf\|text\|pptx\|docx, units:[{ref, kind, text, readable}]}` | a new source, or a **new revision** of the same `source_id` (up to 4 MB) |
| `GET /talks/:id/sources` · `GET …/sources/:sid` | list (units, unreadable count, preview) · one source's current units |
| `PATCH …/sources/:sid` `{name}` · `DELETE …/sources/:sid` | rename · stop using it (relayed as `source_remove`) |
| `GET /talks/:id/prep` | the latest prep result and conflicts **that match the current material**, plus decisions with status `saved \| sent \| in_use \| replaced`, and `assistant: connected \| offline \| off` |
| `POST /talks/:id/corrections` `{conflict_id \| point_id, resolution, option_index?, value?, version}` | a decision. `version` = how many decisions you saw; **409 + `latest`** if someone decided meanwhile |
| `GET /sessions/:id/review` · `PUT …/review` | the stored `session_review` (`{pending: true}` until it arrives) · the app forwards one |
| `POST /probe` · `GET /probe` | the phone's WebView check report (P0) |

**Rokid: the phone runs the glasses** (`src/glasses.ts`, docs/rokid/phone-app-plan.md §6). The prep socket
says `controller_hello`; speech-service answers with `device_status` and mirrors every message it sends the
glasses for a session we started. Errors carry a `code` for the phone (`offline`, `no_glasses`, `busy`,
`not_running`).

| Route | Does |
|---|---|
| `GET /glasses` | `{link: connected\|offline\|off, connected, device, seen_at, run: {talk_id, session_id, state, started_at, error?} \| null}` |
| `GET /talks/:id/glasses?since=N` | the same, for this talk, plus `session_id`, `events: [{seq, at, msg}]` after N (500 at most), `next`, `review_ready`, `simulated` |
| `POST /talks/:id/glasses/start` | makes `rk-…` session + row, sends `device_start` with the talk's settings → `{session_id}`. 503 `offline` · 409 `no_glasses` · 409 `busy`. No answer in 10 s → run back to `idle` with an error, row deleted |
| `POST /talks/:id/glasses/end` | sends `device_end` → `{session_id}`; the run is `ended` when the review (stored as above) or `phase: ended` arrives. 409 when nothing runs |
| `POST /talks/:id/glasses/lens` `{action: hide\|show}` | `lens_action` → 204 |
| `GET` · `PUT /talks/:id/settings` `{settings}` | `{settings, saved}`: the talk's own, else the saved default, else the defaults; always normalized |
| `GET` · `PUT /settings/default` `{settings}` | `{settings, saved}` |

**The prep link** (`src/prep.ts`) relays to Adhvik's prep endpoint, `NOTES_PREP_URL`. It defaults to the
speech service's `ws://localhost:8787/prep` (`npm start` in `speech-service/`); the simulated stand-in is
`ws://localhost:8786/prep` (`npm run gateway` in `glasses-app/`), and `off` disables it.
- If the speech service has an access token (`SUBTEXT_TOKEN`, Rokid Step 3), set the same value as
  `NOTES_PREP_TOKEN`. It's sent as `Authorization: Bearer` on the prep socket and on spoken corrections, and
  never logged. Unset, no header is sent, as before.
- It replays each talk on every reconnect, with stable message IDs (`docs/contract.md` §8b).
- `/health` shows `assistant: connected | offline | off` and `assistant_simulated` (true for the stand-in,
  false for a real assistant, null until it answers). The phone's header pill shows which. It's readable from the phone page (CORS).
- That module is the only code that builds prep messages. Nothing a teammate can reach imports it,
  and `tests/security.test.ts` checks this.

**Connecting a phone:** `npm run phone-setup` prints a link and a QR code for a phone on the same Wi-Fi,
and the environment both servers need. `--local` gives a link for the simulator or a browser on this
laptop. The link holds the phone token, and the page removes it from the address bar on open.

Until section 3 creates talks, the service seeds **`talk-demo` "Speaking cues · pitch"** with Abhi
(`p-abhi`, wearing the G2) and Adhvik (`p-adhvik`). That's the glasses app's default talk.

### The speaker's conflict cards (section 4, Q0–Q4: `src/speaker-bot.ts`)
The speaker's own Telegram can settle the facts their sources disagree on, such as "13 vs 30
paying customers". These are the same decisions as on the phone's Conflicts tab: one versioned record.

**Linking the speaker's Telegram (Q0):**
- The phone's Team tab has **Make a link**. It calls `POST /talks/:id/speaker-invite` and gets a
  `t.me/<bot>?start=spk_…` link that works once, for 15 minutes.
- The bot explains what it will send and offers **Link** / **Not me**. Link makes that account the talk's
  speaker. There is one speaker per talk, and it's kept separate from teammate pairings (one account
  can be both).
- To unlink: `GET` and `DELETE /talks/:id/speaker` on the phone, or `/stop` in the chat.

**Cards (Q1):**
- One card per unresolved conflict, sent once. It shows both values with their source and excerpt,
  and buttons **Use 13 · Use 30 · Other value · Don't use**.
- `/conflicts` lists what's open and sends fresh cards. The old card says "Moved".
- When the sources agree after a material change, the card says so and loses its buttons.

**Deciding (Q2):**
- A button press shows a read-back: "Use 30 for “paying customers this month” in this talk? (from
  Script · para 6)", with **Confirm** and **Back**.
- **Other value** opens a force-reply prompt. The reply is read back, then confirmed.
- The decision is saved with `via: telegram`, authored by the linked presenter. It goes to the
  assistant like a phone decision.

**One record (Q3):**
- A decision anywhere edits the card, which then shows its status as it moves: **Saved → Sent → In
  use** (from `applied_corrections`). Edits are coalesced: at most one per card per second.
- A press on a card showing an older version is refused, with "This changed on your phone a moment
  ago". The card then shows the latest decision with **Change**, and nothing is overwritten (PRD p.8).
  A double-pressed Confirm saves once.

**Who may change facts (Q4):**
- Only the linked speaker. A teammate, an unlinked account, or a forged `cf:` callback gets "Only the
  speaker can change facts", and nothing is saved.
- `tests/security.test.ts` checks that only `api.ts` (owner token) and `speaker-bot.ts` call
  `addCorrection`, and that no teammate module imports either.
- Logs keep IDs and lengths, never values.

Tests: `tests/speaker.test.ts`, on the fake Telegram.

### What the bot does today
- `/start` with no link: says how to get invited, or shows the pairing if there is one. With a link:
  see Pairing above.
- `/help`: explains notes, how to correct them, and how to withdraw them. It also explains that
  deleting a message does nothing, because Telegram doesn't tell bots about deletions.
- `/status`: the talk, the recipient and the name on the lens. The note list arrives in T6.
- `/withdraw`: see T7.
- `/conflicts`, `/stop`: for a linked speaker (section 4, above). Anyone else gets "unknown command".
- **Group chats (T15).** Add the bot to the team's group.
  - It posts how it works there.
  - Paired teammates send `/note …`. Privacy mode stays on, so the bot sees only its own commands.
  - A group note is still the sender's own: their private pairing decides the talk and the presenter.
    The card replies in the group, and editing the `/note` message or `/withdraw` works there.
  - Unpaired members are told to pair privately first.
  - Everyone in the group can read the notes there.
- `/next` (T14), from a paired teammate during a live talk:
  - The presenter's glasses say "<name> is taking over" at their next pause, and section timing moves
    to that teammate's section.
  - It's sent only if the glasses are connected; the teammate is told either way.
  - Once per 20 s per teammate.
- A message from someone unpaired: "You're not paired with a talk yet".
- A message from a paired teammate: a note during a live session, otherwise "hasn't started yet" or
  "has ended" (T3).
- Photos, stickers or voice from a paired teammate get "Text only for now".

### Data model (T1)
All of it is in [`src/store.ts`](src/store.ts), and every write is idempotent:

| Table | Holds |
|---|---|
| `talks`, `presenters` | the talk title, and who presents and wears the glasses (the phone owns these, T10) |
| `invites` | single-use, expiring pairing tokens (T2) |
| `pairings` | one active talk per Telegram user (`from.id`, never the username); the name shown on the lens |
| `sessions` | live / ended, mirrored from the glasses app (T4) |
| `notes` | one per Telegram message (`tg-<chat_id>-<message_id>`): current revision, text, state, status card message |
| `note_revisions` | every text a note has had; the newest wins |
| `delivery_events` | append-only log of every state change and who reported it (for the phone and the review) |
| `processed_updates` | Telegram `update_id`s already handled |
| `kv` | poll offset, owning bot ID, profile hash |

Note states ([`src/states.ts`](src/states.ts)):
- **On the way:** `received` → `delivered` → `shown`. A note that can't be delivered right now is
  `pending`.
- **On the lens:** `shown` ↔ `hidden`. Hidden means the wearer tapped it away. It is **not** "used".
- **Final:** `spoken` (Adhvik), `withdrawn` (the sender), `expired` (never shown) and `rejected`
  (refused on arrival).

The rules:
- A repeated report, a report about an older revision, or a move the state machine doesn't allow
  changes nothing.
- A correction starts the new revision at `received` again. Final notes can't be revised.
- The tests kill a writer process with SIGKILL mid-session and check that every note and its state
  survive.

## Checked for real
On Nov 26, with the dev bot **@speaking_cues_dev_bot**:
- **T0:** `/start` got a reply, and a restart re-handled nothing
  ([`evidence/t0/`](../evidence/t0/README.md)).
- **T2:** a real invite → card → Join paired the account with "Pitch · Speaking cues"
  ([`evidence/t2/`](../evidence/t2/README.md)).

On Nov 27, **T12: real Telegram latency** ([`evidence/t12/`](../evidence/t12/README.md)). 21 real
messages from one account in Telegram Web reached the glasses app in the simulator; 20 were shown.
- **Sent during a pause:** on the lens **159 ms** after Telegram's timestamp (median), **719 ms**
  at the slowest (11 notes). Telegram's timestamp is in whole seconds, so read these as ±1 s.
- **Sent while the presenter speaks:** the note waits for the next pause, as designed.
- **The sender's card** says "Shown" about 1.5 s after the lens (edits are spaced a second apart).
- **Not measured:** a network blip (not tried), a second teammate, and real G2 hardware.
- **Gap found, then fixed:** under a steady stream of notes, an older note waited for a free lens
  line until it expired, while its card said "It shows at the next pause".
  - Now a note nobody has seen beats one already read in an earlier pause.
  - The card says "On Abhi's glasses, waiting for a pause."
  - This is checked in the simulator and by unit tests, but not re-measured on real Telegram.

**T13: section demo with real Telegram** ([`evidence/t13/demo.mp4`](../evidence/t13/demo.mp4), 27 s): a
real Telegram message from Abhi's account reaches Adhvik's lens in the simulator. It waits during speech, shows at
the pause beside the (simulated) AI cue, and goes through tap, tap and double tap. An edit updates the line, and
Withdraw clears it. The real card is shown beside the lens the whole time. All 7 lens checks pass.

Rerun with `npm run rehearsal` in `glasses-app/`. Stop `npm run dev` first, because only one copy may
poll the bot. `--fake` dry-runs it on the fake Telegram.

**T5–T12 in Even's simulator** ([`evidence/t5/report.md`](../evidence/t5/report.md), 22/22 checks
pass; also the "Telegram notes" stage of `npm run sim-test`): the real glasses app and this service,
with the fake Telegram and Adhvik's side simulated. A scripted teammate paired through an invite
from the phone API, and the app opened the relay with a per-talk token from the phone API. The run
showed:
- pairing through `/start <token>` and Join
- a note sent during speech appearing at the next pause, beside the AI cue
- tap, tap and double tap recorded as shown → hidden → shown
- an **edit** updating the lens line in place
- the card's **Withdraw** button clearing it
- `note_spoken` recorded as spoken
- a hostile note staying one safe, attributed line
- End expiring a note that was never shown
- a service log with no note text or tokens
- the same update delivered twice changing nothing
- two notes during one stretch of speech (from a second teammate): the newest shows first, and the
  older one gets the next pause
- a 429 storm on every Telegram method: the note still shown once, one card, zero repeated sends

At every step the sender's card said what the lens did.

`npm run notes-e2e` in `glasses-app/` reruns it.

### Fake Telegram (T11)
Everything is tested against a local fake of the Bot API,
[`tools/fake-telegram/`](tools/fake-telegram/), through grammY's API root setting
(`TELEGRAM_API_ROOT`). No network and no real Telegram are needed, so it runs the same anywhere.
- **`server.ts`** answers `getUpdates` (long poll, offset confirms), `sendMessage`,
  `editMessageText`, `answerCallbackQuery` and `setMessageReaction`, and records every call.
  - `fail(method, …)` injects 429s (with `retry_after`) and 5xx errors, in order.
  - `conflict` returns 409, and `offline` drops every connection.
  - `replay(update)` is a real redelivery: the same `update_id`, handed to the next poll whatever
    its offset, as Telegram does when a confirmation was lost.
- **`teammate.ts`** scripts a teammate: `open(token)` (`/start <token>`), `join()`, `say()`,
  `edit()`, `withdraw()` (the card's button) and `again(update)`.
  - `duplicateSends()` and `cardsPerMessage()` check the release gate: **zero repeated sends**.
- [`tests/route.test.ts`](tests/route.test.ts) drives the whole route with it: the phone API makes
  the talk and the invite, the teammate joins, then come notes, an edit and Withdraw.
  - A redelivery of every update changes nothing.
  - A 429 storm on every method still gives one note and one card each.
  - A 5xx on a send is never retried.

T11 found two real problems:
- The fake used to drop a replayed update before the service saw it, so earlier "twice" tests passed
  without testing anything. They now check the log line saying the service skipped it.
- A redelivered **old** update moved the saved poll offset backwards. The offset now only moves
  forward (`src/poller.ts`).
