// GENERATED from glasses-app/src/contract/events.ts by glasses-rokid/tools/g2-copy.mjs. Don't edit: change the
// original, then run `npm run sync-g2`. lib/g2-sync.test.ts checks the copy still matches.
// Event contract v0 between Abhi's app (phone + glasses + Telegram) and
// Adhvik's service (listening, pause detection, cue choice, review).
// STATUS: DRAFT, pending Adhvik's review. Meanings matter more than field
// names; see docs/contract.md for the rules behind each message.
//
// Conventions
// - One WebSocket per live session. JSON text frames for events, binary
//   frames for audio (see audio-frame.ts). Prep messages may use the same
//   socket or HTTP; the shapes are identical.
// - Every JSON message has `v`, `type`, `msg_id`. Receivers must ignore a
//   msg_id they have already processed (replays must not double-count).
// - Time: `*_ms` fields are milliseconds since session start on the AUDIO
//   timeline (derived from sample offsets), not wall-clock. `*_wall` fields
//   are ISO-8601 wall-clock, for logs only.

export const CONTRACT_VERSION = 0 as const

interface Base<T extends string> {
  v: typeof CONTRACT_VERSION
  type: T
  /** Unique per sender. Receivers dedupe on it. */
  msg_id: string
}

// ---------------------------------------------------------------------------
// Shared value types
// ---------------------------------------------------------------------------

/** Points into uploaded material, e.g. { source_id: 'deck', revision: 3, ref: 'slide 4' } */
export interface SourceRef {
  source_id: string
  revision: number
  /** Human-readable locator: "slide 4", "page 2", "para 6", "speaker notes 4". */
  ref: string
  /** Short evidence excerpt, verbatim from the source. */
  excerpt?: string
}

export interface Presenter {
  presenter_id: string
  name: string
  /** Section IDs or titles this presenter owns, in order. */
  sections?: string[]
}

export type CueKind =
  | 'finish' // finish the current thought ("First customer · 48 hours")
  | 'next' // next uncovered point
  | 'recover' // a skipped point or missing detail
  | 'answer' // answer to a question, from the materials
  | 'timing' // "20 s left · move to ask"
  | 'handoff' // "You're next · customer results"
  | 'contradiction' // "Deck says · 48 hours"

export type SpeakerLabel = 'wearer' | 'other' | 'uncertain'

// ---------------------------------------------------------------------------
// Abhi → Adhvik
// ---------------------------------------------------------------------------

/** Prep: create or update the talk (title, team, time limit, who is wearing G2). */
export interface TalkUpsert extends Base<'talk_upsert'> {
  talk_id: string
  title: string
  /** Optional overall limit. Omitted = no deadline; never invent lateness. */
  time_limit_s?: number
  team: Presenter[]
  /** The presenter whose glasses this app drives. */
  wearer_presenter_id: string
  /**
   * PROPOSED (section 3, P6): the speaker's own budgets for some outline sections, by title, in
   * seconds. Only with `time_limit_s`. Sections without one share what's left.
   */
  section_budgets?: Array<{ title: string; seconds: number }>
}

/** Prep: a source was added or replaced. A new revision retires facts and cues
 *  derived from older revisions of the same source_id. */
export interface SourceUpsert extends Base<'source_upsert'> {
  talk_id: string
  source_id: string
  revision: number
  name: string
  format: 'pdf' | 'text' | 'pptx' | 'docx'
  units: Array<{
    /** "slide 4", "page 2", "para 6" */
    ref: string
    kind: 'slide' | 'page' | 'paragraph' | 'speaker_notes'
    text: string
    /** false = image-only / unreadable; distinct from an empty page. */
    readable: boolean
  }>
}

/** Prep: stop using this source entirely, even if a summary contained its text. */
export interface SourceRemove extends Base<'source_remove'> {
  talk_id: string
  source_id: string
}

/** Prep: the speaker resolved a conflict (phone or Telegram). Higher priority than
 *  any source for this session. Only this path turns teammate text into a fact. */
export interface CorrectionConfirmed extends Base<'correction_confirmed'> {
  talk_id: string
  correction_id: string
  /** Set when resolving a conflict Adhvik reported. */
  conflict_id?: string
  /** PROPOSED (section 3, P4): a correction to one point of the outline instead of a conflict. */
  point_id?: string
  resolution: 'use_option' | 'custom_value' | 'exclude'
  /** For use_option: which of the conflict's options. */
  option_index?: number
  /** For custom_value: what the speaker typed or said. */
  value?: string
  author: { presenter_id: string; via: 'phone' | 'telegram' }
  confirmed_wall: string
}

