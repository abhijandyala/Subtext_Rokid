// Running the Rokid glasses from the phone, without the DOM (docs/rokid/phone-app-plan.md sections 5, 6a):
// what the Start tab offers for a GET /glasses answer, what the glasses live screen shows for each poll,
// and the lens mirror, which runs the copies of what speech-service sent the glasses through the same
// SessionModel the G2 app uses.
import type { AdhvikToAbhi, QuestionAsked, SessionClock, TeammateNote } from '../contract/events'
import type { SubtextSettings } from '../contract/settings'
import type { LensView } from '../lens/view'
import { SessionModel } from '../session/model'
import { visibleMainCue, visibleNote } from '../session/derive'
import type { GlassesDevice, GlassesPoll, GlassesRun, GlassesView } from './api'
import type { PitchClock } from './lens-settings'

/** A pitch that still holds the glasses. */
export const active = (r: GlassesRun | null | undefined): r is GlassesRun => !!r && (r.state === 'starting' || r.state === 'live' || r.state === 'ending')

export type StartState =
  | { kind: 'laptop_offline' }
  | { kind: 'server_offline'; configured: boolean }
  | { kind: 'running'; run: GlassesRun }
  | { kind: 'busy'; run: GlassesRun }
  | { kind: 'ready'; device: GlassesDevice | null; oldBuild: boolean }
  | { kind: 'not_connected' }

/** The Start tab for this talk. `v` is null when the laptop didn't answer. */
export function startState(v: GlassesView | null, talkId: string): StartState {
  if (!v) return { kind: 'laptop_offline' }
  // A running pitch first: its screen says what's wrong with the link, and End must stay reachable.
  if (active(v.run)) return v.run.talk_id === talkId ? { kind: 'running', run: v.run } : { kind: 'busy', run: v.run }
  if (v.link !== 'connected') return { kind: 'server_offline', configured: v.link !== 'off' }
  if (v.connected) return { kind: 'ready', device: v.device, oldBuild: v.device?.settings_support === false }
  return { kind: 'not_connected' }
}

/** "78 % · agent 0.6.1" (what's known of it). */
export function deviceLine(d: GlassesDevice | null): string {
  if (!d) return ''
  return [typeof d.battery === 'number' ? `${Math.round(d.battery)} %` : null, d.agent_version ? `agent ${d.agent_version}` : null].filter(Boolean).join(' · ')
}

/** The pitches list's chip. */
export function glassesChip(v: GlassesView | null): { text: string; ok: boolean } {
  if (!v) return { text: 'Laptop offline', ok: false }
  if (v.link !== 'connected') return { text: 'Cue server unreachable', ok: false }
  if (active(v.run)) return { text: 'Pitch running on the glasses', ok: true }
  if (!v.connected) return { text: 'Glasses not connected', ok: false }
  const battery = typeof v.device?.battery === 'number' ? ` · ${Math.round(v.device.battery)} %` : ''
  return { text: `Glasses ready${battery}`, ok: true }
}

// ── the glasses live screen ──────────────────────────────────────────────────

export const LOST_AFTER_MS = 60_000
export const REVIEW_LATE_MS = 30_000

/** What the screen remembers between polls. */
export interface LiveTrack {
  /** The session this screen has seen running. */
  sessionId: string | null
  /** When the glasses' socket went away mid-pitch. */
  lostSince: number | null
  /** When End was pressed here, or the run was first seen ending. */
  endingSince: number | null
}
export const NEW_TRACK: LiveTrack = { sessionId: null, lostSince: null, endingSince: null }

export type LiveScreen =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'start_failed'; error: string }
  | { kind: 'live'; glasses: 'ok' | 'reconnecting' | 'lost'; server: boolean }
  | { kind: 'ending' }
  | { kind: 'review_late' }
  | { kind: 'review'; sessionId: string }

/** End pressed on this phone: show "Building your review…" at once. */
export const endPressed = (t: LiveTrack, now: number): LiveTrack => ({ ...t, endingSince: t.endingSince ?? now })

