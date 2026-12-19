// Phone app plan §6: the phone runs the Rokid glasses through this service.
//
//   phone ──REST──► here ══ PrepLink ══► speech-service ◄══ /session ══ glasses
//
// The phone presses Start; we make the session_id, create its session row (so the review that
// comes back later is stored by the existing putReview), load the talk's settings and send
// device_start. speech-service reports the glasses with device_status and mirrors every message it
// sends the glasses for that session back to us; we keep those per session with a seq number, and
// the phone polls them (GET /talks/:id/glasses?since=N) to draw the lens as the glasses do.
//
// One pair of glasses, so one pitch at a time. Run state per talk:
//   idle → starting → live → ending → ended          (or back to idle with an error)
// Everything here is in memory: a restart forgets runs and mirrored events, never reviews.
import { randomBytes } from 'node:crypto'
import { DEFAULT_SETTINGS, normalizeSettings, type SubtextSettings } from '../../glasses-app/src/contract/settings.ts'
import type { AssistantState } from './prep.ts'
import type { Store } from './store.ts'

export type RunState = 'idle' | 'starting' | 'live' | 'ending' | 'ended'
export type LensActionName = 'hide' | 'show'

export interface DeviceInfo { device_id: string; agent_version: string; settings_support?: boolean; battery?: number; screen?: { w: number; h: number } }

/** The last device_status speech-service sent, and when. */
export interface DeviceView {
  connected: boolean
  device: DeviceInfo | null
  session_id: string | null
  talk_id: string | null
  phase: 'idle' | 'live' | 'ended' | null
  error: string | null
  at: number
}

export interface Run {
  talk_id: string
  session_id: string
  state: RunState
  started_at: number
  error?: string
}

export interface MirroredEvent { seq: number; at: number; msg: Record<string, unknown> }

/** What the relay needs from the PrepLink (tests give a stand-in). */
export interface DeviceLink {
  readonly state: AssistantState
  sendDevice(m: Record<string, unknown> & { type: string; msg_id: string }): boolean
}

export class GlassesFail extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message)
  }
}

export const START_TIMEOUT_MS = 10_000
/** A connected+idle device_status ends a live run only if no live status for it follows this soon: after a
 *  speech-service restart the glasses send device_hello (idle: the server forgot the pitch) and then
 *  resume the same session with session_start a moment later. */
export const IDLE_GRACE_MS = 3_000
/** speech-service ends the session itself 5 s after device_end; this is only the backstop if nothing comes back. */
export const END_TIMEOUT_MS = 20_000
const MAX_EVENTS = 2000
const KEEP_TRANSCRIPTS = 200
const PAGE = 500
/** Mirrored events kept for this many recent sessions (older ones live on only in the stored review). */
const KEEP_SESSIONS = 5
export const NOT_STARTED = 'Glasses didn’t start. Is Subtext open on the glasses?'
const DEVICE_ERRORS: Record<string, string> = {
  no_glasses: 'Glasses not connected',
  busy: 'The glasses are already running a pitch',
  session_ended: 'That pitch has already ended',
  unknown_session: 'The cue server doesn’t know this pitch',
  server_full: 'The cue server is too busy. Try again in a minute.',
}
/** Refusals that mean a device_start was not delivered. Others (unknown_session from a lens tap or an
 *  End sent before the glasses answered) must not fail a Start that is still on its way. */
const START_REFUSALS = new Set(['no_glasses', 'busy', 'session_ended', 'server_full'])
/** Sessions we told to stop (End, or a Start we gave up on) are remembered this many deep. */
const KEEP_STOPPED = 20
/** Never buffered: prep has its own path, device_status is kept as state. Everything else is mirrored,
 *  session_clock (the lens timer) and question_asked (the Q&A question) included. */
const NOT_MIRRORED = new Set(['prep_result', 'conflicts', 'device_status'])

const settingsKey = (talkId: string) => `settings:talk:${talkId}`
const DEFAULT_KEY = 'settings:default'

export const newSessionId = () => `rk-${Date.now().toString(36)}-${randomBytes(3).toString('base64url').replace(/[-_]/g, 'x').slice(0, 4)}`

interface Mirror { talk_id: string; seq: number; events: MirroredEvent[]; simulated: boolean }

