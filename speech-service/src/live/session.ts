// One live session: audio in, pause/transcript/cue events out.
//
// The cue for the next pause is always prepared while the person is still
// speaking, so nothing waits on a network call between the pause and the lens
// (PRD p.10). Coverage is decided by deterministic matching; the optional
// model matcher (OpenAI or Claude) can only add coverage for known IDs.
import type {
  AbhiToAdhvik,
  AdhvikToAbhi,
  CueKind,
  CueType,
  DecodedAudioFrame,
  NextLine,
  QuestionAsked,
  SessionClock,
  SessionReview,
  SessionStart,
  SourceRef,
  SpeakerLabel,
} from '../contract'
import { CONTRACT_VERSION, samplesIn, samplesToMs, validateMessage } from '../contract'
import { msgId } from '../ids'
import { allPoints, usableDetails, type Detail, type Point, type Prepared, type Section } from '../prep/model'
import type { TalkStore } from '../prep/talk-store'
import { lineSkips, pointLine } from '../prep/spoken'
import { buildReview, mss } from '../review/review'
import {
  asksForValue,
  extractQuantities,
  impliedKeywords,
  isDeferral,
  isQuestion,
  isUnfinished,
  keywords,
  oneLine,
  overlap,
  quantitiesContradict,
  quantitiesEquivalent,
  stripFillers,
  titleCase,
  type Quantity,
} from '../text/normalize'
import { ANSWER_BUDGET_MS, ANSWER_MAX_CALLS, ANSWER_MAX_WORDS, checkAnswer, materialsText, numbersIn, type AnswerMaterial, type Answerer, type AnswerResult } from './answer'
import { DEFAULT_PAUSE, EnergyVad, PauseDetector, type PauseEvent, type PauseOptions, type VadOptions } from './pause'
import type { CueOptions } from './settings'
import type { ServiceState, Transcriber, TranscriptEvent } from './transcriber'

// ---------------------------------------------------------------------------
// State records (also read by the review builder)
// ---------------------------------------------------------------------------

export interface Utt {
  id: string
  text: string
  final: boolean
  start_ms: number
  end_ms: number
  speaker: SpeakerLabel
  turn_id: number
  question: boolean
  /** Spoken while answering a question: does not move the talk forward. */
  answer_window: boolean
  /** Text acted on at a pause before the recognizer finalized it. */
  settled_text?: string
  /** The section (order) the talk was in after this utterance; unset for questions and answers.
   *  Read by the review only: where the speaker got to, and how long each section took. */
  section?: number
  /** Dec 19: the whole question when the recognizer split it ("Could you explain each of the" +
   *  "changes?"): the earlier fragment and this utterance together. */
  asked?: string
}

export interface Question {
  id: string
  utterance_id: string
  text: string
  kw: string[]
  turn_id: number
  asked_ms: number
  speaker: SpeakerLabel
  point_ids: string[]
  /** The best point shares enough of the question's words to answer it (Dec 19): two or more, or
   *  at least half of them. One word out of five ("sending") is a guess, not a match. */
  kw_strong?: boolean
  answered?: { utterance_id: string; at_ms: number }
  deferred?: { utterance_id: string; at_ms: number }
  /** The model answer (Dec 19): asked and not back yet, or back (with or without a usable answer). */
  ai?: 'pending' | 'done'
  /** A model answer that passed the checks, and the point it came from. */
  ai_answer?: { text: string; point_id?: string; web?: boolean }
}

export interface Hit {
  utterance_id: string
  at_ms: number
  speaker: SpeakerLabel
  via: 'match' | 'semantic'
}

export interface Contradiction {
  id: string
  point_id: string
  detail_id: string
  /** As heard ("thirty per year"), for the log. */
  said: string
  /** The full quantity said, for the review ("30/year"). */
  said_q: Quantity
  utterance_id: string
  at_ms: number
  turn_id: number
}

export interface CueRecord {
  cue_id: string
  key: string
  kind: CueKind
  label: string
  text: string
  sources: SourceRef[]
  turn_id: number
  priority: number
  slot: 'main' | 'status'
  /** `from_point_id`: the point an answer was built from (it doesn't change how the cue clears). */
  target: { point_id?: string; detail_id?: string; question_id?: string; contradiction_id?: string; section_id?: string; from_point_id?: string }
  created_ms: number
  shown_pause?: string
  shown_ms?: number
  /** Dec 19: when it became visible on the lens (audio ms), for the minimum reading time. */
  seen_ms?: number
  dismissed_pause?: string
  /** When the wearer hid it (audio ms); hidden counts toward the minimum gap. */
  dismissed_ms?: number
  cleared?: { reason: 'spoken' | 'stale' | 'superseded' | 'expired'; at_ms: number; utterance_id?: string }
}

interface Desired {
  key: string
  kind: CueKind
  label: string
  text: string
  sources: SourceRef[]
  priority: number
  target: CueRecord['target']
}

interface Note {
  note_id: string
  revision: number
  text: string
  kw: string[]
  sender: string
  spoken?: string
}

export interface SemanticInput {
  utterance: Utt
  context: Utt[]
  points: Point[]
  openQuestions: Question[]
}
export interface SemanticResult {
  covered_point_ids: string[]
  covered_detail_ids: string[]
  /** For a question utterance: which points it asks about. */
  question_point_ids: string[]
}
export type SemanticMatcher = (input: SemanticInput) => Promise<SemanticResult | null>

export interface SessionDeps {
  start: SessionStart
  store: TalkStore
  transcriber: Transcriber
  send: (m: AdhvikToAbhi) => void
  log?: (line: string) => void
  semantic?: SemanticMatcher | null
  pause?: PauseOptions
  vad?: VadOptions
  /** Per-pitch cue switches (live/settings.ts). Absent: every rule as before settings existed. */
  cues?: CueOptions
  /** After End, once the review has gone out (the server forgets the session a little later). */
  onEnded?: () => void
  /** Dec 19: writes a short answer to a question from the materials (live/answer.ts). Used only when
   *  settings cues.answer_ai is on. */
  answerer?: Answerer | null
  /** The answerer's budget (tests). Default 6 s: a later answer is dropped. */
  answerBudgetMs?: number
}

const COOLDOWN_MS = 30_000
const CONTEXT_MS = 8_000
/** A fixed time warning stays on the status line this long after it shows. */
const WARNING_SHOW_MS = 10_000
/** session_clock goes out again after this much audio, so a lens ticking locally stays right. */
export const CLOCK_RESYNC_MS = 30_000
/** Past the time limit, an over-time reminder every this many seconds. */
const OVER_STEP_S = 30

/** The wearer opening the floor: the talk is over and Q&A starts. */
const QA_OPENER = [
  // "Any questions?" asks the room; "we didn't get any questions about price" mid-talk doesn't (Q&A
  // never ends once started, so a mention must not start it): asked, or the end of what was said.
  /\bany (other |more |further )?questions\b[^.!?]*\?/i,
  /\bany (other |more |further )?questions( (for|from) (me|us|you|anyone|the \w+))?( (so far|at all|now))?\s*[.!]?\s*$/i,
  /\b(happy|glad|ready) to (take|answer) (any |your |some )?questions\b/i,
  /\bopen (it |this |things |the floor )?(up )?(for|to) (any |your |some )?questions\b/i,
  /\b(we'd|we would|i'd|i would) love (to hear |to take )?(your|any|some) questions\b/i,
  /(^|[.!?]\s+)questions\s*\?\s*$/i,
]
export const isQaOpener = (text: string) => QA_OPENER.some(re => re.test(text.trim()))

// ---------------------------------------------------------------------------

export class LiveSession {
  readonly session_id: string
  readonly talk_id: string
  turn = 1
  audioMs = 0
  ended = false

  // talk
  private prepared!: Prepared
  private points: Point[] = []
  private pointById = new Map<string, Point>()
  private detailById = new Map<string, { point: Point; detail: Detail }>()
  private sectionById = new Map<string, Section>()
  private core = new Map<string, string[]>()
  private unsubscribe: () => void

  // audio
  private vad: EnergyVad
  private pause: PauseDetector
  private expectedMs: number | null = null
  private hints: Array<{ at: number; dur: number; role: 'unknown' | 'self' | 'other' }> = []
  private broken = false

  // talk state
  readonly utts = new Map<string, Utt>()
  readonly order: string[] = []
  readonly questions: Question[] = []
  readonly pointHits = new Map<string, Hit>()
  readonly detailHits = new Map<string, Hit>()
  readonly contradictions: Contradiction[] = []
  readonly gaps: Array<{ from_ms: number; to_ms: number; reason: string }> = []
  readonly cues: CueRecord[] = []
  readonly pauses: Array<{ pause_id: string; start_ms: number; end_ms?: number; turn_id: number }> = []
  readonly log: string[] = []
  private turnKind: 'talk' | 'question' = 'talk'
  private answerWindow = false
  private interrupted: { section: number } | null = null
  private resumeSection: number | null = null
  currentSection = 0
  private main: CueRecord | null = null
  private status: CueRecord | null = null
  /** The steady next line (cues.next_line 'always'): the last one sent, and what it was for. */
  private line: NextLine | null = null
  private lineKey = ''
  private linePoint: string | null = null
  private lineN = 0
  /** Where the speaker is for the line: the furthest point (outline order) made outside an answer to
   *  a question, by the wearer or by a teammate in their own part. A skipped point stays behind (the
   *  SKIPPED cue's job), as a prompter follows the reader rather than waiting for every line. */
  private linePos = -1
  private farHit: { utterance_id: string; section: number; pending: Array<{ p: Point; via: Hit['via'] }> } | null = null
  private currentPause: string | null = null
  private cooldown = new Map<string, number>()
  private offered = new Set<string>()
  private notes = new Map<string, Note>()
  private cueN = 0
  private pauseN = 0
  private review: SessionReview | null = null
  private ending: Promise<SessionReview> | null = null
  private semanticPending = new Set<Promise<void>>()
  /** Dec 19: 'talk' until the wearer opens Q&A (or the talk is done and someone asks); then 'qa'. */
  phase: 'talk' | 'qa' = 'talk'
  /** When Q&A started on the audio timeline (ms), once it has. */
  qaStartedMs: number | null = null
  /** Audio ms of the last session_clock sent. */
  private clockAt = -Infinity
  /** The audio second the over-time reminders were last looked at. */
  private overTick = -1
  /** Model answers: one call in flight, at most ANSWER_MAX_CALLS per session. */
  private answerBusy = false
  private answerCalls = 0
  readonly sectionTimes = new Map<string, { first_ms: number; last_ms: number }>()