/** One poll → what to show, and what to remember. */
export function trackLive(t: LiveTrack, p: GlassesPoll, talkId: string, now: number): { track: LiveTrack; screen: LiveScreen } {
  const run = p.run && p.run.talk_id === talkId ? p.run : null
  // Only a pitch that got going counts as seen: a failed start has no review to wait for.
  const sessionId = run && run.state !== 'starting' && run.state !== 'idle' ? run.session_id : t.sessionId
  const track: LiveTrack = { ...t, sessionId }
  const state = run?.state ?? 'idle'
  const reviewId = p.session_id ?? sessionId

  if (state === 'starting') return { track, screen: run?.error ? { kind: 'start_failed', error: run.error } : { kind: 'starting' } }
  if (state === 'live') {
    track.endingSince = null
    track.lostSince = p.connected ? null : (t.lostSince ?? now)
    const glasses = track.lostSince === null ? 'ok' : now - track.lostSince >= LOST_AFTER_MS ? 'lost' : 'reconnecting'
    return { track, screen: { kind: 'live', glasses, server: p.link === 'connected' } }
  }
  // Ending, ended, or gone back to idle.
  if (p.review_ready && reviewId) return { track, screen: { kind: 'review', sessionId: reviewId } }
  if (state === 'idle' && run?.error && t.endingSince === null) return { track, screen: { kind: 'start_failed', error: run.error } }
  // Idle with nothing seen here: nothing to wait for.
  if (state === 'idle' && t.sessionId === null && t.endingSince === null) return { track, screen: { kind: 'idle' } }
  track.lostSince = null
  track.endingSince = t.endingSince ?? now
  return { track, screen: now - track.endingSince >= REVIEW_LATE_MS ? { kind: 'review_late' } : { kind: 'ending' } }
}

/** Elapsed since the run started, ms (0 when unknown). */
export function elapsedMs(run: GlassesRun | null | undefined, now: number): number {
  const t = run ? Date.parse(run.started_at) : NaN
  return Number.isFinite(t) ? Math.max(0, now - t) : 0
}

// ── questions (Dec 19) ───────────────────────────────────────────────────────

/** A question someone asked, from question_asked (latest copy). */
export interface LiveQuestion {
  id: string
  text: string
  speaker: 'wearer' | 'other' | 'uncertain'
  answer: string | null
  source: 'materials' | 'ai' | null
  /** Sent to the team on Telegram. */
  forward: boolean
  /** When it was first heard (the event's time). */
  firstAt: number
  /** How many copies arrived: a second one is the AI's verdict. */
  updates: number
}

/** How long the phone waits for the AI's answer before saying the materials don't have one. The service
 *  drops an answer later than about 6 s. */
export const AI_WAIT_MS = 8000

/** The question card on the live screen: the answer line and the note under it. */
export function questionCard(q: LiveQuestion, s: SubtextSettings, now: number): { answer: string | null; note: string; tone: 'ok' | 'wait' | 'none' } {
  if (q.answer) return { answer: q.answer, note: q.source === 'ai' ? 'Written by AI from your materials' : 'From your materials', tone: 'ok' }
  if (q.forward) return { answer: null, note: 'Not in your materials · sent to your team', tone: 'none' }
  const waiting = s.cues.answer_ai && q.updates < 2 && now - q.firstAt < AI_WAIT_MS
  return waiting ? { answer: null, note: 'Finding an answer…', tone: 'wait' } : { answer: null, note: 'Not in your materials', tone: 'none' }
}

/** "Q&A · pitch took 04:12" / "03:12 left" / "00:12 over" / "No time limit", and the big clock's time, for the
 *  live screen's clock row from a session_clock. */
export function clockRowText(c: PitchClock, clock: (ms: number) => string): { big: string; sub: string; over: boolean } {
  if (c.phase === 'qa') {
    const start = Math.min(c.elapsedMs, c.phaseStartedMs ?? c.elapsedMs)
    return { big: clock(c.elapsedMs - start), sub: `Q&A · pitch took ${clock(start)}`, over: false }
  }
  if (!c.limitS) return { big: clock(c.elapsedMs), sub: 'No time limit', over: false }
  const leftMs = c.limitS * 1000 - c.elapsedMs
  return leftMs >= 0 ? { big: clock(c.elapsedMs), sub: `${clock(leftMs)} left`, over: false } : { big: clock(c.elapsedMs), sub: `${clock(-leftMs)} over`, over: true }
}

// ── the lens mirror ──────────────────────────────────────────────────────────

/** What the glasses' lens gets; the rest (prep, review, device_status) isn't the lens's. */
const LENS_TYPES = new Set(['cue_show', 'cue_update', 'cue_clear', 'pause_start', 'pause_end', 'transcript_update', 'service_status', 'note_spoken'])
const atMs = (at: string | number, now: number) => (typeof at === 'number' ? at : Date.parse(at) || now)

/** The lens, rebuilt on the phone from the copies notes-service buffers. Close to the glasses, not exact:
 *  auto-hide runs on this phone's clock, and a tap on the glasses isn't reported back. */