export class GlassesRelay {
  /** Rokid: the glasses hold a teammate note (delivered), show it (shown), or the wearer said it (spoken). */
  onNoteState?: (sessionId: string, noteId: string, state: 'delivered' | 'shown' | 'spoken', revision?: number) => void
  private device: DeviceView | null = null
  private runs = new Map<string, Run>()
  private mirrors = new Map<string, Mirror>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** The talk whose run changed last (GET /glasses shows it). */
  private lastTalk: string | null = null
  private n = 0
  /** Sessions the phone ended or we gave up starting: if the glasses still report one live, stop it again. */
  private stopped = new Set<string>()

  constructor(
    private readonly opts: {
      store: Store
      link: DeviceLink
      log: (line: string) => void
      startTimeoutMs?: number
      endTimeoutMs?: number
      idleGraceMs?: number
    },
  ) {}

  stop() {
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }

  // ── what speech-service tells us ──────────────────────────────────────────
  deviceStatus(m: Record<string, unknown>) {
    const phase = m.phase === 'idle' || m.phase === 'live' || m.phase === 'ended' ? m.phase : null
    const d: DeviceView = {
      connected: m.connected === true,
      device: m.device && typeof m.device === 'object' ? (m.device as DeviceInfo) : null,
      session_id: typeof m.session_id === 'string' ? m.session_id : null,
      talk_id: typeof m.talk_id === 'string' ? m.talk_id : null,
      phase,
      error: typeof m.error === 'string' ? m.error : null,
      at: Date.now(),
    }
    this.device = d
    const about = typeof m.about_session_id === 'string' ? m.about_session_id : d.session_id
    if (d.error && about) {
      const run = this.runOf(about)
      if (run?.state === 'starting' && START_REFUSALS.has(d.error)) return this.fail(run, DEVICE_ERRORS[d.error] ?? d.error)
      if (run?.state === 'live') run.error = DEVICE_ERRORS[d.error] ?? d.error
    }
    if (d.session_id && d.phase === 'live') {
      // Glasses still running a pitch the phone ended, or one whose Start we gave up on (it reached them
      // late, or our device_end beat their session_start): tell them again, or Start stays "busy".
      if (this.stillRunning(d.session_id)) this.stopAgain(d.session_id)
      this.clearTimer(`idle:${d.session_id}`)
    }
    if (d.session_id) {
      let run = this.runOf(d.session_id)
      // After our restart: a pitch we started is still live on the glasses. Adopt it, so End works.
      if (!run && d.phase === 'live') {
        const row = this.opts.store.getSession(d.session_id)
        if (row && row.state === 'live' && !this.active()) {
          run = { talk_id: row.talk_id, session_id: row.session_id, state: 'live', started_at: row.started_at }
          this.setRun(run)
          this.mirrorFor(row.session_id, row.talk_id)
          this.opts.log(`[glasses] picked up live pitch ${row.session_id} for ${row.talk_id}`)
        }
      }
      if (run && d.phase === 'live' && run.state === 'starting') this.toLive(run)
      if (run && d.phase === 'ended') {
        this.toEnded(run)
        this.fetchReview(run) // the review went out while our link was down
      }
    }
    // The glasses are back in standby: whatever we thought was running there is over, unless they
    // resume it a moment later (speech-service restarted and forgot it; the glasses reattach).
    if (d.connected && d.phase === 'idle') {
      for (const run of this.runs.values()) {
        if (run.state !== 'live' && run.state !== 'ending') continue
        if (this.timers.has(`idle:${run.session_id}`)) continue
        this.timer(`idle:${run.session_id}`, this.opts.idleGraceMs ?? IDLE_GRACE_MS, () => {
          if (run.state !== 'live' && run.state !== 'ending') return
          this.toEnded(run)
          this.fetchReview(run)
        })
      }
    }
  }

  /** The link dropped: we no longer know what the glasses are doing. Runs stay as they are. */
  linkDown() {
    this.device = null
  }