  constructor(private deps: SessionDeps) {
    this.session_id = deps.start.session_id
    this.talk_id = deps.start.talk_id
    this.vad = new EnergyVad(deps.vad)
    this.pause = new PauseDetector(deps.pause ?? DEFAULT_PAUSE)
    this.usePrepared(deps.store.prepared)
    this.unsubscribe = deps.store.onChange(p => {
      const limit = this.prepared.time_limit_s
      this.usePrepared(p)
      this.note(`[prep] outline v${p.version} applied live`)
      this.plan()
      if (p.time_limit_s !== limit) this.sendClock()
    })
    deps.transcriber.onEvent = e => this.onTranscript(e)
    deps.transcriber.onStatus = (state, reason) => this.onServiceStatus(state, reason)
  }

  async start() {
    // The first point is on the lens from Start, before a word is said, and the clock starts.
    this.applyLine()
    this.sendClock()
    try {
      await this.deps.transcriber.start()
    } catch (err) {
      this.onServiceStatus('degraded', `transcription unavailable: ${String(err)}`)
    }
  }

  // -------------------------------------------------------------------------
  // Inputs
  // -------------------------------------------------------------------------

  handleMessage(msg: AbhiToAdhvik) {
    switch (msg.type) {
      case 'capture_gap':
        return this.onGap(msg.from_ms, msg.to_ms, msg.reason)
      case 'capture_status':
        if (msg.state === 'broken' && !this.broken) {
          this.broken = true
          this.onGap(msg.at_ms, msg.at_ms, msg.reason ?? 'mic_broken')
        } else if (msg.state !== 'broken') this.broken = false
        return
      case 'ui_feedback':
        return this.onUiFeedback(msg.cue_id, msg.action)
      case 'teammate_note': {
        const cur = this.notes.get(msg.note_id)
        if (cur && cur.revision >= msg.revision) return
        this.notes.set(msg.note_id, { note_id: msg.note_id, revision: msg.revision, text: msg.text, kw: keywords(msg.text), sender: msg.sender.name })
        this.note(`[note] ${msg.sender.name}: "${msg.text}" (rev ${msg.revision})`)
        return
      }
      case 'teammate_note_withdrawn':
        this.notes.delete(msg.note_id)
        return
      case 'teammate_handoff':
        return this.onHandoff(msg.name, msg.presenter_id)
      case 'session_end':
        void this.end()
        return
    }
  }

  handleAudio(f: DecodedAudioFrame) {
    if (this.ended) return
    const atMs = samplesToMs(f.sampleOffset)
    const durMs = samplesToMs(samplesIn(f.pcm))
    if (this.expectedMs !== null && atMs < this.expectedMs - 1) return // duplicate or reordered frame
    if (this.expectedMs !== null && atMs > this.expectedMs + 50) this.onGap(this.expectedMs, atMs, 'frame_jump')
    this.broken = false
    this.expectedMs = atMs + durMs
    this.audioMs = this.expectedMs
    if (this.audioMs - this.clockAt >= CLOCK_RESYNC_MS) this.sendClock()
    this.tickOverTime()
    if (this.recheckAt !== null && this.audioMs >= this.recheckAt) {
      this.recheckAt = null
      this.plan()
    }
    this.hints.push({ at: atMs, dur: durMs, role: f.speakerRole })
    if (this.hints.length > 3000) this.hints.splice(0, 1000)
    const flags = this.vad.classify(f.pcm)
    const sub = durMs / Math.max(1, flags.length)
    flags.forEach((speech, i) => {
      for (const ev of this.pause.feed(atMs + i * sub, sub, speech)) this.onPauseEvent(ev)
    })
    this.deps.transcriber.push(f.pcm, atMs)
  }

  // -------------------------------------------------------------------------
  // Audio faults and pauses
  // -------------------------------------------------------------------------

  private onGap(from: number, to: number, reason: string) {
    const known = this.gaps.find(g => from < g.to_ms + 50 && to > g.from_ms - 50)
    if (known) {
      known.from_ms = Math.min(known.from_ms, from)
      known.to_ms = Math.max(known.to_ms, to)
      return
    }
    this.gaps.push({ from_ms: from, to_ms: to, reason })
    this.note(`[audio] gap ${from}–${to} ms (${reason}); not a pause`)
    for (const ev of this.pause.gap(from)) this.onPauseEvent(ev)
    this.deps.transcriber.gap(from)
  }

  private onPauseEvent(ev: PauseEvent) {
    if (ev.type === 'speech_start') {
      // The pause opened for an answer ends when anyone talks again (the answer stays shown).
      this.closeNowPause(ev.atMs)
      return
    }
    if (this.nowPause) this.closeNowPause(ev.atMs)
    if (ev.type === 'pause_end') {
      if (!this.currentPause) return
      const p = this.pauses.find(x => x.pause_id === this.currentPause)
      if (p) p.end_ms = ev.atMs
      this.emit({ v: CONTRACT_VERSION, type: 'pause_end', msg_id: msgId(), session_id: this.session_id, pause_id: this.currentPause, at_ms: Math.round(ev.atMs) })
      this.currentPause = null
      return
    }
    // A pause closes an answer: the next words resume the interrupted section.
    if (this.answerWindow) {
      this.answerWindow = false
      if (this.interrupted && this.sectionHasOpenPoints(this.interrupted.section)) this.resumeSection = this.interrupted.section
      this.interrupted = null
    }
    // A second of silence means the words so far are stable: act on them now, and ask the
    // recognizer to finalize instead of waiting for its own endpointing.
    this.deps.transcriber.flush?.()
    this.settleLatest()
    const pause_id = `pz-${++this.pauseN}`
    this.currentPause = pause_id
    this.pauses.push({ pause_id, start_ms: ev.atMs, turn_id: this.turn })
    this.expireContradictions(ev.atMs)
    this.plan(pause_id)
    this.emit({ v: CONTRACT_VERSION, type: 'pause_start', msg_id: msgId(), session_id: this.session_id, pause_id, at_ms: Math.round(ev.atMs), turn_id: this.turn })
    for (const cue of [this.main, this.status]) {
      if (!cue || cue.cleared) continue
      if (cue.slot === 'main' && cue.turn_id !== this.turn) continue
      if (!cue.shown_pause) {
        cue.shown_pause = pause_id
        cue.shown_ms = ev.atMs
        cue.seen_ms ??= ev.atMs
        this.note(`[lens] ${cue.label} / ${cue.text}`)
      }
      this.offered.add(cue.key)
    }
  }

  /** Transcription's state (from the transcriber) and whether AI matching is failing; the app sees the worse. */
  private stt: { state: ServiceState; reason?: string } = { state: 'ok' }
  private aiFailing = false
  private sentStatus: string | null = null

  private onServiceStatus(state: ServiceState, reason?: string) {
    this.stt = { state, reason }
    this.emitStatus(true) // the transcriber's reports always go out, as before
  }

  /**
   * PRD p.22: when the AI times out, cues continue from the speaker's exact words and section order,
   * and the degraded state is visible ("Cues limited" on the lens). It clears when AI answers again.
   */
  private setAiFailing(failing: boolean, why?: string) {
    if (failing === this.aiFailing) return
    this.aiFailing = failing
    this.note(`[semantic] ${failing ? `failing (${why ?? 'no result'}): cues follow exact words only` : 'answering again'}`)
    this.emitStatus()
  }

  /** The worse of transcription and AI matching; sent when it changes. */
  private emitStatus(always = false) {
    const { state, reason } =
      this.stt.state !== 'ok' ? this.stt : this.aiFailing ? { state: 'degraded' as const, reason: 'AI matching unavailable: cues follow your exact words and section order' } : { state: 'ok' as const, reason: this.stt.reason }
    const key = `${state}|${reason ?? ''}`
    if (!always && key === this.sentStatus) return
    this.sentStatus = key
    this.note(`[service] ${state}${reason ? `: ${reason}` : ''}`)
    if (this.ended) return
    this.emit({ v: CONTRACT_VERSION, type: 'service_status', msg_id: msgId(), session_id: this.session_id, state, reason })
  }

  private onUiFeedback(cue_id: string, action: 'dismiss' | 'recall') {
    const cue = this.cues.find(c => c.cue_id === cue_id)
    if (!cue) return
    if (action === 'dismiss') {
      cue.dismissed_pause = this.currentPause ?? 'none'
      cue.dismissed_ms = this.audioMs
      this.cooldown.set(cue.key, this.audioMs + COOLDOWN_MS)
    } else {
      cue.dismissed_pause = undefined
      cue.dismissed_ms = undefined
      this.cooldown.delete(cue.key)
    }
  }

  // -------------------------------------------------------------------------
  // Transcript, turns, coverage
  // -------------------------------------------------------------------------

  private onTranscript(e: TranscriptEvent) {
    let u = this.utts.get(e.utterance_id)
    if (u?.final && u.text === e.text) return // replayed final: no double counting
    const isNew = !u
    if (!u) {
      u = { id: e.utterance_id, text: e.text, final: false, start_ms: e.start_ms, end_ms: e.end_ms, speaker: 'uncertain', turn_id: this.turn, question: false, answer_window: false }
      this.utts.set(u.id, u)
      this.order.push(u.id)
    }
    const wasFinal = u.final
    u.text = e.text
    u.start_ms = e.start_ms
    u.end_ms = e.end_ms
    u.final = e.final
    u.speaker = e.speaker ?? this.speakerFor(e.start_ms, e.end_ms)
    if (e.final && !wasFinal && u.settled_text === undefined) this.assignTurn(u)
    else if (isNew) u.turn_id = this.turn

    this.emit({
      v: CONTRACT_VERSION,
      type: 'transcript_update',
      msg_id: msgId(),
      session_id: this.session_id,
      utterance_id: u.id,
      text: u.text,
      final: u.final,
      start_ms: Math.round(u.start_ms),
      end_ms: Math.round(u.end_ms),
      speaker: u.speaker,
      turn_id: u.turn_id,
    })
    if (!e.final) this.interimLine(u)
    if (e.final && !wasFinal) {
      if (u.settled_text !== undefined && u.settled_text === u.text) return // already acted on at the pause
      this.note(`[heard] ${fmtMs(u.start_ms)} ${u.speaker}${u.question ? ' (question)' : ''}: "${u.text}"`)
      this.processFinal(u)
      // Plan on settled text only (partials would make the held cue churn), and before
      // any model call starts: the cue never waits on AI.
      this.plan()
      this.requestSemantic(u)
    }
  }

