// Live mode: one pitch at a time on the glasses, talking to the deployed speech-service.
//
//   glasses mic ──250 ms PCM──▶ pushAudio() ──32-byte header + PCM──▶ wss://…/session
//   lens ◀── view() ◀── G2 SessionModel ◀── cue_show / pause_start / … JSON ◀──┘
//
// The rules for what the lens shows are the Even G2 app's, copied into lib/g2/ (model.ts:
// cues wait for a pause, stale guard, cooldown, …), so both glasses behave the same.
// This file only adds the connection around them, as glasses-app/src/transport/gateway-client.ts
// does on G2:
//   - standby (the phone runs the glasses, contract "Device relay"): the socket opens, says
//     device_hello (again every 30 s and after every reconnect) and the lens says "Ready · start
//     on your phone". device_start from the phone starts the pitch with its session_id and
//     settings; device_end ends it; lens_action hides or brings back the cue. Without standby the
//     pitch starts as soon as the socket opens, with LIVE.talkId (aix preview, simulator tests);
//   - session_start when the pitch starts; after a drop, reconnect with growing, randomized delays
//     and send session_start again with the same session_id and resumed: 'reconnect' (contract §G17);
//   - audio that can't be sent while the socket is down is dropped, not queued (a late cue is a
//     wrong cue), and reported with capture_gap once the socket is back. The next frame starts a
//     new segment whose sample_offset matches the time since Start, so the gap shows up as a jump;
//   - session_end on End, then the socket closes when the review arrives (or after 5 s), and
//     onDone tells the page it can go back to standby with a fresh LiveSession;
//   - rejoin (Dec 18): two quick taps are Rokid's back, which closes Subtext mid-pitch. A page that
//     closes during a phone-run pitch sends no session_end, so the server keeps the pitch waiting
//     (60 s). The reopened page says device_hello as usual and gets device_start with resume_at_ms:
//     it picks the same pitch up at that point on the audio timeline (session_start, resumed:
//     'app_restart');
//   - device_replaced: another device has the glasses' place on this token. This page stops asking
//     for it (no more device_hello, no reconnect) and the lens says so;
//   - session_clock (Dec 19): the pitch clock for the corner timer. The last one is kept with the
//     local time it arrived, and timer() ticks from it (lib/clock.ts); question_asked is the
//     controller's (Telegram), never the lens's.
// Nothing here touches wx, timers or the clock directly: the page passes them in, and the
// tests pass fakes (lib/live.test.ts).
import { SessionModel } from './g2/model.ts'
import { visibleMainCue, visibleNote } from './g2/derive.ts'
import { normalizeSettings } from './g2/settings.ts'
import type { SubtextSettings } from './g2/settings.ts'
import { AGENT_VERSION } from './config.ts'
import { encodeAudioFrame, BYTES_PER_SAMPLE, SAMPLE_RATE } from './g2/audio-frame.ts'
import type { AdhvikToAbhi } from './g2/events.ts'
import type { LensView, SteadyLine } from './view.ts'
import type { DemoPhase } from './demo.ts'
import { mergeClock, readClock, timerNow } from './clock.ts'
import type { ClockPhase, PitchClock, TimerFace } from './clock.ts'

export interface SocketHandlers {
  onOpen(): void
  onMessage(data: string | ArrayBuffer): void
  /** The socket is gone (closed by either side, or failed to open). Called once. */
  onClose(code: number | null, reason: string): void
}

export interface SocketLike {
  send(data: string | ArrayBuffer): void
  close(): void
}

/** Opens a WebSocket with these upgrade headers (the token goes in Authorization). */
export type OpenSocket = (url: string, headers: Record<string, string>, on: SocketHandlers) => SocketLike

export interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(timer: unknown): void
}

export type LensAction = 'hide' | 'show'