  /** A message speech-service mirrored (or the session_review it sent). */
  mirror(m: Record<string, unknown> & { session_id: string }) {
    if (NOT_MIRRORED.has(String(m.type))) return
    const mirror = this.mirrors.get(m.session_id)
    if (!mirror) return // not a session we started
    // The glasses' report on a teammate note: state for the note's record, nothing for the lens mirror.
    if (m.type === 'note_state') {
      if (typeof m.note_id === 'string' && (m.state === 'delivered' || m.state === 'shown')) this.onNoteState?.(m.session_id, m.note_id, m.state, typeof m.revision === 'number' ? m.revision : undefined)
      return
    }
    if (m.type === 'note_spoken' && typeof m.note_id === 'string') this.onNoteState?.(m.session_id, m.note_id, 'spoken')
    mirror.events.push({ seq: ++mirror.seq, at: Date.now(), msg: m })
    if (m.simulated === true) mirror.simulated = true
    if (mirror.events.length > MAX_EVENTS) trim(mirror.events)
    const run = this.runOf(m.session_id)
    if (!run) return
    if (run.state === 'starting') this.toLive(run)
    if (m.type === 'session_review') this.toEnded(run)
  }

  // ── what the phone asks ───────────────────────────────────────────────────
  start(talkId: string): { session_id: string } {
    const { store, link, log } = this.opts
    if (link.state !== 'connected') throw new GlassesFail(503, 'Cue server unreachable', 'offline')
    if (!this.device?.connected) throw new GlassesFail(409, 'Glasses not connected', 'no_glasses')
    // The glasses say live: busy, unless that is a pitch of ours we already know is over (a stale status).
    const over = this.device.session_id ? this.runOf(this.device.session_id)?.state : undefined
    if (this.device.phase === 'live' && this.device.session_id && this.stillRunning(this.device.session_id)) {
      // A pitch we already ended is still running there: stop it again; a retry in a moment works.
      this.stopAgain(this.device.session_id)
      throw new GlassesFail(409, 'The glasses are still finishing the last pitch', 'busy')
    }
    if (this.active() || (this.device.phase === 'live' && over !== 'ended' && over !== 'idle')) throw new GlassesFail(409, 'A pitch is already running', 'busy')
    const sessionId = newSessionId()
    const settings = this.settingsFor(talkId).settings
    store.startSession(sessionId, talkId)
    const sent = link.sendDevice({ v: 0, type: 'device_start', msg_id: `dst-${sessionId}`, talk_id: talkId, session_id: sessionId, settings: settings as unknown as Record<string, unknown> })
    if (!sent) {
      this.dropRow(sessionId)
      throw new GlassesFail(503, 'Cue server unreachable', 'offline')
    }
    const run: Run = { talk_id: talkId, session_id: sessionId, state: 'starting', started_at: Date.now() }
    this.setRun(run)
    this.mirrorFor(sessionId, talkId)
    this.timer(sessionId, this.opts.startTimeoutMs ?? START_TIMEOUT_MS, () => {
      if (run.state !== 'starting') return
      // Late glasses must not run a pitch nobody can see: tell them to stop, if they ever got it.
      link.sendDevice({ v: 0, type: 'device_end', msg_id: `den-${sessionId}-t`, session_id: sessionId })
      this.markStopped(sessionId)
      this.fail(run, NOT_STARTED)
    })
    log(`[glasses] start ${sessionId} for ${talkId}`)
    return { session_id: sessionId }
  }

  end(talkId: string): { session_id: string } {
    const run = this.runs.get(talkId)
    if (!run || !(run.state === 'starting' || run.state === 'live' || run.state === 'ending')) throw new GlassesFail(409, 'No pitch is running', 'not_running')
    if (run.state === 'ending') return { session_id: run.session_id } // a second press, or a second phone
    if (!this.opts.link.sendDevice({ v: 0, type: 'device_end', msg_id: `den-${run.session_id}`, session_id: run.session_id })) throw new GlassesFail(503, 'Cue server unreachable', 'offline')
    run.state = 'ending'
    this.lastTalk = talkId
    this.markStopped(run.session_id)
    this.timer(run.session_id, this.opts.endTimeoutMs ?? END_TIMEOUT_MS, () => {
      if (run.state !== 'ending') return
      run.error = 'The pitch ended, but no review came back.'
      this.toEnded(run)
      this.fetchReview(run) // the first device_end may have been lost with the link
    })
    this.opts.log(`[glasses] end ${run.session_id}`)
    return { session_id: run.session_id }
  }