/** Live: the speaker pressed Start. Audio frames follow on the same socket. */
export interface SessionStart extends Base<'session_start'> {
  talk_id: string
  session_id: string
  started_wall: string
  audio: { encoding: 's16le'; sample_rate: 16000; channels: 1 }
  mic_source: 'glasses' | 'phone'
  /** Rokid (Dec 16): the pitch's settings (contract/settings.ts), copied from device_start. The
   *  speech service normalizes it and applies the cue and timing parts. Optional. */
  settings?: Record<string, unknown>
  /** Set when the app re-opens a session that is already running (same
   *  session_id): after a dropped socket ('reconnect') or after the app was
   *  restarted mid-session ('app_restart'). Audio continues in a new segment;
   *  any missing span is reported with capture_gap. Receivers must ignore audio
   *  frames whose seq they already have (the app resends the last ~2 s). */
  resumed?: 'reconnect' | 'app_restart'
}

/** Live: audio is missing for this span. Never treat the span as silence. */
export interface CaptureGap extends Base<'capture_gap'> {
  session_id: string
  from_ms: number
  to_ms: number
  reason: 'mic_stalled' | 'mic_lost' | 'app_backgrounded' | 'app_restarted' | 'network' | 'queue_overflow'
}

/** Live: capture health changes. 'broken' means no frames are arriving. */
export interface CaptureStatus extends Base<'capture_status'> {
  session_id: string
  state: 'ok' | 'broken' | 'resumed'
  at_ms: number
  reason?: string
}

/** Live: the wearer hid or recalled a cue. UI feedback only, NEVER "spoken". */
export interface UiFeedback extends Base<'ui_feedback'> {
  session_id: string
  cue_id: string
  action: 'dismiss' | 'recall'
  pause_id?: string
  at_ms: number
}

/** Live: a teammate sent a note via Telegram. Abhi already routes it to the lens;
 *  this copy lets Adhvik report when its substance is spoken. */
export interface TeammateNote extends Base<'teammate_note'> {
  session_id: string
  note_id: string
  /** Newest revision wins; older text is retired. */
  revision: number
  sender: { presenter_id?: string; name: string }
  recipient_presenter_id: string
  text: string
  sent_wall: string
}

/**
 * T14 (added Nov 28): a paired teammate said in Telegram that they're taking over (`/next`). The
 * service moves section timing to their next section; the lens shows "Adhvik is taking over".
 */
export interface TeammateHandoff extends Base<'teammate_handoff'> {
  session_id: string
  /** The teammate's name, as on the lens. */
  name: string
  /** Their presenter ID, when the talk lists them as a presenter. */
  presenter_id?: string
  sent_wall: string
}

export interface TeammateNoteWithdrawn extends Base<'teammate_note_withdrawn'> {
  session_id: string
  note_id: string
}

/** Live: the speaker pressed End. A second session_end for the same session is a no-op. */
export interface SessionEnd extends Base<'session_end'> {
  session_id: string
  ended_wall: string
  at_ms: number
}

// ---------------------------------------------------------------------------
// Device relay (Rokid, Dec 16): the phone runs the glasses through the speech service.
//   glasses ──device_hello──▶ speech-service (keeps one "glasses" socket)
//   phone ─REST─▶ notes-service ──controller_hello / device_start / device_end / lens_action──▶ speech-service ──▶ glasses
//   speech-service ──device_status + a copy of every live-session message──▶ controllers (notes-service)
// docs/rokid/phone-app-plan.md section 6; docs/contract.md section 8c.
// ---------------------------------------------------------------------------

/** Glasses → speech-service: this socket is the glasses, idle and ready. Re-sent after every reconnect
 *  and about every 30 s (battery). */
export interface DeviceHello extends Base<'device_hello'> {
  /** Stable per page load, e.g. "rokid-lx3k2". */
  device_id: string
  /** The agent build, e.g. "rokid-1.1.0". */
  agent_version: string
  /** True when this build applies the lens settings in device_start. */
  settings_support?: boolean
  /** 0–100, when the glasses report it. */
  battery?: number
  screen?: { w: number; h: number }
  /** The pitch this page is running now (a hello during a pitch, or after its socket reconnected).
   *  Left out by a page that isn't in a pitch, which is how the server knows a reopened Subtext. */
  session_id?: string
}