export interface LiveOptions {
  /** wss://<speech-service domain>, no path. */
  server: string
  token: string
  /** The talk to start at once (no standby). In standby the phone's device_start names it. */
  talkId: string
  /** Wait for the phone: device_hello, then device_start starts the pitch. */
  standby?: boolean
  /** Stable per page load, so the server sees the same glasses across pitches. */
  deviceId?: string
  agentVersion?: string
  /** Battery 0–100 for device_hello, or null when the runtime can't tell. */
  battery?: () => number | null
  /** How often device_hello is re-sent while the socket is open. */
  helloMs?: number
  openSocket: OpenSocket
  clock: Clock
  /** Called after anything that may change the lens. */
  onChange?: () => void
  log?: (line: string) => void
  sessionId?: string
  /** Reconnect delays: first, doubling up to max, each scaled by 0.5–1.0 at random. */
  retryFirstMs?: number
  retryMaxMs?: number
  random?: () => number
  /** After End, close the socket this long after session_end if no review came. */
  endGraceMs?: number
  /** The pitch started (standby: device_start arrived): start the mic. */
  onStart?: (settings: SubtextSettings | null) => void
  /** The phone pressed Hide or Show during the pitch. */
  onLensAction?: (action: LensAction) => void
  /** The pitch is over and its socket closed (review in, or the grace passed). Not after dispose. */
  onDone?: () => void
}

export type LinkPhase = 'connecting' | 'open' | 'reconnecting' | 'closed'

/** Where the page is: waiting for the phone, in a pitch, or done. */
export type LiveStage = 'standby' | DemoPhase

export const STANDBY_STATUS = 'Ready · start on your phone'
/** Another device has the glasses' place (device_replaced). */
export const REPLACED_STATUS = 'Subtext is open on another device'
/** The full-screen page (target _blank), as device_hello reports it. */
export const SCREEN = { w: 480, h: 352 }
export const HELLO_MS = 30_000

const MAX_SEEN_IDS = 500

export class LiveSession {
  sessionId: string
  talkId: string
  deviceId: string
  standby: boolean
  /** The phone's settings for this pitch (normalized), or null without standby. */
  settings: SubtextSettings | null = null
  model = new SessionModel()
  link: LinkPhase = 'closed'
  /** Frames sent, frames dropped while the socket was down, and reconnects: for the debug line. */
  sent = 0
  dropped = 0
  reconnects = 0
  reviewed = false

  socket: SocketLike | null = null
  everOpened = false
  /** The pitch has started (session_start sent once). */
  started = false
  ended = false
  done = false
  disposed = false
  /** This pitch was picked up from a page that closed (device_start with resume_at_ms). */
  rejoined = false
  /** device_replaced: another device has the glasses' place. */
  replaced = false
  /** The teammate note (id#revision) last reported as shown. */
  reportedNote = ''
  /** The steady next line from the server (next_line, settings cues.next_line 'always'). */
  line: SteadyLine | null = null
  /** The last session_clock for this pitch (lib/clock.ts), or null before the first. */
  pitchClock: PitchClock | null = null
  attempts = 0
  retryTimer: unknown = null
  endTimer: unknown = null
  helloTimer: unknown = null
  seen: string[] = []
  seenSet = new Set<string>()
  n = 0
  startedAt = 0
  /** Wall clock of End, for session_end (sent again on a socket that opens after End). */
  endedWall = 0
  // Audio timeline (contract audio-frame.ts): samples since Start, including dropped ones.
  seq = 0
  segmentId = 0
  sampleOffset = 0
  newSegment = false
  gapFromMs: number | null = null

  opts: LiveOptions

  constructor(opts: LiveOptions) {
    this.opts = opts
    this.standby = !!opts.standby
    this.talkId = opts.talkId
    this.deviceId = opts.deviceId ?? `rokid-${opts.clock.now().toString(36)}`
    // In standby the phone names the session in device_start.
    this.sessionId = opts.sessionId ?? (this.standby ? '' : `rokid-${opts.clock.now().toString(36)}`)
  }

  // ---- lifecycle -------------------------------------------------------------

  /** The cue page opened. Connects. Without standby the session itself starts when the socket
   *  first opens, so the lens says "Connecting" until then (G2's rules would say "Reconnecting"
   *  for a running session without a socket), and audio from before that moment isn't part of
   *  the session. In standby it waits for the phone's device_start. */
  start() {
    this.connect()
  }

  /** End: tell the server, show "Ended", close once the review is in. A second End does nothing.
   *  In standby before any pitch there is nothing to end: the socket just closes. */
  end() {
    if (this.ended) return
    this.ended = true
    this.clearRetry()
    this.clearHello()
    if (!this.started) {
      if (this.endTimer) this.opts.clock.clearTimeout(this.endTimer)
      this.closeSocket()
      return
    }
    const at = this.audioMs()
    this.endedWall = this.opts.clock.now()
    this.sendEnd()
    this.model.end(at)
    if (this.socket) this.endTimer = this.opts.clock.setTimeout(() => this.closeSocket(), this.opts.endGraceMs ?? 5000)
    else this.link = 'closed'
    this.changed()
    this.finishIfClosed()
  }