  lens(talkId: string, action: LensActionName) {
    const run = this.runs.get(talkId)
    if (!run || !(run.state === 'starting' || run.state === 'live')) throw new GlassesFail(409, 'No pitch is running', 'not_running')
    const msg = { v: 0, type: 'lens_action', msg_id: `la-${run.session_id}-${++this.n}`, session_id: run.session_id, action }
    if (!this.opts.link.sendDevice(msg)) throw new GlassesFail(503, 'Cue server unreachable', 'offline')
  }

  /** Is this session a pitch on the Rokid glasses that is running now? Its notes travel through here. */
  runsSession(sessionId: string): boolean {
    const run = this.runOf(sessionId)
    return !!run && (run.state === 'starting' || run.state === 'live')
  }

  /** The Rokid pitches running now (one at most). */
  runningSessions(): string[] {
    return [...this.runs.values()].filter(r => r.state === 'starting' || r.state === 'live').map(r => r.session_id)
  }

  /** A teammate note (the contract's teammate_note or teammate_note_withdrawn) for a running Rokid pitch:
   *  to the glasses through speech-service, and into the mirror so the phone's lens shows it too. Resends
   *  go to the glasses only. False when it could not be sent. */
  sendNote(msg: Record<string, unknown> & { type: string; msg_id: string; session_id: string }, resend = false): boolean {
    if (!this.runsSession(msg.session_id)) return false
    if (!this.opts.link.sendDevice(msg)) return false
    const mirror = this.mirrors.get(msg.session_id)
    if (mirror && !resend) mirror.events.push({ seq: ++mirror.seq, at: Date.now(), msg })
    return true
  }

  /** GET /glasses: the link, the glasses, and the run that changed last (or this talk's). */
  view(talkId?: string) {
    const d = this.device
    const run = talkId ? this.runs.get(talkId) : this.lastTalk ? this.runs.get(this.lastTalk) : undefined
    return {
      link: this.opts.link.state,
      connected: this.connected,
      device: d?.connected ? d.device : null,
      seen_at: d ? new Date(d.at).toISOString() : null,
      run: run ? { talk_id: run.talk_id, session_id: run.session_id, state: run.state, started_at: new Date(run.started_at).toISOString(), ...(run.error ? { error: run.error } : {}) } : null,
    }
  }

  /** GET /talks/:id/glasses?since=N: this talk's run and the mirrored events after N. */
  talkView(talkId: string, since: number) {
    const base = this.view(talkId)
    const sessionId = base.run?.session_id ?? null
    const mirror = sessionId ? this.mirrors.get(sessionId) : undefined
    // A cursor from before our restart (or from another run) would hide everything: start over.
    const from = mirror && since > mirror.seq ? 0 : since
    const events = mirror ? mirror.events.filter(e => e.seq > from).slice(0, PAGE) : []
    return {
      ...base,
      session_id: sessionId,
      events,
      next: events.at(-1)?.seq ?? (mirror ? from : 0),
      review_ready: !!(sessionId && this.opts.store.getReview(sessionId)),
      simulated: !!mirror?.simulated,
    }
  }

  /** For /health. */
  get connected() {
    return this.opts.link.state === 'connected' && !!this.device?.connected
  }

  // ── settings, kept as JSON in the kv table ────────────────────────────────
  settingsFor(talkId: string): { settings: SubtextSettings; saved: boolean } {
    const own = this.opts.store.getKv(settingsKey(talkId))
    if (own) return { settings: normalizeSettings(parse(own)), saved: true }
    return { settings: this.defaultSettings().settings, saved: false }
  }
  saveSettings(talkId: string, input: unknown) {
    const settings = normalizeSettings(input)
    this.opts.store.setKv(settingsKey(talkId), JSON.stringify(settings))
    return { settings, saved: true }
  }
  forgetSettings(talkId: string) {
    this.opts.store.deleteKv(settingsKey(talkId))
  }
  defaultSettings(): { settings: SubtextSettings; saved: boolean } {
    const saved = this.opts.store.getKv(DEFAULT_KEY)
    return saved ? { settings: normalizeSettings(parse(saved)), saved: true } : { settings: normalizeSettings(DEFAULT_SETTINGS), saved: false }
  }
  saveDefaultSettings(input: unknown) {
    const settings = normalizeSettings(input)
    this.opts.store.setKv(DEFAULT_KEY, JSON.stringify(settings))
    return { settings, saved: true }
  }