/** notes-service → speech-service: this socket controls glasses (gets device_status and the mirror). */
export interface ControllerHello extends Base<'controller_hello'> {
  name?: string
}

/** notes-service → speech-service → glasses: start this pitch. The glasses answer with session_start
 *  (same session_id, settings copied in). */
export interface DeviceStart extends Base<'device_start'> {
  talk_id: string
  session_id: string
  /** SubtextSettings (contract/settings.ts); receivers normalize it. */
  settings: Record<string, unknown>
  /** Rejoin (Dec 18): this pitch is already running and its glasses went away (Subtext was closed
   *  and reopened, so the page is new). The glasses pick it up at this point on its audio timeline
   *  (ms since Start) and answer with session_start, resumed: 'app_restart'. Sent by speech-service
   *  itself, to a device_hello that names no pitch while one is waiting for its glasses. */
  resume_at_ms?: number
}

/** speech-service → a glasses socket that lost the glasses' place: another device said hello after it
 *  ('newer'), or it said hello while another device's pitch was running ('busy'). That page stops
 *  sending device_hello and says so on the lens, so two devices on one token can't keep bumping each
 *  other. An older build ignores it. */
export interface DeviceReplaced extends Base<'device_replaced'> {
  reason: 'newer' | 'busy'
}

/** notes-service → speech-service → glasses: end the pitch (the glasses send session_end). If the
 *  glasses are offline, speech-service ends the session itself. */
export interface DeviceEnd extends Base<'device_end'> {
  session_id: string
}

/** notes-service → speech-service → glasses: hide or bring back the cue, from the phone. */
export interface LensAction extends Base<'lens_action'> {
  session_id: string
  action: 'hide' | 'show'
}

/** speech-service → controllers: whether glasses are connected, and what they're doing. */
export interface DeviceStatus extends Base<'device_status'> {
  connected: boolean
  device?: { device_id: string; agent_version: string; settings_support?: boolean; battery?: number; screen?: { w: number; h: number } }
  /** The pitch running on the glasses, if any. */
  session_id?: string
  talk_id?: string
  phase?: 'idle' | 'live' | 'ended'
  /** Why a device_start/device_end/lens_action wasn't delivered, e.g. "no_glasses", "busy". */
  error?: string
  /** For error: the session_id the refused message was about. */
  about_session_id?: string
}

/** Teammate notes on Rokid (Dec 18). The Rokid page has no notes relay of its own, so a note travels
 *  notes-service → speech-service (teammate_note, as a controller) → glasses, and this comes back the
 *  same way: glasses → speech-service → controllers, when the note is on the lens. notes-service then
 *  marks it shown, as the Even app's relay report does. */
export interface NoteStateReport extends Base<'note_state'> {
  session_id: string
  note_id: string
  revision: number
  /** delivered: the glasses hold it (it waits for a pause). shown: it is on the lens. */
  state: 'delivered' | 'shown'
}

export type DeviceMessage = DeviceHello | ControllerHello | DeviceStart | DeviceEnd | LensAction | DeviceStatus | DeviceReplaced | NoteStateReport

export type AbhiToAdhvik =
  | TalkUpsert
  | SourceUpsert
  | SourceRemove
  | CorrectionConfirmed
  | SessionStart
  | CaptureGap
  | CaptureStatus
  | UiFeedback
  | TeammateNote
  | TeammateNoteWithdrawn
  | TeammateHandoff
  | SessionEnd

// ---------------------------------------------------------------------------
// Adhvik → Abhi
// ---------------------------------------------------------------------------

/** Prep: what was extracted, for the phone's "What the AI knows" view. */
export interface PrepResult extends Base<'prep_result'> {
  talk_id: string
  /** Which source revisions this result is based on. Older results are discarded. */
  basis: Array<{ source_id: string; revision: number }>
  sections: Array<{
    section_id: string
    title: string
    presenter_id?: string
    est_duration_s?: number
    points: Array<{
      point_id: string
      summary: string
      details: string[]
      sources: SourceRef[]
      /** Dec 19: the sentence the lens shows as the steady next line for this point, as the speaker
       *  would say it. Optional: older services don't send it. */
      line?: string
      /** Where `line` came from: the speaker's own edit, their uploaded script, written by the model
       *  from the slides, or built from the outline (no model). */
      line_source?: 'yours' | 'script' | 'written' | 'outline'
    }>
  }>
  unreadable: SourceRef[]
  /** PROPOSED (section 3, P5): the correction_ids this result already applies, so the
   *  phone can show "in use" (brief p.1: "Show when that correction takes effect"). */
  applied_corrections?: string[]
  /** True when produced by a fake service; the phone labels it "simulated". */
  simulated?: boolean
}