export class GlassesMirror {
  sessionId: string | null = null
  /** The cursor for the next poll. */
  since = 0
  private lastSeq = -1
  private model: SessionModel

  constructor(private readonly settings: SubtextSettings) {
    this.model = this.fresh(null)
  }

  private fresh(sessionId: string | null): SessionModel {
    const m = new SessionModel({ cooldownMs: this.settings.cues.repeat_cooldown_s * 1000 })
    if (sessionId) m.start(sessionId)
    m.setLink('open')
    return m
  }

  /** Feed one poll. Returns false when the poll can't be used (another session, or the buffer restarted):
   *  the mirror has reset its cursor, so poll again from the start. */
  apply(p: GlassesPoll, now: number): boolean {
    const sid = p.session_id
    if (sid && sid !== this.sessionId) {
      const asked = this.since
      this.reset(sid)
      if (asked !== 0) return false
    } else if (p.next < this.since) {
      this.reset(this.sessionId)
      return false
    }
    for (const e of p.events) {
      if (e.seq <= this.lastSeq) continue
      this.lastSeq = e.seq
      if (typeof e.msg.type === 'string' && LENS_TYPES.has(e.msg.type)) this.model.receive(e.msg as unknown as AdhvikToAbhi, atMs(e.at, now))
      // Teammate notes that went to the Rokid lens through notes-service (it mirrors what it sent).
      else if (e.msg.type === 'teammate_note') this.model.receiveNote(e.msg as unknown as TeammateNote, atMs(e.at, now))
      else if (e.msg.type === 'teammate_note_withdrawn' && typeof e.msg.note_id === 'string') this.model.withdrawNote(e.msg.note_id, atMs(e.at, now))
      // The steady next line (settings cues.next_line 'always'), as the glasses keep it.
      else if (e.msg.type === 'next_line' && typeof e.msg.line_id === 'string') {
        const text = typeof e.msg.text === 'string' ? e.msg.text.trim() : ''
        this.line = text ? { id: e.msg.line_id, label: typeof e.msg.label === 'string' ? e.msg.label : '', text } : null
      }
      // The pitch clock (Dec 19): the latest one, ticked on locally from when it arrived.
      else if (e.msg.type === 'session_clock') this.receiveClock(e.msg, atMs(e.at, now))
      // A question someone asked, and (same question_id) its answer once known.
      else if (e.msg.type === 'question_asked') this.receiveQuestion(e.msg, atMs(e.at, now))
    }
    this.since = Math.max(this.since, p.next)
    const run = p.run && p.run.session_id === this.sessionId ? p.run : null
    if (run && (run.state === 'ending' || run.state === 'ended')) {
      this.model.end(now)
      this.endedAt ??= now
    }
    this.model.setLink(p.connected ? 'open' : 'closed')
    this.tick(now)
    return true
  }

  private reset(sessionId: string | null) {
    this.sessionId = sessionId
    this.since = 0
    this.lastSeq = -1
    this.content = ''
    this.hiddenCue = false
    this.hiddenMate = false
    this.autoHide = null
    this.line = null
    this.pitchClock = null
    this.endedAt = null
    this.questions = new Map()
    this.model = this.fresh(sessionId)
  }

  // ── the pitch clock and questions (Dec 19) ─────────────────────────────────
  private pitchClock: { msg: Pick<SessionClock, 'elapsed_ms' | 'time_limit_s' | 'phase' | 'phase_started_ms'>; at: number } | null = null
  private questions = new Map<string, LiveQuestion>()
  /** When this phone saw the pitch end: the clock stops there. */
  private endedAt: number | null = null

  private receiveClock(m: Record<string, unknown>, at: number) {
    if (typeof m.elapsed_ms !== 'number' || !Number.isFinite(m.elapsed_ms) || (m.phase !== 'talk' && m.phase !== 'qa')) return
    const limit = typeof m.time_limit_s === 'number' && m.time_limit_s > 0 ? m.time_limit_s : null
    // Q&A without a start time counts from this message (as the glasses do, lib/clock.ts readClock);
    // left unset it would read "Q&A 0:00" for good.
    const started = typeof m.phase_started_ms === 'number' && Number.isFinite(m.phase_started_ms) ? m.phase_started_ms : m.phase === 'qa' ? m.elapsed_ms : undefined
    this.pitchClock = { msg: { elapsed_ms: m.elapsed_ms, time_limit_s: limit, phase: m.phase, phase_started_ms: started }, at }
  }