  /** Dec 19: the steady line moves on as soon as the words so far make its point, not when the
   *  recognizer finalizes the sentence (that came 0.7 to 1 s after the speaker stopped). */
  private interimLine(u: Utt) {
    if (!this.steadyLine() || this.ended || this.phase === 'qa' || u.speaker === 'other') return
    const at = this.linePointNow()
    if (!at) return
    const said = keywords(spoken(u))
    const core = this.core.get(at.p.point_id) ?? []
    const need = core.length >= 2 ? Math.max(2, Math.ceil(core.length * 0.6)) : 1
    // Dec 19: also track the sentence on the lens itself, word by word as the recognizer hears it.
    // Most of its words said, or its last words said with a fair share of the rest, means the
    // wearer has finished it: move on now, before the recognizer closes the sentence.
    const line = keywords(pointLine(this.prepared, at.p).text)
    const got = overlap(line, said)
    const tail = line.length >= 3 && line.slice(-2).every(w => said.includes(w))
    const onLine = line.length >= 2 && (got >= Math.max(2, Math.ceil(line.length * 0.6)) || (tail && got >= Math.ceil(line.length * 0.4)))
    if (!onLine && (!core.length || overlap(core, said) < need)) return
    this.hitPoint(at.p, u, 'match')
    this.plan()
  }

  /** At a pause: treat the newest unfinalized utterance as settled (coverage is idempotent). */
  private settleLatest() {
    const last = this.order.length ? this.utts.get(this.order[this.order.length - 1])! : null
    if (!last || last.final || last.settled_text !== undefined || !last.text.trim()) return
    last.settled_text = last.text
    this.assignTurn(last)
    this.note(`[heard] ${fmtMs(last.start_ms)} ${last.speaker}${last.question ? ' (question)' : ''}: "${last.text}" (settled at pause)`)
    this.processFinal(last)
  }

  private speakerFor(from: number, to: number): SpeakerLabel {
    let self = 0
    let other = 0
    for (const h of this.hints) {
      if (h.at + h.dur < from || h.at > to) continue
      if (h.role === 'self') self += 1
      else if (h.role === 'other') other += 1
    }
    if (self > other * 2) return 'wearer'
    if (other > self * 2) return 'other'
    return 'uncertain'
  }