  /** The review came for a pitch we hadn't ended: it is over on the server. Like end(), minus
   *  session_end; the socket closes now (the review is in), so onDone follows. */
  endedByServer() {
    this.log(`[live] ${this.sessionId} was ended by the server`)
    this.ended = true
    this.clearRetry()
    this.clearHello()
    this.model.end(this.audioMs())
    this.closeSocket()
  }

  /** The page is going away: stop everything, no more callbacks. A pitch the phone started gets no
   *  session_end: Rokid closes Subtext on two quick taps, so the server keeps the pitch waiting and
   *  hands it back when Subtext is opened again (the phone's End, or a minute alone, ends it).
   *  Without standby nobody could pick it up again, so closing the page ends the pitch. */
  dispose() {
    this.disposed = true
    if (this.standby && this.started && !this.ended) this.ended = true
    if (!this.ended) this.end()
    this.clearRetry()
    this.clearHello()
    if (this.endTimer) this.opts.clock.clearTimeout(this.endTimer)
    this.closeSocket()
  }

  get phase(): DemoPhase {
    const p = this.model.state.phase
    return p === 'armed' || p === 'live' ? 'live' : p === 'ended' ? 'ended' : 'idle'
  }

  get stage(): LiveStage {
    return this.standby && !this.started && !this.ended ? 'standby' : this.phase
  }

  view(): LensView {
    const v = this.model.view()
    if (this.replaced) return { ...v, label: null, cue: null, mate: null, focus: null, status: REPLACED_STATUS }
    // Standby: the G2 rules would say "Ready"; on Rokid the phone has the Start button.
    if (this.stage === 'standby' && this.link === 'open') return { ...v, status: STANDBY_STATUS }
    return this.pitching() && this.line ? { ...v, under: this.line } : v
  }

  pitching(): boolean {
    const p = this.model.state.phase
    return p === 'armed' || p === 'live'
  }

  /** next_line: the steady line for this pitch (text null clears it). */
  onLine(m: Record<string, unknown>) {
    if (m.session_id !== this.sessionId || typeof m.line_id !== 'string') return
    const text = typeof m.text === 'string' ? m.text.trim() : ''
    const label = typeof m.label === 'string' ? m.label : ''
    this.line = text ? { id: m.line_id, label, cue: text, script: /^SCRIPT\b/.test(label) } : null
  }

  /** session_clock: keep the pitch clock (a resync, a phase change, or a reattached page). */
  onClock(m: Record<string, unknown>) {
    if (m.session_id !== this.sessionId || !this.started) return
    const c = readClock(m, this.opts.clock.now(), this.pitchClock)
    if (!c) return
    // The glasses number the audio timeline, so the server's position can only be behind ours: after
    // a reconnect its clock is from before the gap (the dropped audio still counts here), and it
    // would hold the timer back until its next resync, up to 30 s later.
    const own = this.audioMs()
    this.pitchClock = mergeClock(this.pitchClock, own > c.elapsedMs ? { ...c, elapsedMs: own } : c)
  }

  /** talk or qa, as the server last said (talk before any clock). */
  get clockPhase(): ClockPhase {
    return this.pitchClock ? this.pitchClock.phase : 'talk'
  }

  /** The corner timer now, or null: outside a pitch, before the first session_clock, or with
   *  lens.timer 'off'. Without settings (no standby) it shows time left, the default. */
  timer(now: number = this.opts.clock.now()): TimerFace | null {
    if (!this.pitching() || this.ended || this.replaced) return null
    return timerNow(this.settings ? this.settings.lens.timer : 'left', this.pitchClock, now)
  }

  /** The main cue on the lens now, for the page's auto-hide timer. */
  cueId(): string | null {
    return visibleMainCue(this.model.state)?.cue_id ?? null
  }

  /** Tell the server once when a teammate note (this revision) reaches the lens, so its sender's
   *  card can say "Shown". */
  reportNote() {
    const n = visibleNote(this.model.state)
    const key = n ? `${n.note_id}#${n.revision}` : ''
    if (key === this.reportedNote) return
    this.reportedNote = key
    if (n) this.sendJson({ type: 'note_state', session_id: this.sessionId, note_id: n.note_id, revision: n.revision, state: 'shown' })
  }