/** Prep: facts that disagree across active sources (e.g. 13 vs 30 customers). */
export interface ConflictsReport extends Base<'conflicts'> {
  talk_id: string
  basis: Array<{ source_id: string; revision: number }>
  conflicts: Array<{
    conflict_id: string
    /** "Paying customers this month" */
    subject: string
    options: Array<{ value: string; source: SourceRef }>
  }>
  /** True when produced by a fake service; the phone labels it "simulated". */
  simulated?: boolean
}

/** Live: ~1 s of silence after meaningful speech. Owned entirely by Adhvik.
 *  Sent even when there is no AI cue (a teammate note may be waiting). */
export interface PauseStart extends Base<'pause_start'> {
  session_id: string
  pause_id: string
  at_ms: number
  /** Conversational turn the pause belongs to; see the staleness rule. */
  turn_id: number
}

export interface PauseEnd extends Base<'pause_end'> {
  session_id: string
  pause_id: string
  at_ms: number
}

/** Live: transcript text as it stabilizes. Same utterance_id = replace. */
export interface TranscriptUpdate extends Base<'transcript_update'> {
  session_id: string
  utterance_id: string
  text: string
  final: boolean
  start_ms: number
  end_ms: number
  speaker: SpeakerLabel
  turn_id: number
}

/** Live: a cue is ready. Shown at the current pause if `pause_id` matches the open
 *  pause, otherwise held for the next pause of the same turn. */
export interface CueShow extends Base<'cue_show'> {
  session_id: string
  cue_id: string
  kind: CueKind
  /** Small source/kind label, e.g. "DECK · SLIDE 4". */
  label: string
  /** The main line, e.g. "First customer · 48 hours". Must keep numbers, units, negations. */
  text: string
  sources: SourceRef[]
  turn_id: number
  /** Set when the cue answers a specific pause. */
  pause_id?: string
  /** Who should see it. Cues for another presenter are not shown on the main line. */
  recipient_presenter_id: string
  /** Higher wins if two cues compete for the main line. */
  priority: number
  /** True when produced by a fake/replay service; the lens marks it "SIM". */
  simulated?: boolean
}

/** Live: same cue_id, new text/sources (e.g. after a source correction). Never
 *  reopens a cue the wearer dismissed in the same pause. */
export interface CueUpdate extends Omit<CueShow, 'type'>, Base<'cue_update'> {}

/**
 * Live (Dec 19, settings cues.next_line 'always'): the one steady line the lens keeps between cues:
 * the wearer's next point, or their own next sentence when the pitch has a script. It moves on when
 * the point is made, however it was worded (the same matching that marks points covered). Each
 * message replaces the last; `text` null clears it (nothing left to say, or a teammate's part is next).
 * Shown at once, not held for a pause, and never auto-hidden; a cue on the main line takes its place
 * while that cue is visible. Sent again to a page that reattaches. Never sent without the setting.
 */
export interface NextLine extends Base<'next_line'> {
  session_id: string
  /** Changes when the point changes (a tap hides the line until then); a reworded point keeps it. */
  line_id: string
  /** "NEXT · SLIDE 3", or "SCRIPT · PARA 4" for the wearer's own script sentence. */
  label: string
  text: string | null
  sources: SourceRef[]
  point_id?: string
}

/** Live: Adhvik's authoritative removal. */
export interface CueClear extends Base<'cue_clear'> {
  session_id: string
  cue_id: string
  reason: 'spoken' | 'stale' | 'superseded' | 'expired'
  /** For 'spoken': the utterance that covered it. */
  evidence_utterance_id?: string
}

/**
 * Live (Dec 19): the pitch clock, so the lens can show a timer without a message every second.
 * Sent when the pitch starts, to a page that reattaches, whenever the phase changes, and every
 * 30 s as a resync. The receiver ticks locally from `elapsed_ms` (the audio timeline when sent).
 */