  // ── run state ─────────────────────────────────────────────────────────────
  private active() {
    return [...this.runs.values()].some(r => r.state === 'starting' || r.state === 'live' || r.state === 'ending')
  }
  private runOf(sessionId: string) {
    const mirror = this.mirrors.get(sessionId)
    const run = mirror ? this.runs.get(mirror.talk_id) : undefined
    return run?.session_id === sessionId ? run : undefined
  }
  private setRun(run: Run) {
    this.runs.set(run.talk_id, run)
    this.lastTalk = run.talk_id
  }
  private mirrorFor(sessionId: string, talkId: string) {
    this.mirrors.set(sessionId, { talk_id: talkId, seq: 0, events: [], simulated: false })
    while (this.mirrors.size > KEEP_SESSIONS) this.mirrors.delete(this.mirrors.keys().next().value!)
  }
  /** Told to stop, yet reported live. With its review stored it is over, and the status is just stale. */
  private stillRunning(sessionId: string) {
    return this.stopped.has(sessionId) && !this.opts.store.getReview(sessionId)
  }
  private markStopped(sessionId: string) {
    this.stopped.add(sessionId)
    while (this.stopped.size > KEEP_STOPPED) this.stopped.delete(this.stopped.values().next().value!)
  }
  /** device_end again (a fresh msg_id: speech-service drops repeats). */
  private stopAgain(sessionId: string) {
    this.opts.log(`[glasses] ${sessionId} still live after End; ending it again`)
    this.opts.link.sendDevice({ v: 0, type: 'device_end', msg_id: `den-${sessionId}-${++this.n}`, session_id: sessionId })
  }
  /** Ended without a stored review: a device_end for an ended session makes speech-service send the review again. */
  private fetchReview(run: Run) {
    if (this.opts.store.getReview(run.session_id) || !this.opts.store.getSession(run.session_id)) return
    this.opts.link.sendDevice({ v: 0, type: 'device_end', msg_id: `den-${run.session_id}-r${++this.n}`, session_id: run.session_id })
  }
  private toLive(run: Run) {
    run.state = 'live'
    this.clearTimer(run.session_id)
    this.opts.log(`[glasses] ${run.session_id} live`)
  }
  private toEnded(run: Run) {
    if (run.state === 'ended' || run.state === 'idle') return
    run.state = 'ended'
    this.clearTimer(run.session_id)
    this.clearTimer(`idle:${run.session_id}`)
    this.opts.store.endSession(run.session_id)
    this.opts.log(`[glasses] ${run.session_id} ended`)
  }
  /** Back to idle: the pitch never ran, so its session row goes too. */
  private fail(run: Run, error: string) {
    run.state = 'idle'
    run.error = error
    this.clearTimer(run.session_id)
    this.mirrors.delete(run.session_id)
    this.dropRow(run.session_id)
    this.opts.log(`[glasses] ${run.session_id} didn't start: ${error}`)
  }
  private dropRow(sessionId: string) {
    this.opts.store.endSession(sessionId)
    this.opts.store.deleteSession(sessionId)
  }
  private timer(sessionId: string, ms: number, fn: () => void) {
    this.clearTimer(sessionId)
    const t = setTimeout(() => (this.timers.delete(sessionId), fn()), ms)
    t.unref?.()
    this.timers.set(sessionId, t)
  }
  private clearTimer(sessionId: string) {
    const t = this.timers.get(sessionId)
    if (t) clearTimeout(t)
    this.timers.delete(sessionId)
  }
}

/** Over the cap: drop the oldest transcript lines first (keeping the last 200), then the oldest of anything. */
function trim(events: MirroredEvent[]) {
  let extra = events.length - MAX_EVENTS
  let transcripts = events.filter(e => e.msg.type === 'transcript_update').length - KEEP_TRANSCRIPTS
  for (let i = 0; i < events.length && extra > 0 && transcripts > 0; ) {
    if (events[i].msg.type === 'transcript_update') {
      events.splice(i, 1)
      extra--
      transcripts--
    } else i++
  }
  if (extra > 0) events.splice(0, extra)
}

function parse(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}