  /** Changes when a different cue or teammate note takes the lens: the page then shows
   *  every line again (a new cue on G2 always shows, even after a tap hid the last one). */
  contentKey(): string {
    const line = this.pitching() && this.line ? this.line.id : ''
    return `${visibleMainCue(this.model.state)?.cue_id ?? ''}|${visibleNote(this.model.state)?.note_id ?? ''}|${line}`
  }

  /** Position on the audio timeline, in ms since Start. */
  audioMs(): number {
    return Math.round((this.sampleOffset * 1000) / SAMPLE_RATE)
  }

  // ---- audio -----------------------------------------------------------------

  /** One chunk from the recorder: 16 kHz mono s16le PCM. Returns false if it was dropped. */
  pushAudio(pcm: ArrayBuffer): boolean {
    if (this.ended) return false
    let bytes = new Uint8Array(pcm)
    if (bytes.length % BYTES_PER_SAMPLE) bytes = bytes.subarray(0, bytes.length - 1)
    const samples = bytes.length / BYTES_PER_SAMPLE
    if (!samples) return false
    if (!this.started) return false
    if (this.link !== 'open' || !this.socket) {
      if (this.gapFromMs === null) this.gapFromMs = this.audioMs()
      this.newSegment = true
      this.sampleOffset += samples
      this.dropped += 1
      return false
    }
    if (this.newSegment) {
      this.segmentId += 1
      this.newSegment = false
    }
    const frame = encodeAudioFrame(
      { source: 'glasses', speakerRole: 'unknown', direction: null, segmentId: this.segmentId, seq: this.seq, sampleOffset: this.sampleOffset, capturedMs: this.opts.clock.now() - this.startedAt },
      bytes,
    )
    this.seq += 1
    this.sampleOffset += samples
    this.sent += 1
    this.socket.send(frame.buffer as ArrayBuffer)
    return true
  }

  /** The recorder started, stopped or failed. "Mic disconnected" outranks every other status. */
  setMic(ok: boolean, reason = '') {
    if (!this.started) return
    const was = this.model.state.capture
    this.model.setCapture(ok ? 'ok' : 'mic_disconnected')
    if ((was === 'ok') !== ok || reason) {
      this.sendJson({ type: 'capture_status', session_id: this.sessionId, state: ok ? (was === 'ok' ? 'ok' : 'resumed') : 'broken', at_ms: this.audioMs(), ...(reason ? { reason } : {}) })
    }
    this.changed()
  }

  // ---- socket ----------------------------------------------------------------