export interface SessionClock extends Base<'session_clock'> {
  session_id: string
  /** Audio-timeline position when sent, ms. */
  elapsed_ms: number
  /** The talk's limit, or null when it has none (the lens counts up). */
  time_limit_s: number | null
  /** talk: the pitch itself. qa: the script is done and questions have started (the lens shows a
   *  Q&A clock instead of the countdown, and over-time reminders stop). */
  phase: 'talk' | 'qa'
  /** For qa: when Q&A started on the audio timeline, ms. */
  phase_started_ms?: number
}

/**
 * Live (Dec 19): someone asked a question. Sent once per question to the controller (notes-service),
 * which forwards it to the team on Telegram when `forward` is true; a teammate's reply comes back as
 * an ordinary teammate_note. Sent again (same question_id) when the AI answer arrives.
 */
export interface QuestionAsked extends Base<'question_asked'> {
  session_id: string
  question_id: string
  /** The question as heard. */
  text: string
  asked_ms: number
  speaker: 'wearer' | 'other' | 'uncertain'
  /** What the lens shows as the answer, or null while none is known. */
  answer: string | null
  /** materials: matched in the deck/script by keywords; ai: written by the model from the materials. */
  answer_source: 'materials' | 'ai' | null
  /** The materials can't answer it and settings cues.ask_team is on: ask the team. */
  forward: boolean
}

/** Live: a teammate note's substance was spoken. Clears the teammate line. */
export interface NoteSpoken extends Base<'note_spoken'> {
  session_id: string
  note_id: string
  evidence_utterance_id: string
}

/** Live: Adhvik's service health, e.g. transcription down → degraded section cues. */
export interface ServiceStatus extends Base<'service_status'> {
  session_id: string
  state: 'ok' | 'degraded' | 'down'
  reason?: string
}

/** After End: full transcript + evidence-linked debrief for the phone. */
export interface SessionReview extends Base<'session_review'> {
  session_id: string
  transcript: Array<{
    utterance_id: string
    start_ms: number
    end_ms: number
    speaker: SpeakerLabel
    text: string
  }>
  gaps: Array<{ from_ms: number; to_ms: number; reason: string }>
  review: {
    strengths: ReviewItem[]
    pacing: Array<{ section_id: string; title: string; planned_s?: number; actual_s: number; ref?: string; source_id?: string; presenter?: string; start_ms?: number; end_ms?: number; qa_s?: number; status?: 'spoken' | 'skipped' | 'not_reached' }>
    answered_questions: ReviewItem[]
    open_questions: ReviewItem[]
    missed_points: ReviewItem[]
    /** Points in a teammate's sections that weren't said (Dec 19). */
    teammate_missed?: ReviewItem[]
  }
  /** True when produced by a fake service; the phone labels it "simulated". */
  simulated?: boolean
}

export interface ReviewItem {
  /** "You gave the monthly price at 01:14." */
  text: string
  at_ms?: number
  utterance_ids: string[]
  sources: SourceRef[]
  /** What the item is (Dec 19). Old stored reviews have none: readers fall back to text. */
  kind?: ReviewKind
  point_id?: string
  section_id?: string
  /** The section's title, cleaned (no trailing period). */
  section_title?: string
  /** The point's short label, e.g. "Core promise". */
  label?: string
  /** The point's one-sentence summary: what the slide actually says. */
  summary?: string
  /** Skipped, but some of its words were said. */
  touched?: boolean
  /** Wrong figure: what was said, and what the source says. */
  said?: string
  says?: string
  /** Wrong figure: how many times it was said. */
  repeat?: number
  /** Wrong figure: when the speaker said the right one. */
  fixed_ms?: number
  asked_ms?: number
  answered_ms?: number
  question_id?: string
  /** Teammate's part: their name. */
  presenter?: string
}

export type ReviewKind = 'skipped' | 'figure_missing' | 'wrong' | 'answered' | 'open' | 'covered' | 'figure' | 'back_on_track'

export type AdhvikToAbhi =
  | PrepResult
  | ConflictsReport
  | PauseStart
  | PauseEnd
  | TranscriptUpdate
  | CueShow
  | CueUpdate
  | CueClear
  | NextLine
  | SessionClock
  | QuestionAsked
  | NoteSpoken
  | ServiceStatus
  | SessionReview

export type ContractMessage = AbhiToAdhvik | AdhvikToAbhi | DeviceMessage
export type MessageType = ContractMessage['type']