  /** The unfinished utterance just before u (no closing punctuation, under 2.5 s earlier). */
  private fragmentBefore(u: Utt): Utt | null {
    for (let i = this.order.length - 1; i >= 0; i--) {
      const x = this.utts.get(this.order[i])!
      if (x.id === u.id || !x.final) continue
      if (x.end_ms > u.start_ms + 50) continue
      if (u.start_ms - x.end_ms > 2500 || x.question || /[.?!]["')\]]?\s*$/.test(x.text.trim())) return null
      return x
    }
    return null
  }

  /** Turns change when a question starts and again when someone answers or resumes. */
  private assignTurn(u: Utt) {
    const text = spoken(u)
    if (this.deps.cues && u.speaker !== 'other' && isQaOpener(text)) {
      // "Any questions?" opens the floor; it isn't a question to answer. In Q&A, "Any other
      // questions?" isn't either (unanswered, it would go to the team on Telegram).
      u.question = false
      if (this.qaPossible()) this.enterQa(u.start_ms, `"${oneLine(u.text)}"`)
    } else {
      u.question = isQuestion(text)
      // The recognizer ends an utterance at a 300 ms gap, so a question can arrive in two pieces.
      const prev = this.fragmentBefore(u)
      if (u.question && prev && continuesQuestion(spoken(prev), text)) u.asked = `${spoken(prev)} ${text}`.replace(/\s+/g, ' ').trim()
      if (u.question && this.qaPossible() && this.talkIsDone(u.speaker)) this.enterQa(u.start_ms, `${u.speaker} asked after the last section`)
    }
    if (u.question) {
      if (this.turnKind !== 'question') {
        this.turn += 1
        this.turnKind = 'question'
        if (!this.answerWindow) this.interrupted = { section: this.currentSection }
        this.resumeSection = null
      }
    } else if (this.turnKind === 'question') {
      this.turn += 1
      this.turnKind = 'talk'
      this.answerWindow = true
    }
    u.turn_id = this.turn
    // In Q&A everything said is an answer: it doesn't move the talk on (the review's pacing agrees).
    u.answer_window = !u.question && (this.answerWindow || this.phase === 'qa')
  }

  /**
   * A question that means Q&A has started: the talk has reached the wearer's last section and at least
   * half its points are made, and it comes from someone else. A speaker the audio can't place counts
   * only once every point of that section is made (the wearer's own "So what does that mean?" mid-close
   * must not end the talk).
   */
  private talkIsDone(speaker: SpeakerLabel): boolean {
    if (speaker === 'wearer') return false
    const sec = [...this.prepared.sections].reverse().find(s => this.isWearerSection(s))
    if (!sec || this.currentSection < sec.order) return false
    const sayable = sec.points.filter(p => !lineSkips(this.prepared, sec, p))
    const pts = sayable.length ? sayable : sec.points
    if (!pts.length) return false
    const made = pts.filter(p => this.pointHits.has(p.point_id)).length
    return speaker === 'other' ? made * 2 >= pts.length : made === pts.length
  }

  /** Q&A can still start: not yet, and the session has settings (a session without them, the Even G2
   *  app's, keeps today's behaviour exactly: no Q&A phase). */
  private qaPossible(): boolean {
    return this.phase === 'talk' && !!this.deps.cues
  }

  /** Q&A starts: the steady line and talk cues go, the clock says so. Once per session. */
  private enterQa(atMs: number, why: string) {
    if (this.phase === 'qa') return
    this.phase = 'qa'
    this.qaStartedMs = Math.round(atMs)
    this.note(`[qa] Q&A started at ${fmtMs(atMs)} (${why})`)
    if (this.main && this.main.kind !== 'answer' && this.main.kind !== 'contradiction') this.clear(this.main, 'superseded')
    if (this.status) this.clear(this.status, 'expired')
    this.applyLine()
    this.sendClock()
  }

  private context(u: Utt): Utt[] {
    return this.order
      .map(id => this.utts.get(id)!)
      .filter(x => x.final && x.id !== u.id && !x.question && x.end_ms <= u.start_ms + 50 && u.start_ms - x.end_ms <= CONTEXT_MS)
      .slice(-2)
  }

  private processFinal(u: Utt) {
    // An opener heard only in the final text (the pause settled an earlier, shorter partial).
    if (!u.question && this.qaPossible() && u.speaker !== 'other' && isQaOpener(spoken(u))) {
      this.enterQa(u.start_ms, `"${oneLine(u.text)}"`)
      u.answer_window = true
    }
    if (u.question) {
      this.openQuestion(u)
      return
    }
    const ctx = this.context(u)
    const text = spoken(u)
    const kw = keywords(text)
    const kwCtx = [...new Set([...kw, ...ctx.flatMap(c => keywords(spoken(c)))])]
    const quantities = extractQuantities(text)
    const said = quantities.filter(q => !q.negated)

    if (isDeferral(text)) {
      for (const q of this.questions) {
        if (q.answered || q.deferred || q.turn_id < this.turn - 1) continue
        q.deferred = { utterance_id: u.id, at_ms: u.end_ms }
        this.note(`[question] deferred: "${q.text}"`)
      }
    }

    // Where the talk is: a section counts as started once its topic is being discussed,
    // even before any of its points is complete (an interruption can land mid-section).
    if (!u.answer_window) {
      let best: { order: number; score: number } | null = null
      for (const sec of this.prepared.sections) {
        if (sec.order < this.currentSection) continue
        const score = overlap(sec.keywords, kw)
        if (score >= 2 && (!best || score > best.score)) best = { order: sec.order, score }
      }
      if (best) this.currentSection = best.order
    }

    const coveredNow = new Set<string>()
    for (const p of this.points) {
      const topical = overlap(p.keywords, kwCtx)
      for (const d of usableDetails(p)) {
        if (!d.quantity) continue
        const match = said.find(q => quantitiesEquivalent(q, d.quantity!))
        // Dec 19: "one change" / "one view" is everyday speech, not proof a slide was covered.
        const weakOne = d.quantity.value === 1 && (d.quantity.kind === 'count' || d.quantity.kind === 'number')
        // A figure alone ("five") only covers a point near where the talk is, unless no other fact has it.
        if (match && !weakOne && ((topical >= 1 && (this.nearTalk(p) || u.answer_window)) || this.uniqueValue(d.quantity))) {
          if (this.hitDetail(d, p, u, 'match')) coveredNow.add(p.point_id)
          continue
        }
        const wrong = said.find(q => quantitiesContradict(q, d.quantity!) && this.checkable(q, d.quantity!))
        if (wrong && (this.nearTalk(p) || u.answer_window) && overlap(p.keywords, kw) >= 1 && !said.some(q => quantitiesEquivalent(q, d.quantity!))) this.recordContradiction(p, d, wrong, u)
      }
      const core = this.core.get(p.point_id) ?? []
      const need = core.length >= 2 ? Math.max(2, Math.ceil(core.length * 0.4)) : 1
      if (overlap(core, kw) >= need || coveredNow.has(p.point_id)) this.hitPoint(p, u, 'match')
    }
    if (!u.answer_window && !u.question) u.section = this.currentSection

    // Answers: covering what the question asked about, or a direct reply right after it.
    for (const q of this.questions) {
      if (q.answered || (q.deferred && q.deferred.utterance_id === u.id)) continue
      const coversAsked = q.point_ids.some(id => this.pointHits.get(id)?.utterance_id === u.id || [...this.detailHits.entries()].some(([did, h]) => h.utterance_id === u.id && this.detailById.get(did)?.point.point_id === id))
      const directReply = u.turn_id === q.turn_id + 1 && overlap(q.kw, kw) >= 1 && !isDeferral(text)
      const contradicted = this.contradictions.some(c => c.utterance_id === u.id && q.point_ids.includes(c.point_id))
      if (coversAsked || directReply || contradicted) {
        q.answered = { utterance_id: u.id, at_ms: u.end_ms }
        q.deferred = undefined
        this.note(`[question] answered: "${q.text}"`)
      }
    }

    // Teammate notes: cleared when their substance is said.
    for (const n of this.notes.values()) {
      if (n.spoken || n.kw.length === 0) continue
      const need = Math.max(1, Math.ceil(n.kw.length * 0.6))
      if (overlap(n.kw, kw) >= need) {
        n.spoken = u.id
        this.emit({ v: CONTRACT_VERSION, type: 'note_spoken', msg_id: msgId(), session_id: this.session_id, note_id: n.note_id, evidence_utterance_id: u.id })
        this.note(`[note] spoken: "${n.text}"`)
      }
    }
    this.checkClears(u)
  }

  /** "two days" alone can only mean one fact. Bare numbers never qualify. */
  private uniqueValue(q: Quantity): boolean {
    if (q.kind === 'number' || q.kind === 'count') return false
    let n = 0
    for (const { detail } of this.detailById.values()) if (detail.quantity && quantitiesEquivalent(q, detail.quantity) && usable(detail)) n += 1
    return n === 1
  }

  private hitDetail(d: Detail, p: Point, u: Utt, via: Hit['via']): boolean {
    if (this.detailHits.has(d.detail_id)) return false
    this.detailHits.set(d.detail_id, { utterance_id: u.id, at_ms: u.end_ms, speaker: u.speaker, via })
    this.note(`[covered] ${p.label} · ${d.text} (${u.speaker})`)
    return true
  }

  private hitPoint(p: Point, u: Utt, via: Hit['via']) {
    const s = this.sectionById.get(p.section_id)!
    // Dec 19 device test: "five systems across four teams" (slide 3) matched slide 9 and the line
    // jumped six slides. A hit more than one slide ahead moves the talk only once a second,
    // separate sentence lands there too.
    if (!u.answer_window && via !== 'semantic' && s.order > this.currentSection + 1 && this.pointHits.size > 0) {
      const j = this.farHit
      if (!j || j.utterance_id === u.id || s.order < j.section) {
        if (!j || j.utterance_id !== u.id || s.order < j.section) this.note(`[jump?] ${s.title} · ${p.label}: waiting for a second sentence there`)
        this.farHit = { utterance_id: u.id, section: s.order, pending: [...(j && j.utterance_id === u.id ? j.pending : []), { p, via }] }
        return
      }
      this.farHit = null
      for (const x of j.pending) this.hitPoint(x.p, this.utts.get(j.utterance_id) ?? u, x.via)
    }
    const t = this.sectionTimes.get(s.section_id)
    if (t) t.last_ms = Math.max(t.last_ms, u.end_ms)
    else this.sectionTimes.set(s.section_id, { first_ms: u.start_ms, last_ms: u.end_ms })
    if (!u.answer_window) {
      this.currentSection = Math.max(this.currentSection, s.order)
      // A late (semantic) hit on a line already tagged: the line took the talk this far too.
      if (u.section !== undefined) u.section = Math.max(u.section, s.order)
      if (this.resumeSection !== null && (s.order !== this.resumeSection ? s.order > this.resumeSection : !this.sectionHasOpenPoints(s.order))) this.resumeSection = null
    }
    // A judge naming the wearer's topic doesn't move their line on; a teammate in their own part does.
    if (!u.answer_window && (u.speaker !== 'other' || !this.isWearerSection(s))) this.linePos = Math.max(this.linePos, p.order)
    if (this.pointHits.has(p.point_id)) return
    this.pointHits.set(p.point_id, { utterance_id: u.id, at_ms: u.end_ms, speaker: u.speaker, via })
    this.note(`[covered] ${s.title} · ${p.label} (${u.speaker})`)
  }

  /** Dec 19: a said figure is only "wrong" if the deck has no such figure anywhere, and years
   *  ("November 2025") are never compared with counts or amounts. */
  private checkable(said: Quantity, fact: Quantity): boolean {
    const year = (q: Quantity) => (q.kind === 'number' || q.kind === 'count') && Number.isInteger(q.value) && q.value >= 1900 && q.value <= 2100 && !q.noun
    if (year(said) !== year(fact)) return false
    for (const { detail } of this.detailById.values()) if (detail.quantity && usable(detail) && quantitiesEquivalent(said, detail.quantity)) return false
    return true
  }

  /** The point is in the section the speaker is in, or the one either side. */
  private nearTalk(p: Point): boolean {
    const s = this.sectionById.get(p.section_id)
    return !!s && Math.abs(s.order - this.currentSection) <= 1
  }

  private recordContradiction(p: Point, d: Detail, said: Quantity, u: Utt) {
    if (this.contradictions.some(c => c.utterance_id === u.id)) return // one check per thing said
    this.contradictions.push({ id: `cx-${this.contradictions.length + 1}`, point_id: p.point_id, detail_id: d.detail_id, said: said.raw, said_q: said, utterance_id: u.id, at_ms: u.end_ms, turn_id: u.turn_id })
    this.note(`[check] said "${said.raw}", ${d.source.ref} says ${d.text}`)
  }

  private openQuestion(u: Utt) {
    if (this.questions.some(q => q.utterance_id === u.id)) return
    const text = u.asked ?? spoken(u)
    // "Drive?" on its own is a mis-heard tail, not a question to answer (Dec 19 device test).
    if (text.split(/\s+/).filter(Boolean).length < 3) {
      this.note(`[question] ignored, too short: "${text}"`)
      return
    }
    const kw = keywords(text)
    const scored = this.points
      .map(p => ({ p, score: overlap(p.keywords, kw) + (usableDetails(p).length ? 0.1 : 0) }))
      .filter(x => x.score >= 1)
      .sort((a, b) => b.score - a.score || a.p.order - b.p.order)
    const top = scored[0]?.score
    const q: Question = {
      id: `q-${this.questions.length + 1}`,
      utterance_id: u.id,
      text,
      kw,
      turn_id: u.turn_id,
      asked_ms: u.end_ms,
      speaker: u.speaker,
      point_ids: scored.filter(x => x.score === top).slice(0, 2).map(x => x.p.point_id),
      kw_strong: top !== undefined && (Math.floor(top) >= 2 || Math.floor(top) / Math.max(1, kw.length) >= 0.5),
    }
    this.questions.push(q)
    this.note(`[question] "${u.asked ?? u.text}" → ${q.point_ids.map(id => this.pointById.get(id)?.label).join(', ') || 'nothing in materials'}`)
    this.askModel(q, u)
    this.emitAsked(q)
  }

  // -------------------------------------------------------------------------
  // Fast answers and the team (Dec 19)
  // -------------------------------------------------------------------------

  /** Someone in the room, not the wearer's own (rhetorical) question: in Q&A anyone the audio can't
   *  place counts; during the talk only a voice known to be someone else's. */
  private fromAudience(q: Question): boolean {
    return q.speaker === 'other' || (q.speaker === 'uncertain' && this.phase === 'qa')
  }

  /** The talk has presenters besides the wearer (the ANSWER cue can say "asked your team"). */
  private hasTeammates(): boolean {
    const w = this.prepared.wearer_presenter_id
    return w ? this.prepared.team.some(t => t.presenter_id !== w) : this.prepared.team.length > 1
  }

  /** The keyword answer's point (session's own matching), if any. */
  private keywordPoint(q: Question): Point | undefined {
    // Dec 19: one shared word ("sending", "each") isn't a match. Two or more, and never once the
    // model has read the materials and found nothing.
    if (q.kw_strong === false) return undefined
    return q.point_ids.map(id => this.pointById.get(id)).find((p): p is Point => !!p)
  }

  /** Everything the model may answer from: the talk's points with their figures, lines and excerpts. */
  answerMaterials(): AnswerMaterial[] {
    return this.prepared.sections.flatMap(s =>
      s.points.map(p => ({
        point_id: p.point_id,
        section: s.title,
        label: p.label,
        summary: p.summary,
        details: usableDetails(p).map(d => d.text),
        line: pointLine(this.prepared, p).text,
        sources: p.sources.map(src => ({ ref: src.ref, ...(src.excerpt ? { excerpt: src.excerpt } : {}) })),
      })),
    )
  }

  /** Ask the model for a short answer, within the budget and the cost guard. */
  private askModel(q: Question, u: Utt) {
    const answerer = this.deps.answerer
    if (!answerer || !this.deps.cues?.answerAi || q.speaker === 'wearer') return
    if (this.answerBusy || this.answerCalls >= ANSWER_MAX_CALLS) {
      this.note(`[answer] not asked for "${q.text}" (${this.answerBusy ? 'another answer is on its way' : `${ANSWER_MAX_CALLS} answers already`})`)
      return
    }
    this.answerBusy = true
    this.answerCalls += 1
    q.ai = 'pending'
    const materials = this.answerMaterials()
    const context = this.order
      .map(id => this.utts.get(id)!)
      .filter(x => x.id !== u.id && (x.final || x.settled_text !== undefined) && x.end_ms <= u.start_ms + 50 && u.start_ms - x.end_ms <= 180_000)
      .slice(-8) // Dec 19: the conversation so far, not just the last two lines
      .map(x => ({ speaker: x.speaker, text: spoken(x) }))
    for (const n of this.notes.values()) context.push({ speaker: 'other', text: `(teammate note) ${n.text}` })
    let settled = false
    const settle = (res: AnswerResult | null, why?: string) => {
      if (settled) return
      settled = true
      q.ai = 'done'
      if (this.ended) return
      const p = res?.point_id ? this.pointById.get(res.point_id) : undefined
      const web = res?.source === 'web'
      // A web answer's numbers can't be checked against the materials: it's labelled WEB instead.
      const check = res ? (web ? webCheck(res.answer) : checkAnswer(res.answer, materialsText(materials), this.retiredNumbers())) : { ok: false as const, why: why ?? 'no result' }
      if (check.ok) {
        const from = web ? undefined : (p ?? this.keywordPoint(q))
        q.ai_answer = { text: check.text, ...(from ? { point_id: from.point_id } : {}), ...(web ? { web: true } : {}) }
        this.note(`[answer] "${q.text}" → "${check.text}"`)
      } else this.note(`[answer] none for "${q.text}" (${check.why})`)
      this.emitAsked(q)
      this.plan()
    }
    const budget = this.deps.answerBudgetMs ?? ANSWER_BUDGET_MS
    const timer = setTimeout(() => settle(null, `no answer within ${budget / 1000} s`), budget)
    timer.unref?.()
    // Not awaited by End (unlike coverage): an answer after the talk is over has nowhere to go.
    void Promise.resolve()
      .then(() => answerer({ question: q.text, context, materials }))
      .then(res => settle(res, 'no result'))
      .catch(err => settle(null, String(err)))
      .finally(() => {
        clearTimeout(timer)
        this.answerBusy = false
      })
  }

  /** Numbers only found in figures no longer in force (a conflict's other value, an excluded figure). */
  private retiredNumbers(): Set<string> {
    const live = new Set<string>()
    const old = new Set<string>()
    for (const p of this.points)
      for (const d of p.details) for (const n of numbersIn(d.text)) (usable(d) ? live : old).add(n)
    for (const n of live) old.delete(n)
    // Dec 19: a number the talk's own lines say is in force ("In July 2024, …" was refused because a
    // mis-read figure "2,024" had been set aside), and a year is never a figure to retire.
    for (const p of this.points) for (const n of numbersIn(pointLine(this.prepared, p).text)) old.delete(n)
    for (const n of [...old]) if (/^(19|20)\d\d$/.test(n)) old.delete(n)
    return old
  }

  /** The materials can't answer it (no keyword match, and the model, if asked, had nothing). */
  private unanswered(q: Question): boolean {
    return !q.ai_answer && !this.keywordPoint(q) && q.ai !== 'pending'
  }

  /** question_asked for the controller: once when asked, again when the model's answer is back. */
  private emitAsked(q: Question) {
    if (this.ended) return
    const p = this.keywordPoint(q)
    const answer = q.ai_answer?.text ?? (p ? this.answerText(p, q.kw) : null)
    const msg: QuestionAsked = {
      v: CONTRACT_VERSION,
      type: 'question_asked',
      msg_id: msgId(),
      session_id: this.session_id,
      question_id: q.id,
      text: oneLine(q.text),
      asked_ms: Math.round(q.asked_ms),
      speaker: q.speaker,
      answer: answer === null ? null : oneLine(answer),
      answer_source: q.ai_answer ? 'ai' : p ? 'materials' : null,
      forward: this.unanswered(q) && !q.answered && !!this.deps.cues?.askTeam && this.fromAudience(q),
    }
    this.emit(msg)
    if (msg.forward) this.note(`[question] "${q.text}" not in the materials: asking the team`)
  }

  private expireContradictions(nowMs: number) {
    for (const c of this.contradictions) if (nowMs - c.at_ms > 30_000) this.offered.add(`check:${c.id}`)
  }

  // -------------------------------------------------------------------------
  // Optional semantic matching (OpenAI or Claude). Can only add coverage for known IDs.
  // -------------------------------------------------------------------------

  private requestSemantic(u: Utt) {
    const matcher = this.deps.semantic
    if (!matcher) return
    const openQuestions = this.questions.filter(q => !q.answered)
    const job = matcher({ utterance: u, context: this.context(u), points: this.points, openQuestions })
      .then(res => {
        this.setAiFailing(!res)
        if (!res) return
        let changed = false
        if (u.question) {
          const q = this.questions.find(x => x.utterance_id === u.id)
          const ids = res.question_point_ids.filter(id => this.pointById.has(id))
          // Only when the fast matcher found nothing: never swap an answer that is already good.
          if (q && ids.length && q.point_ids.length === 0) {
            q.point_ids = ids.slice(0, 2)
            changed = true
          }
        } else {
          for (const id of res.covered_detail_ids) {
            const hit = this.detailById.get(id)
            if (hit && usable(hit.detail) && this.hitDetail(hit.detail, hit.point, u, 'semantic')) changed = true
          }
          for (const id of res.covered_point_ids) {
            const p = this.pointById.get(id)
            if (p && !this.pointHits.has(id)) {
              this.hitPoint(p, u, 'semantic')
              changed = true
            }
          }
          for (const q of this.questions) {
            if (q.answered || q.deferred) continue
            if (q.point_ids.some(id => res.covered_point_ids.includes(id))) {
              q.answered = { utterance_id: u.id, at_ms: u.end_ms }
              changed = true
            }
          }
        }
        if (changed && !this.ended) {
          this.checkClears(u)
          this.plan()
        }
      })
      .catch(err => this.note(`[semantic] ${String(err)}`))
    const tracked = job.finally(() => this.semanticPending.delete(tracked))
    this.semanticPending.add(tracked)
  }

  // -------------------------------------------------------------------------
  // Cue choice
  // -------------------------------------------------------------------------

  private wearer(): string {
    return this.prepared.wearer_presenter_id ?? 'wearer'
  }

  /**
   * T14: a teammate says in Telegram that they're taking over. Section timing moves to their next
   * section (from the current one on), or, if we don't know which presenter they are, to the next
   * section that isn't the wearer's. The app shows "<name> is taking over" itself.
   */
  readonly handoffs: Array<{ name: string; at_ms: number; section_id: string | null }> = []
  private onHandoff(name: string, presenterId?: string) {
    const secs = this.prepared.sections
    const target = presenterId
      ? secs.find(s => s.order >= this.currentSection && s.presenter_id === presenterId)
      : secs.find(s => s.order > this.currentSection && !this.isWearerSection(s))
    this.handoffs.push({ name, at_ms: this.audioMs, section_id: target?.section_id ?? null })
    if (!target) return this.note(`[handoff] ${name} is taking over (no section of theirs ahead: timing unchanged)`)
    this.currentSection = target.order
    this.note(`[handoff] ${name} is taking over at "${target.title}"`)
    this.plan()
  }

  private isWearerSection(s: Section | undefined): boolean {
    return !!s && (!s.presenter_id || !this.prepared.wearer_presenter_id || s.presenter_id === this.prepared.wearer_presenter_id)
  }

  private sectionHasOpenPoints(order: number): boolean {
    const s = this.prepared.sections[order]
    return !!s && s.points.some(p => !this.pointDone(p))
  }

  private pointDone(p: Point): boolean {
    return this.pointHits.has(p.point_id) && usableDetails(p).every(d => !d.quantity || this.detailHits.has(d.detail_id))
  }

  private label(prefix: string | null, src: SourceRef | undefined): string {
    if (!src) return prefix ?? ''
    const fmt = this.prepared.source_formats[src.source_id]
    const name = src.source_id === 'correction' ? 'CORRECTED' : fmt === 'pdf' || fmt === 'pptx' ? 'DECK' : fmt === 'docx' ? 'DOC' : 'NOTES'
    return `${prefix ?? name} · ${src.ref.toUpperCase()}`
  }

  private sourceName(src: SourceRef): string {
    const fmt = this.prepared.source_formats[src.source_id]
    return src.source_id === 'correction' ? 'Corrected' : fmt === 'pdf' || fmt === 'pptx' ? 'Deck' : fmt === 'docx' ? 'Doc' : 'Notes'
  }

  private cool(key: string): boolean {
    const until = this.cooldown.get(key)
    return until !== undefined && until > this.audioMs
  }

  /** Settings can switch a cue type off; without settings every type is on. */
  private allowed(type: CueType): boolean {
    return !this.deps.cues || this.deps.cues.types[type]
  }

  private desiredMain(): Desired | null {
    if (this.phase === 'qa') {
      // Q&A: answers, checks and the answer you promised for later. No talk cues (next, back to,
      // skipped, finish): the talk is over.
      const qa: Array<[CueType, Desired | null]> = [
        ['check', this.contradictionCue()],
        ['answer', this.answerCue()],
        ['your_answer', this.promisedCue()],
      ]
      return qa.find(([type, c]) => c && this.allowed(type) && !this.cool(c.key))?.[1] ?? null
    }
    const lastUtt = this.order.length ? this.utts.get(this.order[this.order.length - 1])! : null
    const next = this.nextCue(lastUtt)
    // Each rule with the cue type the phone's switches name. A switched-off rule is skipped here,
    // not on the lens, so the next allowed rule still gets the pause.
    const candidates: Array<[CueType, Desired | null]> = [
      ['check', this.contradictionCue()],
      ['answer', this.answerCue()],
      ['finish', this.finishCue(lastUtt)],
      ['back_to', this.resumeCue()],
      ['finish', this.precisionCue()],
      ['skipped', this.skippedCue()],
      // With the steady line on, the next point is already on the lens: no NEXT cue at a pause.
      next?.key.startsWith('deferred:') ? ['your_answer', next] : ['next', this.steadyLine() ? null : next],
    ]
    return candidates.find(([type, c]) => c && this.allowed(type) && !this.cool(c.key))?.[1] ?? null
  }

  /** The newest main cue that reached the lens. */
  private lastShownMain(): CueRecord | undefined {
    for (let i = this.cues.length - 1; i >= 0; i--) if (this.cues[i].slot === 'main' && this.cues[i].shown_pause) return this.cues[i]
    return undefined
  }

  /**
   * Minimum gap: no new main cue until min_gap after the last one was hidden (cleared here, hidden
   * by the wearer, or auto-hidden on the lens). A cue still on the lens may be replaced as before:
   * the gap is blank time between cues, so it only starts once the lens is blank.
   */
  private inGap(): boolean {
    const cfg = this.deps.cues
    if (!cfg || cfg.minGapMs <= 0) return false
    const last = this.lastShownMain()
    if (!last) return false
    let hidden = last.cleared?.at_ms ?? Infinity
    if (last.dismissed_ms !== undefined) hidden = Math.min(hidden, last.dismissed_ms)
    if (cfg.autoHideMs > 0 && last.shown_ms !== undefined) hidden = Math.min(hidden, last.shown_ms + cfg.autoHideMs)
    return hidden <= this.audioMs && this.audioMs < hidden + cfg.minGapMs
  }

  private contradictionCue(): Desired | null {
    for (const c of [...this.contradictions].reverse()) {
      if (c.turn_id < this.turn - 1 || this.offered.has(`check:${c.id}`)) continue
      const hit = this.detailById.get(c.detail_id)
      if (!hit || !usable(hit.detail)) continue
      const resolved = this.detailHits.get(c.detail_id)
      if (resolved && resolved.at_ms >= c.at_ms) continue
      return {
        key: `check:${c.id}`,
        kind: 'contradiction',
        label: this.label('CHECK', hit.detail.source),
        text: `${this.sourceName(hit.detail.source)} says ${hit.detail.text}, not ${c.said.replace(/[,.;:]+$/, '')}`,
        sources: [hit.detail.source],
        priority: 9,
        target: { contradiction_id: c.id, detail_id: c.detail_id, point_id: c.point_id },
      }
    }
    return null
  }

  private answerText(p: Point, askedKw: string[] = []): string {
    // The figure the question is about goes first ("Is anyone paying?" → the price).
    const rel = (d: Detail) => (d.quantity ? overlap(impliedKeywords(d.quantity), askedKw) : 0)
    const ds = [...usableDetails(p)].sort((a, b) => rel(b) - rel(a))
    const open = ds.filter(d => !this.detailHits.has(d.detail_id))
    const pick = (open.length ? open : ds).slice(0, 2).map(d => d.text)
    // Dec 19: a sentence to say, not "Label · figure". The point's spoken line already carries its figures.
    const line = pointLine(this.prepared, p)
    if (line.source !== 'outline') return line.text
    return pick.length ? `${p.label} · ${pick.join(' · ')}` : p.label
  }

  private answerCue(): Desired | null {
    const q = [...this.questions].reverse().find(x => !x.answered && !x.deferred && x.turn_id === this.turn)
    if (!q) return null
    const key = `answer:${q.id}`
    if (q.ai_answer) {
      // The model's spoken answer, from the materials, in place of the keyword one.
      const from = q.ai_answer.point_id ? this.pointById.get(q.ai_answer.point_id) : undefined
      return { key, kind: 'answer', label: q.ai_answer.web ? 'ANSWER · WEB' : this.label('ANSWER', from?.sources[0]), text: q.ai_answer.text, sources: from ? from.sources.slice(0, 1) : [], priority: 8, target: { question_id: q.id, ...(from ? { from_point_id: from.point_id } : {}) } }
    }
    // The model answers in 1 to 2 s: wait for it (up to AI_WAIT_MS) rather than show a deck line
    // first and rewrite it a second later.
    if (q.ai === 'pending' && this.audioMs - q.asked_ms < AI_WAIT_MS) {
      this.recheck(q.asked_ms + AI_WAIT_MS)
      return null
    }
    const p = this.keywordPoint(q)
    if (p) {
      return { key, kind: 'answer', label: this.label('ANSWER', p.sources[0]), text: this.answerText(p, q.kw), sources: p.sources.slice(0, 1), priority: 8, target: { question_id: q.id, from_point_id: p.point_id } }
    }
    // Nothing yet: the model is still looking (it has a few seconds).
    if (q.ai === 'pending') return null
    // With settings (Dec 19): a question from the room the materials can't answer says so plainly.
    if (this.deps.cues && this.fromAudience(q)) {
      const text = this.deps.cues.askTeam && this.hasTeammates() ? 'Not in your materials. Your team has the question.' : 'Not in your materials.'
      return { key, kind: 'answer', label: 'ANSWER', text, sources: [], priority: 8, target: { question_id: q.id } }
    }
    if (asksForValue(q.text) && q.kw.length) {
      const subject = titleCase(q.kw[q.kw.length - 1])
      return { key: `answer:${q.id}`, kind: 'answer', label: 'ANSWER', text: `No figure for ${subject.toLowerCase()} in your materials`, sources: [], priority: 8, target: { question_id: q.id } }
    }
    return null
  }

  /** Q&A: a question you said you'd come back to, with its answer (the YOUR ANSWER cue). */
  private promisedCue(): Desired | null {
    if (!this.allowed('your_answer')) return null
    for (const q of [...this.questions].reverse()) {
      if (!q.deferred || q.answered) continue
      const p = this.keywordPoint(q)
      if (!p) continue
      return { key: `deferred:${q.id}`, kind: 'answer', label: this.label('YOUR ANSWER', p.sources[0]), text: q.ai_answer?.text ?? this.answerText(p, q.kw), sources: p.sources.slice(0, 1), priority: 6, target: { point_id: p.point_id, question_id: q.id } }
    }
    return null
  }

  private finishCue(last: Utt | null): Desired | null {
    const text = last ? spoken(last).trim() : ''
    if (!last || last.question || last.speaker === 'other' || !isUnfinished(text)) return null
    if (this.audioMs - last.end_ms > 4000) return null
    const kw = [...new Set([...keywords(text), ...this.context(last).flatMap(c => keywords(spoken(c)))])]
    const hint = /\b(in|within|after|took|takes)\s*\.?$/i.test(text) ? 'duration' : /\b(at|for|charge[sd]?|pay|pays|price|costs?)\s*\.?$/i.test(text) ? 'money' : null
    const scored = this.points
      .filter(p => this.isWearerSection(this.sectionById.get(p.section_id)))
      .map(p => ({ p, open: usableDetails(p).filter(d => d.quantity && !this.detailHits.has(d.detail_id)), score: overlap(p.keywords, kw) }))
      .filter(x => x.score >= 1)
      .sort((a, b) => b.score - a.score || Math.abs(this.sectionById.get(a.p.section_id)!.order - this.currentSection) - Math.abs(this.sectionById.get(b.p.section_id)!.order - this.currentSection))
    if (!scored.length) return null
    const best = scored[0]
    const tied = scored.filter(x => x.score === best.score && x.open.length && x.p !== best.p)
    if (tied.length && best.open.length) {
      // Two plausible milestones: show the labels, never guess a number.
      const labels = [best.p.label, tied[0].p.label]
      return { key: `finish:ambiguous:${labels.join('|')}`, kind: 'finish', label: this.label(null, best.p.sources[0]), text: labels.join(' / '), sources: [best.p.sources[0], tied[0].p.sources[0]], priority: 7, target: { point_id: best.p.point_id } }
    }
    const d = (hint && best.open.find(x => x.quantity!.kind === hint)) || best.open[0]
    if (!d) return null
    return { key: `detail:${d.detail_id}`, kind: 'finish', label: this.label(null, d.source), text: `${best.p.label} · ${d.text}`, sources: [d.source], priority: 7, target: { point_id: best.p.point_id, detail_id: d.detail_id } }
  }

  private precisionCue(): Desired | null {
    // Dec 19 device test: with the next line always up, a reminder that repeats the sentence just
    // said (for a figure left out) reads as the slides jumping back and forth. The review lists it.
    if (this.steadyLine()) return null
    for (const [pid, hit] of this.pointHits) {
      if (this.audioMs - hit.at_ms > 30_000) continue
      if (this.utts.get(hit.utterance_id)?.answer_window) continue // an answer to a question: don't nag
      const p = this.pointById.get(pid)
      if (!p) continue
      const d = usableDetails(p).find(x => x.quantity && !this.detailHits.has(x.detail_id))
      if (!d || this.offered.has(`detail:${d.detail_id}`)) continue
      return { key: `detail:${d.detail_id}`, kind: 'recover', label: this.label(null, d.source), text: this.recoverText(p, d), sources: [d.source], priority: 6, target: { point_id: p.point_id, detail_id: d.detail_id } }
    }
    return null
  }

  private firstOpen(s: Section): Point | undefined {
    return s.points.find(p => !this.pointHits.has(p.point_id) && !lineSkips(this.prepared, s, p))
  }

  private resumeCue(): Desired | null {
    if (this.resumeSection === null || this.turnKind === 'question') return null
    const s = this.prepared.sections[this.resumeSection]
    const p = s && this.firstOpen(s)
    if (!s || !p || !this.isWearerSection(s)) return null
    return { key: `resume:${p.point_id}`, kind: 'next', label: this.label('BACK TO', p.sources[0]), text: this.cueLine(p, s), sources: p.sources.slice(0, 1), priority: 5, target: { point_id: p.point_id } }
  }

  private skippedCue(): Desired | null {
    for (const s of this.prepared.sections) {
      if (s.order >= this.currentSection || !this.isWearerSection(s)) continue
      if (this.resumeSection === s.order) continue
      for (const p of s.points) {
        if (this.pointHits.has(p.point_id) || p.priority < 3 || this.offered.has(`skipped:${p.point_id}`)) continue
        return { key: `skipped:${p.point_id}`, kind: 'recover', label: this.label('SKIPPED', p.sources[0]), text: this.cueLine(p, s), sources: p.sources.slice(0, 1), priority: 5, target: { point_id: p.point_id } }
      }
    }
    return null
  }

  private nextCue(last: Utt | null): Desired | null {
    if (last && !last.final && isUnfinished(spoken(last))) return null
    if (this.turnKind === 'question') return null
    for (const s of this.prepared.sections.slice(this.currentSection)) {
      const p = this.firstOpen(s)
      if (!p) continue
      if (!this.isWearerSection(s)) return null // a teammate's section is next: keep the main line clear
      const deferred = this.questions.find(q => q.deferred && !q.answered && q.point_ids.includes(p.point_id))
      if (deferred && this.allowed('your_answer')) {
        return { key: `deferred:${deferred.id}`, kind: 'answer', label: this.label('YOUR ANSWER', p.sources[0]), text: this.answerText(p, deferred.kw), sources: p.sources.slice(0, 1), priority: 6, target: { point_id: p.point_id, question_id: deferred.id } }
      }
      const kind: CueKind = 'next'
      return { key: `next:${p.point_id}`, kind, label: this.label('NEXT', p.sources[0]), text: this.cueLine(p, s), sources: p.sources.slice(0, 1), priority: 4, target: { point_id: p.point_id } }
    }
    return null
  }

  private desiredStatus(): Desired | null {
    // Q&A: no time advice or handoffs (the talk is over); the lens shows a Q&A clock instead.
    if (this.phase === 'qa') return null
    // Past the limit with over-time reminders on, they own the TIME line: the older section advice
    // ("Time up · ask") would otherwise come back between them and alternate on the lens.
    const limit = this.prepared.time_limit_s
    const overOwns = !!this.deps.cues?.overTime && !!limit && this.audioMs / 1000 >= limit && this.allowed('time')
    return this.overTimeCue() ?? this.fixedWarning() ?? (overOwns ? null : this.timingCue()) ?? this.handoffCue()
  }

  /**
   * Settings timing.over_time: past the limit, "Time's up · wrap up" (unless warn_0 already said
   * "Time up"), then "Over 0:30 · wrap up", "Over 1:00 · wrap up"… each shown once, for
   * WARNING_SHOW_MS, until Q&A starts. A reminder the speaker never paused for is replaced by the next.
   */
  private overTimeCue(): Desired | null {
    const cfg = this.deps.cues
    const limit = this.prepared.time_limit_s
    if (!cfg?.overTime || !limit || this.phase !== 'talk' || !this.allowed('time')) return null
    const over = this.audioMs / 1000 - limit
    if (over < 0) return null
    const step = Math.floor(over / OVER_STEP_S)
    if (step === 0 && cfg.warn0) return null
    const key = `over:${step}`
    const done = this.cues.find(c => c.key === key)
    if (done && (done.cleared || (done.shown_ms !== undefined && this.audioMs - done.shown_ms >= WARNING_SHOW_MS))) return null
    const text = step === 0 ? "Time's up · wrap up" : `Over ${mss(step * OVER_STEP_S * 1000)} · wrap up`
    return { key, kind: 'timing', label: 'TIME', text, sources: [], priority: 3, target: {} }
  }

  /** Past the limit, the reminders follow the clock, not only speech: look once per audio second. */
  private tickOverTime() {
    const limit = this.prepared.time_limit_s
    if (this.ended || !this.deps.cues?.overTime || !limit || this.phase !== 'talk' || this.audioMs < limit * 1000) return
    const sec = Math.floor(this.audioMs / 1000)
    if (sec === this.overTick) return
    this.overTick = sec
    this.applyStatus(this.desiredStatus())
  }

  /** Settings' fixed warnings (1:00, 0:30, 0:00 left): each at most once, in the last section too. */
  private fixedWarning(): Desired | null {
    const cfg = this.deps.cues
    const limit = this.prepared.time_limit_s
    if (!cfg || !limit) return null
    const remaining = limit - this.audioMs / 1000
    let at: number | null = null
    // The latest switched-on mark crossed. A mark the limit never reaches (1:00 in a 45 s pitch) never fires.
    for (const [mark, on] of [[60, cfg.warn60], [30, cfg.warn30], [0, cfg.warn0]] as const) if (on && limit > mark && remaining <= mark) at = mark
    if (at === null) return null
    const key = `warn:${at}`
    const done = this.cues.find(c => c.key === key)
    // Shown at a pause and given its time, or already taken off: never again.
    if (done && (done.cleared || (done.shown_ms !== undefined && this.audioMs - done.shown_ms >= WARNING_SHOW_MS))) return null
    const text = at === 60 ? '1:00 left' : at === 30 ? '30 s left' : 'Time up'
    return { key, kind: 'timing', label: 'TIME', text, sources: [], priority: 3, target: {} }
  }

  private timingCue(): Desired | null {
    const sections = this.prepared.sections
    const cur = sections[this.currentSection]
    const limit = this.prepared.time_limit_s
    const mode = this.deps.cues?.timeCues ?? 'behind_or_end'
    if (limit && cur && mode !== 'off' && this.allowed('time')) {
      const elapsed = this.audioMs / 1000
      const remaining = limit - elapsed
      const plannedEnd = sections.slice(0, this.currentSection + 1).reduce((n, s) => n + s.est_duration_s, 0)
      const close = sections.length > 1 ? sections[sections.length - 1] : undefined
      const closeOpen = close && close.order > this.currentSection && close.points.some(p => !this.pointHits.has(p.point_id))
      const closeReserve = close?.est_duration_s ?? 0
      // "end" keeps only the closing-section half of the rule.
      const late = mode === 'behind_or_end' && elapsed > plannedEnd + 5
      const tight = closeOpen && remaining <= closeReserve + 10
      if ((late || tight) && sections.some(s => s.order > this.currentSection)) {
        const target = tight || !closeOpen ? (closeOpen ? close! : sections[this.currentSection + 1]) : sections.slice(this.currentSection + 1).find(s => s.points.some(p => !this.pointHits.has(p.point_id)) && s.points.some(p => p.priority >= 3)) ?? close!
        const bucket = remaining <= 0 ? 0 : remaining > 60 ? Math.floor(remaining / 10) * 10 : Math.floor(remaining / 5) * 5
        const where = target.title.replace(/^the\s+/i, '').toLowerCase()
        const text = bucket <= 0 ? `Time up · ${where}` : `${bucket} s left · move to ${where}`
        return { key: `timing:${target.section_id}`, kind: 'timing', label: 'TIME', text, sources: [], priority: 3, target: { section_id: target.section_id } }
      }
    }
    return null
  }

  private handoffCue(): Desired | null {
    if (!this.allowed('handoff')) return null
    const sections = this.prepared.sections
    const cur = sections[this.currentSection]
    const next = sections[this.currentSection + 1]
    if (cur && next && !this.isWearerSection(cur) && this.isWearerSection(next) && this.prepared.wearer_presenter_id) {
      const done = cur.points.filter(p => this.pointHits.has(p.point_id)).length
      if (done >= Math.ceil(cur.points.length / 2) && !next.points.some(p => this.pointHits.has(p.point_id))) {
        return { key: `handoff:${next.section_id}`, kind: 'handoff', label: 'HANDOFF', text: `You're next · ${next.title.toLowerCase()}`, sources: [], priority: 3, target: { section_id: next.section_id } }
      }
    }
    return null
  }

  /** Recompute and send the minimal show/update/clear set. `atPause` is the pause about to open. */
  private plan(atPause?: string) {
    if (this.ended) return
    this.validateActive()
    this.applyMain(this.desiredMain(), atPause)
    this.applyStatus(this.desiredStatus())
    this.applyLine()
  }

  private steadyLine(): boolean {
    return this.deps.cues?.nextLine === 'always'
  }

  /** The next open point after where the speaker is (null: none left, or a teammate's part is next).
   *  Slide furniture (an event name, a website) is passed: it's on the slide, not something to say. */
  private linePointNow(): { p: Point; s: Section } | null {
    for (const s of this.prepared.sections) {
      for (const p of s.points) {
        if (p.order <= this.linePos || this.pointHits.has(p.point_id)) continue
        if (!this.isWearerSection(s)) return null
        if (lineSkips(this.prepared, s, p)) continue
        return { p, s }
      }
    }
    return null
  }

  /** Dec 19: NEXT, BACK TO and SKIPPED cues say the point as a sentence to say (the same line as the
   *  steady line: your edit, your script, or the written line). Only a point with nothing but its
   *  outline keeps the short "Title · label" form, which reads better than a stitched sentence. */
  /** Dec 19: a figure left out, said as the point's sentence (which carries it), not "Label · figure". */
  private recoverText(p: Point, d: Detail): string {
    const line = pointLine(this.prepared, p)
    if (line.source !== 'outline' && numbersIn(line.text).some(n => numbersIn(d.text).includes(n))) return line.text
    return `Mention ${d.text}: ${p.label.replace(/[.]+$/, '')}.`
  }

  private cueLine(p: Point, s: Section): string {
    const line = pointLine(this.prepared, p)
    return line.source === 'outline' ? joinTitle(s.title, p.label) : line.text
  }

  /** What the steady line says for a point, a sentence to say (prep/spoken.ts pointLine): the speaker's
   *  own edit, else their script's sentence (a text or Word upload, or PowerPoint speaker notes), else the
   *  line the model wrote from the slides, else a sentence built from the outline. Never "Title · label". */
  lineFor(p: Point, _s?: Section): { label: string; text: string; sources: SourceRef[] } {
    const line = pointLine(this.prepared, p)
    if (line.script) return { label: `SCRIPT · ${line.script.ref.toUpperCase()}`, text: line.text, sources: [line.script] }
    return { label: this.label('NEXT', p.sources[0]), text: line.text, sources: p.sources.slice(0, 1) }
  }

  /** Send the steady line when it changes (cues.next_line 'always' only). */
  private applyLine() {
    if (this.ended || !this.steadyLine()) return
    // Q&A: the script is done, so the line clears.
    const at = this.phase === 'qa' ? null : this.linePointNow()
    const want = at ? this.lineFor(at.p, at.s) : null
    const key = at && want ? `${at.p.point_id}|${want.label}|${want.text}` : ''
    if (key === this.lineKey) return
    this.lineKey = key
    const pointId = at?.p.point_id ?? null
    if (pointId !== this.linePoint || !this.line) this.lineN += 1
    this.linePoint = pointId
    this.line = {
      v: CONTRACT_VERSION,
      type: 'next_line',
      msg_id: msgId(),
      session_id: this.session_id,
      line_id: `l-${this.lineN}`,
      label: want?.label ?? '',
      text: want?.text ?? null,
      sources: want?.sources ?? [],
      ...(pointId ? { point_id: pointId } : {}),
    }
    this.emit(this.line)
    this.note(`[line] ${this.line.line_id} ${want ? `"${want.text}" (${want.label})` : 'cleared'}`)
  }

  /** The outline the session is running on now (tests, traces). */
  get preparedNow(): Prepared {
    return this.prepared
  }

  /** The pitch clock now (session_clock): at Start, on a phase change, every 30 s of audio, and for
   *  a page that reattaches. The lens ticks locally from it. */
  clockNow(): SessionClock {
    return {
      v: CONTRACT_VERSION,
      type: 'session_clock',
      msg_id: msgId(),
      session_id: this.session_id,
      elapsed_ms: Math.round(this.audioMs),
      time_limit_s: this.prepared.time_limit_s ?? null,
      phase: this.phase,
      ...(this.phase === 'qa' && this.qaStartedMs !== null ? { phase_started_ms: this.qaStartedMs } : {}),
    }
  }

  private sendClock() {
    if (this.ended) return
    this.clockAt = this.audioMs
    this.emit(this.clockNow())
  }

  /** The steady line now, for a page that reattaches (null: none sent, or the setting is off). */
  get currentLine(): NextLine | null {
    return this.line && this.line.text !== null ? this.line : null
  }

  private applyMain(want: Desired | null, atPause?: string) {
    const cur = this.main
    if (cur && cur.dismissed_pause && cur.dismissed_pause === this.currentPause && !atPause) return // wearer hid it this pause
    if (want && cur?.key !== want.key && this.inGap()) want = null // a new cue waits out the minimum gap
    if (!want) {
      if (cur && !cur.shown_pause) this.clear(cur, 'superseded')
      return
    }
    // Dec 19 device test: answers and lines swapped every second or two. A cue on the lens stays at
    // least MIN_READ_MS before anything else takes its place; the plan runs again when it may.
    const seen = cur && !cur.cleared ? cur.seen_ms : undefined
    const urgent = want.kind === 'answer' && cur?.kind !== 'answer' // a question outranks a reminder
    if (cur && seen !== undefined && cur.key !== want.key && !urgent && this.audioMs - seen < MIN_READ_MS) {
      this.recheck(seen + MIN_READ_MS)
      return
    }
    if (cur && cur.key === want.key) {
      // An answer the wearer is already reading keeps its words (no rewrite mid-sentence).
      if (cur.kind === 'answer' && seen !== undefined) return
      if (cur.turn_id !== this.turn) {
        if (!cur.shown_pause || atPause) {
          this.clear(cur, 'superseded')
          this.show(want, 'main', atPause ? undefined : (this.currentPause ?? undefined))
        }
        return
      }
      if (cur.text !== oneLine(want.text) || JSON.stringify(cur.sources) !== JSON.stringify(want.sources)) this.update(cur, want)
      return
    }
    // A cue on the lens stays through unrelated speech; swap only at a pause. An answer is the
    // exception (Dec 19): it's needed now, not when the wearer next goes quiet.
    const now = want.kind === 'answer' && !atPause
    if (cur && cur.shown_pause && !atPause && !now) return
    if (cur) this.clear(cur, 'superseded')
    // Swapped as a pause opens: send it held (pause_start follows at once). A pause_id is only
    // attached when the cue arrives inside a pause that is already open (contract §6.1).
    this.show(want, 'main', atPause ? undefined : (this.currentPause ?? undefined))
    if (now && !this.currentPause) this.openPauseNow()
  }

  private recheckAt: number | null = null
  /** Plan again at this point on the audio timeline (the earliest asked for wins). */
  private recheck(atMs: number) {
    this.recheckAt = this.recheckAt === null ? atMs : Math.min(this.recheckAt, atMs)
  }

  /** Dec 19: the lens shows held cues only at a pause. An answer can't wait for one (the wearer
   *  often starts talking at once), so open a pause now; the next words close it again. */
  private nowPause: string | null = null
  private nowN = 0
  /** Close the pause opened for an answer (before talk resumes or a real pause opens). */
  private closeNowPause(atMs: number) {
    if (this.nowPause && this.currentPause === this.nowPause) {
      this.emit({ v: CONTRACT_VERSION, type: 'pause_end', msg_id: msgId(), session_id: this.session_id, pause_id: this.nowPause, at_ms: Math.round(atMs) })
      this.currentPause = null
    }
    this.nowPause = null
  }
  private openPauseNow() {
    const at = Math.round(this.audioMs)
    const pause_id = `pz-now-${++this.nowN}`
    this.currentPause = pause_id
    this.nowPause = pause_id
    this.emit({ v: CONTRACT_VERSION, type: 'pause_start', msg_id: msgId(), session_id: this.session_id, pause_id, at_ms: at, turn_id: this.turn })
    const cue = this.main
    if (cue && !cue.cleared && !cue.shown_pause) {
      cue.shown_pause = pause_id
      cue.shown_ms = at
      cue.seen_ms ??= at
      this.note(`[lens] ${cue.label} / ${cue.text} (shown now: an answer)`)
      this.offered.add(cue.key)
    }
  }

  private applyStatus(want: Desired | null) {
    const cur = this.status
    if (!want) {
      if (cur) this.clear(cur, cur.kind === 'timing' ? 'expired' : 'superseded')
      return
    }
    if (cur && cur.key === want.key) {
      if (cur.text !== oneLine(want.text)) this.update(cur, want)
      return
    }
    if (cur) this.clear(cur, 'superseded')
    this.show(want, 'status')
    // Inside an open pause the lens shows it at once (an over-time reminder while the speaker is
    // silent): it is on the lens from now, so its WARNING_SHOW_MS runs from now too.
    if (this.currentPause && this.status) {
      this.status.shown_pause = this.currentPause
      this.status.shown_ms = this.audioMs
      this.note(`[lens] ${this.status.label} / ${this.status.text}`)
    }
  }

  /** Drop or refresh cues whose evidence changed (source revision, correction, removal). */
  private validateActive() {
    const reworded = this.reworded.size > 0
    try {
      this.validateCues()
    } finally {
      if (reworded) this.reworded.clear()
    }
  }

  private validateCues() {
    for (const cue of [this.main, this.status]) {
      if (!cue || cue.cleared) continue
      const stale = cue.sources.some(src => src.source_id !== 'correction' && !this.prepared.basis.some(b => b.source_id === src.source_id && b.revision === src.revision))
      const gone =
        (cue.target.detail_id && !(this.detailById.get(cue.target.detail_id) && usable(this.detailById.get(cue.target.detail_id)!.detail))) ||
        [cue.target.point_id, cue.target.from_point_id].some(id => id && (!this.pointById.has(id) || this.reworded.has(id)))
      if (gone) this.clear(cue, 'stale')
      else if (stale) {
        // Same target, newer evidence: refresh in place so a double tap shows the updated value.
        const p = cue.target.point_id ? this.pointById.get(cue.target.point_id) : undefined
        const d = cue.target.detail_id ? this.detailById.get(cue.target.detail_id)?.detail : undefined
        const src = d?.source ?? p?.sources[0]
        if (src) this.update(cue, { ...cue, sources: [src], label: cue.label.replace(/·.*$/, `· ${src.ref.toUpperCase()}`), text: d && p ? `${p.label} · ${d.text}` : cue.text })
        else this.clear(cue, 'stale')
      }
    }
  }

  /** Clear cues whose substance was just said. */
  private checkClears(u: Utt) {
    for (const cue of [this.main, this.status]) {
      if (!cue || cue.cleared) continue
      const t = cue.target
      let done: Hit | undefined
      if (t.contradiction_id) {
        const c = this.contradictions.find(x => x.id === t.contradiction_id)
        const hit = t.detail_id ? this.detailHits.get(t.detail_id) : undefined
        if (c && hit && hit.at_ms >= c.at_ms) done = hit
      } else if (t.question_id && cue.kind === 'answer' && !t.point_id) {
        const q = this.questions.find(x => x.id === t.question_id)
        if (q?.answered && this.contradictions.some(c => c.utterance_id === q.answered!.utterance_id)) {
          this.clear(cue, 'superseded') // answered with a different figure: a check cue follows
          continue
        }
        if (q?.answered) done = { utterance_id: q.answered.utterance_id, at_ms: q.answered.at_ms, speaker: u.speaker, via: 'match' }
        else if (q?.deferred) {
          this.clear(cue, 'stale')
          continue
        }
      } else if (t.detail_id) done = this.detailHits.get(t.detail_id)
      else if (t.point_id) done = this.pointHits.get(t.point_id)
      else if (t.section_id && cue.kind === 'handoff') {
        const s = this.sectionById.get(t.section_id)
        const any = s?.points.map(p => this.pointHits.get(p.point_id)).find(Boolean)
        if (any) done = any
      }
      if (done && done.at_ms >= cue.created_ms - 50) this.clear(cue, 'spoken', done.utterance_id)
    }
  }

  // -------------------------------------------------------------------------
  // Output
  // -------------------------------------------------------------------------

  private show(want: Desired, slot: 'main' | 'status', pause_id?: string) {
    const cue: CueRecord = { ...want, label: oneLine(want.label), text: oneLine(want.text), cue_id: `c-${++this.cueN}`, turn_id: this.turn, slot, created_ms: this.audioMs, ...(pause_id ? { seen_ms: this.audioMs } : {}) }
    this.cues.push(cue)
    if (slot === 'main') this.main = cue
    else this.status = cue
    this.emit({
      v: CONTRACT_VERSION,
      type: 'cue_show',
      msg_id: msgId(),
      session_id: this.session_id,
      cue_id: cue.cue_id,
      kind: cue.kind,
      label: cue.label,
      text: cue.text,
      sources: cue.sources,
      turn_id: cue.turn_id,
      ...(pause_id ? { pause_id } : {}),
      recipient_presenter_id: this.wearer(),
      priority: cue.priority,
    })
    this.note(`[cue] ${cue.cue_id} ${cue.kind} "${cue.text}" (${cue.label})${pause_id ? ` for ${pause_id}` : ' held for next pause'}`)
  }

  private update(cue: CueRecord, want: Pick<Desired, 'label' | 'text' | 'sources'>) {
    cue.label = oneLine(want.label)
    cue.text = oneLine(want.text)
    cue.sources = want.sources
    this.emit({
      v: CONTRACT_VERSION,
      type: 'cue_update',
      msg_id: msgId(),
      session_id: this.session_id,
      cue_id: cue.cue_id,
      kind: cue.kind,
      label: cue.label,
      text: cue.text,
      sources: cue.sources,
      turn_id: cue.turn_id,
      recipient_presenter_id: this.wearer(),
      priority: cue.priority,
    })
    this.note(`[cue] ${cue.cue_id} updated "${cue.text}"`)
  }

  private clear(cue: CueRecord, reason: NonNullable<CueRecord['cleared']>['reason'], utterance_id?: string) {
    if (cue.cleared) return
    cue.cleared = { reason, at_ms: this.audioMs, utterance_id }
    if (this.main === cue) this.main = null
    if (this.status === cue) this.status = null
    this.emit({
      v: CONTRACT_VERSION,
      type: 'cue_clear',
      msg_id: msgId(),
      session_id: this.session_id,
      cue_id: cue.cue_id,
      reason,
      ...(utterance_id ? { evidence_utterance_id: utterance_id } : {}),
    })
    this.note(`[cue] ${cue.cue_id} cleared: ${reason}`)
  }

  private emit(m: AdhvikToAbhi) {
    const check = validateMessage(m)
    if (!check.ok) {
      this.note(`[contract] refusing to send invalid ${m.type}: ${check.error}`)
      return
    }
    this.deps.send(m)
  }

  private note(line: string) {
    const stamped = `${fmtMs(this.audioMs)} ${line}`
    this.log.push(stamped)
    this.deps.log?.(stamped)
  }

  // -------------------------------------------------------------------------
  // Prep changes and the end of the session
  // -------------------------------------------------------------------------

  /** Points the speaker reworded since the last outline: cues built from the old wording are stale. */
  private reworded = new Set<string>()

  private usePrepared(p: Prepared) {
    const before = this.pointById
    for (const pt of allPoints(p)) {
      const old = before?.get(pt.point_id)
      if (old && old.correction_id !== pt.correction_id) this.reworded.add(pt.point_id)
    }
    this.prepared = p
    this.points = allPoints(p)
    this.pointById = new Map(this.points.map(pt => [pt.point_id, pt]))
    this.detailById = new Map(this.points.flatMap(pt => pt.details.map(d => [d.detail_id, { point: pt, detail: d }] as const)))
    this.sectionById = new Map(p.sections.map(s => [s.section_id, s]))
    this.core = new Map(this.points.map(pt => [pt.point_id, keywords(`${pt.label} ${pt.summary}`)]))
    if (this.currentSection >= p.sections.length) this.currentSection = Math.max(0, p.sections.length - 1)
  }

  /** The review, once the session has ended (null before). */
  get finalReview(): SessionReview | null {
    return this.review
  }

  /** Idempotent: a second End returns the same review (same msg_id, so the app dedupes it). */
  end(): Promise<SessionReview> {
    if (this.ending) {
      if (this.review) this.deps.send(this.review)
      return this.ending
    }
    this.ending = (async () => {
      await this.deps.transcriber.finish().catch(() => {})
      await Promise.race([Promise.all([...this.semanticPending]), new Promise(r => setTimeout(r, 4000))])
      this.ended = true
      this.unsubscribe()
      this.note('[session] ended')
      this.review = buildReview(this, this.prepared)
      this.emit(this.review)
      this.deps.onEnded?.()
      return this.review
    })()
    return this.ending
  }

  // Read-only accessors for the review builder
  get cueHistory() {
    return this.cues
  }
  get questionList() {
    return this.questions
  }
}

/** What was said, without "um" and "uh": all matching reads this; the transcript keeps the fillers. */
const spoken = (u: Utt) => stripFillers(u.text)
/** A cue on the lens stays this long before another takes its place (audio ms). */
export const MIN_READ_MS = 6000
/** How long an answer waits for the model before the deck's own line goes up instead. */
export const AI_WAIT_MS = 2500
/** A web answer: one line, no links, not too long. */
function webCheck(raw: string | null | undefined): { ok: true; text: string } | { ok: false; why: string } {
  let text = oneLine(raw ?? '').replace(/^["“'‘]+|["”'’]+$/g, '').replace(/\s*[—–]\s*/g, ', ').trim()
  if (!text) return { ok: false, why: 'no answer' }
  const words = text.split(' ')
  if (words.length > ANSWER_MAX_WORDS * 2) return { ok: false, why: `too long (${words.length} words)` }
  if (words.length > ANSWER_MAX_WORDS + 4) text = `${words.slice(0, ANSWER_MAX_WORDS + 4).join(' ').replace(/[,;:.]+$/, '')}…`
  return { ok: true, text }
}
const ASK_START = /^\s*(?:(?:and|so|but|okay|ok|also)[,\s]+)?(could|can|would|will|should|do|does|did|is|are|was|were|have|has|what|what's|how|why|when|where|which|who|whose|explain|tell|walk)\b/i
/** "Could you explain each of the" + "changes?": the second piece finishes the first. A piece that
 *  starts its own question ("Is anyone paying?") stands alone. */
export function continuesQuestion(prev: string, piece: string): boolean {
  if (ASK_START.test(piece)) return false
  return ASK_START.test(prev) || piece.trim().split(/\s+/).length <= 3
}
const usable = (d: Detail) => d.status === 'approved' || d.status === 'corrected'
const joinTitle = (title: string, label: string) => {
  if (title.toLowerCase() === label.toLowerCase()) return title
  const soft = /^[A-Z][a-z]/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label
  return `${title} · ${soft}`
}

export function fmtMs(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.${String(Math.floor((ms % 1000) / 100))}`
}