  connect() {
    if (this.disposed || this.ended) return
    this.link = this.everOpened ? 'reconnecting' : 'connecting'
    this.model.setLink('connecting')
    const url = `${this.opts.server.replace(/\/+$/, '')}/session`
    let mine: SocketLike | null = null
    let done = false
    const isCurrent = () => !done && this.socket === mine
    mine = this.opts.openSocket(url, { Authorization: `Bearer ${this.opts.token}` }, {
      onOpen: () => {
        if (!isCurrent()) return
        const reopened = this.everOpened
        if (reopened) this.reconnects += 1
        this.everOpened = true
        this.attempts = 0
        this.link = 'open'
        this.model.setLink('open')
        this.log(`[live] socket open${reopened ? ' (resumed)' : ''}`)
        // The server learns this socket is the glasses before anything about the pitch.
        if (this.standby && !this.ended) {
          this.sendHello()
          this.scheduleHello()
        }
        if (this.started) {
          this.sendStart(true)
          // End came while this socket was still connecting, so session_end never left: send it
          // now, or the server would keep the pitch live until its reconnect wait runs out.
          if (this.ended) this.sendEnd()
        } else if (!this.standby && !this.ended) this.begin()
        this.changed()
      },
      onMessage: data => {
        if (!isCurrent() || typeof data !== 'string') return
        let m: AdhvikToAbhi
        try {
          m = JSON.parse(data)
        } catch {
          return this.log('[live] unreadable message')
        }
        if (!m || typeof m !== 'object' || typeof m.type !== 'string') return
        if (this.device(m as unknown as Record<string, unknown>)) return
        if (m.msg_id) {
          if (this.seenSet.has(m.msg_id)) return
          this.seen.push(m.msg_id)
          this.seenSet.add(m.msg_id)
          if (this.seen.length > MAX_SEEN_IDS) this.seenSet.delete(this.seen.shift()!)
        }
        // Teammate notes (from notes-service, through the server) go in by their own doors, as in the
        // Even app; everything else is the server's.
        const any = m as unknown as Record<string, unknown>
        if (any.type === 'teammate_note') {
          this.model.receiveNote(any as never, this.opts.clock.now())
          // Held for the next pause. Said every time: the sender's side resends until it hears this.
          this.sendJson({ type: 'note_state', session_id: this.sessionId, note_id: any.note_id, revision: any.revision, state: 'delivered' })
        }
        else if (any.type === 'teammate_note_withdrawn' && typeof any.note_id === 'string') this.model.withdrawNote(any.note_id, this.opts.clock.now())
        else if (any.type === 'next_line') this.onLine(any)
        else if (any.type === 'session_clock') this.onClock(any)
        // For the controller (Telegram); a copy that reaches the glasses changes nothing.
        else if (any.type === 'question_asked') return
        else this.model.receive(m, this.opts.clock.now(), this.audioMs())
        this.reportNote()
        if (m.type === 'session_review') {
          this.reviewed = true
          if (this.ended) this.closeSocket()
          // The server ended this pitch without us: the phone's End while our socket was down (the
          // review comes back when we reattach), or its idle / length limit. Finish it here too, with
          // no session_end, so the page goes back to standby instead of a pitch nobody can end.
          else if (this.started && m.session_id === this.sessionId) this.endedByServer()
        }
        this.changed()
        this.finishIfClosed()
      },
      onClose: (code, reason) => {
        if (done) return
        done = true
        if (this.socket !== mine) return
        this.socket = null
        this.log(`[live] socket closed${code ? ` ${code}` : ''}${reason ? ` (${reason})` : ''}`)
        this.clearHello()
        if (this.ended || this.disposed) {
          this.link = 'closed'
          this.model.setLink('closed')
        } else {
          this.link = 'reconnecting'
          this.model.setLink('closed')
          this.scheduleReconnect()
        }
        this.changed()
        this.finishIfClosed()
      },
    })
    this.socket = mine
  }

  /** The pitch starts now: on the first open without standby, or on device_start. `resumeAtMs`:
   *  the pitch is already that far in (rejoin), so the audio timeline carries on from there. */
  begin(resumeAtMs = 0) {
    this.started = true
    this.rejoined = resumeAtMs > 0
    this.startedAt = this.opts.clock.now() - resumeAtMs
    this.sampleOffset = Math.round((resumeAtMs * SAMPLE_RATE) / 1000)
    this.model.start(this.sessionId)
    this.sendStart(this.rejoined ? 'app_restart' : false)
    this.opts.onStart?.(this.settings)
  }

  sendStart(resumed: boolean | 'app_restart') {
    this.sendJson({
      type: 'session_start',
      talk_id: this.talkId,
      session_id: this.sessionId,
      started_wall: new Date(this.startedAt).toISOString(),
      audio: { encoding: 's16le', sample_rate: 16000, channels: 1 },
      mic_source: 'glasses',
      ...(this.settings ? { settings: this.settings } : {}),
      ...(resumed ? { resumed: resumed === true ? 'reconnect' : resumed } : {}),
    })
    if (resumed === true && this.gapFromMs !== null) {
      this.sendJson({ type: 'capture_gap', session_id: this.sessionId, from_ms: this.gapFromMs, to_ms: this.audioMs(), reason: 'network' })
      this.gapFromMs = null
    }
  }

  sendEnd() {
    this.sendJson({ type: 'session_end', session_id: this.sessionId, ended_wall: new Date(this.endedWall).toISOString(), at_ms: this.audioMs() })
  }

  sendHello() {
    const battery = this.opts.battery ? this.opts.battery() : null
    this.sendJson({
      type: 'device_hello',
      device_id: this.deviceId,
      agent_version: this.opts.agentVersion ?? AGENT_VERSION,
      settings_support: true,
      ...(typeof battery === 'number' && isFinite(battery) ? { battery: Math.max(0, Math.min(100, Math.round(battery))) } : {}),
      screen: SCREEN,
      // The server tells a page that is running a pitch from one that was just reopened by this.
      ...(this.started && !this.ended ? { session_id: this.sessionId } : {}),
    })
  }

  scheduleHello() {
    this.clearHello()
    this.helloTimer = this.opts.clock.setTimeout(() => {
      this.helloTimer = null
      if (this.link !== 'open' || this.ended || this.disposed) return
      this.sendHello()
      this.scheduleHello()
    }, this.opts.helloMs ?? HELLO_MS)
  }