  private receiveQuestion(m: Record<string, unknown>, at: number) {
    if (typeof m.question_id !== 'string' || typeof m.text !== 'string') return
    const q = m as unknown as QuestionAsked
    const old = this.questions.get(q.question_id)
    // Re-sent with the answer: it keeps its place (and when it arrived), the newest copy wins.
    this.questions.delete(q.question_id)
    this.questions.set(q.question_id, {
      id: q.question_id,
      text: q.text.trim(),
      speaker: q.speaker,
      answer: typeof q.answer === 'string' && q.answer.trim() ? q.answer.trim() : null,
      source: q.answer_source === 'materials' || q.answer_source === 'ai' ? q.answer_source : null,
      forward: q.forward === true,
      firstAt: old?.firstAt ?? at,
      updates: (old?.updates ?? 0) + 1,
    })
  }

  /** Where the pitch is now: the last session_clock, run on by the time since it arrived. Stops at End
   *  (where it had got to then, not back at the last resync). */
  clock(now: number): PitchClock | null {
    const c = this.pitchClock
    if (!c) return null
    const upTo = this.endedAt !== null ? Math.min(now, this.endedAt) : now
    return { elapsedMs: c.msg.elapsed_ms + Math.max(0, upTo - c.at), limitS: c.msg.time_limit_s, phase: c.msg.phase, phaseStartedMs: c.msg.phase_started_ms }
  }

  /** The latest question asked, with its answer as the lens has it. */
  question(): LiveQuestion | null {
    let last: LiveQuestion | null = null
    for (const q of this.questions.values()) if (!last || q.firstAt >= last.firstAt) last = q
    return last
  }

  // Hide, Show and auto-hide are display overlays, as on the glasses (lib/taps.ts, lib/auto-hide.ts):
  // they reset when a different cue or note takes the lens and never change the SessionModel, so the
  // mirror can't drift from the real lens (a model recall could bring back an older cue).
  private content = ''
  private hiddenCue = false
  private hiddenMate = false
  private autoHide: { at: number; fired: boolean; revealed: boolean } | null = null
  /** The steady next line: shown in the cue's place whenever no cue is up or the cue was auto-hidden. */
  private line: { id: string; label: string; text: string } | null = null

  private pitching(): boolean {
    const p = this.model.state.phase
    return p === 'live' || p === 'armed'
  }

  /** Auto-hide, as the glasses do it: a cue leaves after lens.auto_hide_s, once. */
  tick(now: number) {
    const st = this.model.state
    const mainId = visibleMainCue(st)?.cue_id ?? ''
    const key = `${mainId}|${visibleNote(st)?.note_id ?? ''}|${this.pitching() && this.line ? this.line.id : ''}`
    if (key !== this.content) {
      const sameCue = this.content.split('|')[0] === mainId
      this.content = key
      this.hiddenCue = false
      this.hiddenMate = false
      if (!sameCue) this.autoHide = mainId ? { at: now, fired: false, revealed: false } : null
    }
    const ms = this.settings.lens.auto_hide_s * 1000
    const live = st.phase === 'live' || st.phase === 'armed'
    if (this.autoHide && !this.autoHide.fired && ms > 0 && live && now - this.autoHide.at >= ms) this.autoHide.fired = true
  }

  /** The phone's Hide: the focused line, as a temple tap does. */
  hide(now: number) {
    this.tick(now)
    const v = this.view()
    if (v.focus === 'mate' && v.mate) this.hiddenMate = true
    else if (v.cue) this.hiddenCue = true
    else if (v.mate) this.hiddenMate = true
  }

  /** The phone's Show: bring back what auto-hide or Hide took down (the glasses do the same). */
  show(now: number) {
    this.tick(now)
    if (this.autoHide && this.autoHide.fired && !this.autoHide.revealed) this.autoHide.revealed = true
    else if (this.hiddenCue) this.hiddenCue = false
    else if (this.hiddenMate) this.hiddenMate = false
  }

  view(): LensView {
    const v = this.model.view()
    const autoHidden = !!this.autoHide && this.autoHide.fired && !this.autoHide.revealed
    // The steady line takes the cue's place when no cue is up or auto-hide took it (a tap hides either).
    const steady = this.pitching() && this.line && (v.cue === null || autoHidden) ? this.line : null
    if (steady) return { ...v, label: this.hiddenCue ? null : steady.label, cue: this.hiddenCue ? null : steady.text, mate: this.hiddenMate ? null : v.mate, focus: v.focus ?? 'cue' }
    const cueGone = this.hiddenCue || autoHidden
    return { ...v, label: cueGone ? null : v.label, cue: cueGone ? null : v.cue, mate: this.hiddenMate ? null : v.mate }
  }
}