  clearHello() {
    if (this.helloTimer) this.opts.clock.clearTimeout(this.helloTimer)
    this.helloTimer = null
  }

  /** device_start / device_end / lens_action from the phone (through speech-service). Returns
   *  true when the message was one of them. */
  device(m: Record<string, unknown>): boolean {
    const sid = typeof m.session_id === 'string' ? m.session_id : ''
    if (m.type === 'device_start') {
      if (!this.standby || !sid || typeof m.talk_id !== 'string') return true
      // A repeated device_start (same session) or a second one mid-pitch: the first one wins.
      if (this.started || this.ended) {
        this.log(`[live] device_start ${sid} ignored: ${sid === this.sessionId ? 'already started' : 'a pitch is running'}`)
        return true
      }
      this.sessionId = sid
      this.talkId = m.talk_id
      this.settings = normalizeSettings(m.settings)
      const link = this.model.state.link
      this.model = new SessionModel({ cooldownMs: this.settings.cues.repeat_cooldown_s * 1000 })
      this.model.setLink(link)
      this.line = null
      this.pitchClock = null
      const resumeAt = typeof m.resume_at_ms === 'number' && isFinite(m.resume_at_ms) && m.resume_at_ms > 0 ? m.resume_at_ms : 0
      this.log(`[live] device_start ${sid} (talk ${m.talk_id})${resumeAt ? `, rejoining at ${Math.round(resumeAt / 1000)} s` : ''}`)
      this.begin(resumeAt)
      this.changed()
      return true
    }
    if (m.type === 'device_replaced') {
      this.log(`[live] another device has the glasses' place (${String(m.reason)})`)
      this.replaced = true
      // Not end(): a pitch that moved to the other device is not this page's to end.
      this.ended = true
      this.clearRetry()
      this.clearHello()
      if (this.endTimer) this.opts.clock.clearTimeout(this.endTimer)
      this.closeSocket()
      return true
    }
    if (m.type === 'device_end') {
      if (this.started && sid === this.sessionId) this.end()
      return true
    }
    if (m.type === 'lens_action') {
      const action = m.action
      if (this.started && !this.ended && sid === this.sessionId && (action === 'hide' || action === 'show')) this.opts.onLensAction?.(action)
      return true
    }
    // device_status and controller_hello are for controllers, never the glasses.
    return m.type === 'device_status' || m.type === 'controller_hello' || m.type === 'device_hello'
  }

  /** After End, once the socket is gone: the page may go back to standby. */
  finishIfClosed() {
    // Replaced: the page stays as it is, or a fresh standby would take the place straight back.
    if (!this.ended || !this.started || this.done || this.disposed || this.socket || this.replaced) return
    this.done = true
    if (this.endTimer) this.opts.clock.clearTimeout(this.endTimer)
    this.endTimer = null
    this.opts.onDone?.()
  }

  scheduleReconnect() {
    if (this.retryTimer || this.disposed || this.ended) return
    const first = this.opts.retryFirstMs ?? 1000
    const max = this.opts.retryMaxMs ?? 15_000
    const base = Math.min(max, first * 2 ** this.attempts)
    const delay = Math.round(base * (0.5 + 0.5 * (this.opts.random ?? Math.random)()))
    this.attempts += 1
    this.log(`[live] reconnecting in ${delay} ms (attempt ${this.attempts})`)
    this.retryTimer = this.opts.clock.setTimeout(() => {
      this.retryTimer = null
      this.connect()
    }, delay)
  }

  clearRetry() {
    if (this.retryTimer) this.opts.clock.clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  closeSocket() {
    const s = this.socket
    this.socket = null
    this.link = 'closed'
    this.model.setLink('closed')
    if (s) {
      try {
        s.close()
      } catch {
        // already gone
      }
    }
    if (!this.disposed) this.changed()
    this.finishIfClosed()
  }

  sendJson(body: Record<string, unknown>) {
    if (!this.socket || this.link !== 'open') return
    this.n += 1
    this.socket.send(JSON.stringify({ v: 0, msg_id: `${this.sessionId || this.deviceId}-${this.n}`, ...body }))
  }

  changed() {
    if (!this.disposed) this.opts.onChange?.()
  }

  log(line: string) {
    this.opts.log?.(line)
  }
}
