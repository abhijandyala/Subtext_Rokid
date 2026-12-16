// Step 6 self-test: what we can only learn on the real glasses, checked by the agent itself and
// shown on the lens, so testing on arrival takes minutes (docs/rokid/step6-selftest.md).
//
//   NET   the route: navigator.connection.transport ('proxy' = through the phone, Wi-Fi off)
//   SOCK  wss to speech-service: does the native socket send the Authorization header? Does it
//         stay open past the server's 30 s ping rounds (it must answer pings) while carrying a
//         pitch's worth of audio (32 KB/s)? The socket never sends session_start, so the server
//         starts no transcription and the test costs nothing.
//   MIC   getRecorderManager PCM: frame size (8,000 bytes), frame interval (250 ms), byte order
//         (16-bit little-endian), and a live level, to check a voice from across the room.
//   KEYS  which event.code each temple gesture sends, and that preventDefault keeps the page open.
//   WAKE  whether onVoiceWakeup fires for "Hi Rokid" (blocked with preventDefault).
//   BATT  the level at the start and now, over a 3-minute run with the mic streaming.
//
// Everything here is plain logic with injected I/O; pages/selftest/index.ink wires it to wx.
// Ink limits apply (lib/ink-syntax.test.ts): no member modifiers, no optional parameters.
import type { Clock, OpenSocket, SocketLike } from './live.ts'

export const FRAME_BYTES = 8000
export const FRAME_MS = 250
/** How long the socket is held open: six of the server's 30 s ping rounds, and a 3-minute pitch. */
export const HOLD_MS = 180000
/** Frames the mic needs before it gets a verdict (2 s). */
export const MIC_MIN_FRAMES = 8
/** No frame this long after the recorder starts: the mic isn't delivering. */
export const MIC_NO_FRAMES_MS = 3000
const NO_FRAMES = 'no audio frames in 3 s (mic blocked or busy?)'

export type CheckState = 'waiting' | 'running' | 'pass' | 'warn' | 'fail'

export const MARK: Record<CheckState, string> = { waiting: '·', running: '…', pass: 'OK', warn: '!!', fail: 'NO' }

// ---- MIC -------------------------------------------------------------------------------------

export interface PcmStats {
  bytes: number
  samples: number
  /** RMS read as 16-bit little-endian, 0..1. */
  rmsLE: number
  /** The same bytes read as big-endian. Far larger than rmsLE when the data really is LE. */
  rmsBE: number
  peak: number
  /** Mean step between neighbouring samples over mean size, read each way. Real audio changes
   *  gradually (well under 1); bytes read the wrong way round look like noise (about 1.4). */
  roughLE: number
  roughBE: number
}

/** Level statistics of one PCM chunk, read both ways round. */
export function pcmStats(buf: ArrayBuffer): PcmStats {
  const bytes = buf.byteLength
  const v = new DataView(buf)
  const n = Math.floor(bytes / 2)
  let le = 0
  let be = 0
  let peak = 0
  let absLE = 0
  let absBE = 0
  let stepLE = 0
  let stepBE = 0
  let prevA = 0
  let prevB = 0
  for (let i = 0; i < n; i++) {
    const a = v.getInt16(i * 2, true)
    const b = v.getInt16(i * 2, false)
    le += a * a
    be += b * b
    absLE += Math.abs(a)
    absBE += Math.abs(b)
    if (i) {
      stepLE += Math.abs(a - prevA)
      stepBE += Math.abs(b - prevB)
    }
    prevA = a
    prevB = b
    const p = Math.abs(a)
    if (p > peak) peak = p
  }
  return {
    bytes,
    samples: n,
    rmsLE: n ? Math.sqrt(le / n) / 32768 : 0,
    rmsBE: n ? Math.sqrt(be / n) / 32768 : 0,
    peak: peak / 32768,
    roughLE: absLE ? stepLE / absLE : 0,
    roughBE: absBE ? stepBE / absBE : 0,
  }
}

/** Which way round one chunk reads as audio: the reading that's far quieter (quiet room: the
 *  wrong one turns the noisy low byte into the high byte), else the smoother one (loud speech). */
export function chunkOrder(s: PcmStats): 'LE' | 'BE' | 'silent' {
  if (s.rmsLE < 1e-5 && s.rmsBE < 1e-5) return 'silent'
  if (s.rmsLE * 4 < s.rmsBE) return 'LE'
  if (s.rmsBE * 4 < s.rmsLE) return 'BE'
  return s.roughLE <= s.roughBE ? 'LE' : 'BE'
}

/** dB below full scale, floored at -90. */
export function dbfs(rms: number): number {
  return rms > 0 ? Math.max(-90, Math.round(20 * Math.log10(rms))) : -90
}

/** A level meter from -60 dB (empty) to 0 dB (full). */
export function levelBar(rms: number, width: number): string {
  const filled = Math.max(0, Math.min(width, Math.round(((dbfs(rms) + 60) / 60) * width)))
  return '|'.repeat(filled) + '.'.repeat(width - filled)
}

export class MicCheck {
  frames = 0
  sizes: Record<string, number> = {}
  firstAt: number | null = null
  lastAt: number | null = null
  /** Frames that read as little-endian, as big-endian, and silent ones. */
  votesLE = 0
  votesBE = 0
  silent = 0
  /** The latest frame's level, for the meter. */
  level = 0
  loudest = 0
  startedAt: number | null = null
  /** Set when the page stops the recorder, so the end of the frames isn't a stall. */
  stopped = false
  /** Frames had been arriving, then none for MIC_NO_FRAMES_MS. */
  stalledFor = 0
  failure = ''

  start(now: number) {
    this.startedAt = now
  }

  /** Starts over after a failure with no frames (e.g. the recorder was refused in the chat card,
   *  and the page has just gone full screen). True if it reset. */
  retry(now: number): boolean {
    if (this.frames || !this.failure) return false
    this.failure = ''
    this.startedAt = now
    return true
  }

  /** Call now and then: fails the check when the recorder never delivers a frame, and notes
   *  when frames stop coming mid-run. */
  watch(now: number) {
    if (this.startedAt !== null && !this.frames && !this.failure && now - this.startedAt >= MIC_NO_FRAMES_MS) this.failure = NO_FRAMES
    this.stalledFor = !this.stopped && this.lastAt !== null && now - this.lastAt >= MIC_NO_FRAMES_MS ? now - this.lastAt : 0
  }

  stop() {
    this.stopped = true
    this.stalledFor = 0
  }

  fail(reason: string) {
    this.failure = reason || 'failed'
  }

  frame(buf: ArrayBuffer, now: number) {
    const s = pcmStats(buf)
    if (this.failure === NO_FRAMES) this.failure = ''
    this.stalledFor = 0
    this.frames += 1
    this.sizes[String(s.bytes)] = (this.sizes[String(s.bytes)] || 0) + 1
    if (this.firstAt === null) this.firstAt = now
    this.lastAt = now
    const order = chunkOrder(s)
    if (order === 'LE') this.votesLE += 1
    else if (order === 'BE') this.votesBE += 1
    else this.silent += 1
    this.level = s.rmsLE
    if (s.rmsLE > this.loudest) this.loudest = s.rmsLE
  }

  /** Average time between frames, from the first to the last. */
  intervalMs(): number | null {
    if (this.frames < 2 || this.firstAt === null || this.lastAt === null) return null
    return Math.round((this.lastAt - this.firstAt) / (this.frames - 1))
  }

  /** Frames of another size than the usual one. One is allowed: a last, partial frame. */
  oddFrames(): number {
    return this.frames - (this.sizes[String(this.usualSize())] || 0)
  }

  /** The frame size seen most often. */
  usualSize(): number {
    let best = 0
    let count = -1
    for (const k of Object.keys(this.sizes)) if (this.sizes[k] > count) (best = Number(k)), (count = this.sizes[k])
    return best
  }

  /** 16-bit little-endian when at least 9 in 10 sounding frames read that way. */
  byteOrder(): 'LE' | 'not LE' | 'unclear' | 'silent' {
    const sounding = this.votesLE + this.votesBE
    if (!sounding) return 'silent'
    if (this.votesLE >= sounding * 0.9) return 'LE'
    if (this.votesBE >= sounding * 0.9) return 'not LE'
    return 'unclear'
  }

  state(): CheckState {
    if (this.failure) return 'fail'
    if (this.startedAt === null && !this.frames) return 'waiting'
    if (this.frames < MIC_MIN_FRAMES) return 'running'
    const size = this.usualSize()
    const gap = this.intervalMs() || 0
    if (size % 2 !== 0 || this.byteOrder() === 'not LE') return 'fail'
    if (size !== FRAME_BYTES || this.oddFrames() > 1 || this.stalledFor || gap < FRAME_MS * 0.8 || gap > FRAME_MS * 1.25 || this.byteOrder() !== 'LE') return 'warn'
    return 'pass'
  }

  line(): string {
    const st = this.state()
    if (st === 'fail' && this.failure) return `MIC  ${MARK.fail} ${this.failure}`
    if (st === 'waiting') return `MIC  ${MARK.waiting} starting`
    if (!this.frames) return `MIC  ${MARK.running} waiting for the first frame`
    const odd = this.oddFrames()
    const size = odd > 1 ? `${this.usualSize()} B (+${odd} other)` : `${this.usualSize()} B`
    const gap = this.intervalMs()
    if (this.stalledFor) return `MIC  ${MARK[st]} ${size} · frames stopped ${Math.round(this.stalledFor / 1000)} s ago`
    return `MIC  ${MARK[st]} ${size} · ${gap === null ? '–' : gap} ms · ${this.byteOrder()} · ${levelBar(this.level, 10)} ${dbfs(this.level)} dB`
  }

  report() {
    return { frames: this.frames, sizes: this.sizes, interval_ms: this.intervalMs(), byte_order: this.byteOrder(), votes: { le: this.votesLE, be: this.votesBE, silent: this.silent }, loudest_db: dbfs(this.loudest), failure: this.failure || null }
  }
}

// ---- SOCK ------------------------------------------------------------------------------------

export interface SocketCheckOptions {
  /** wss://<speech-service domain>, no path. Empty: the check is skipped. */
  server: string
  token: string
  /** A socket that sends the given headers as they are, with no fallback of its own. */
  openRaw: OpenSocket
  clock: Clock
  holdMs: number
  onChange: () => void
}

export type SocketStage = 'off' | 'header' | 'query' | 'holding' | 'held' | 'dropped' | 'failed'

/** Opens the socket with the token in the Authorization header. If that never opens, tries
 *  ?token= to tell "the runtime doesn't send headers" from "no network". Once open, holds it for
 *  holdMs while audio goes up, and reports whether it stayed open. */
export class SocketCheck {
  opts: SocketCheckOptions
  stage: SocketStage = 'off'
  /** 'header' or 'query': how the token got through. */
  via = ''
  headerError = ''
  error = ''
  startedAt = 0
  openedAt: number | null = null
  connectMs: number | null = null
  closedAt: number | null = null
  sentFrames = 0
  sentBytes = 0
  sendErrors = 0
  notes = 0
  messages = 0
  sock: SocketLike | null = null
  holdTimer: unknown = null

  constructor(opts: SocketCheckOptions) {
    this.opts = opts
  }

  start() {
    if (!this.opts.server || !this.opts.token) return
    this.attempt('header')
  }

  url(): string {
    return `${this.opts.server.replace(/\/+$/, '')}/session`
  }

  attempt(how: 'header' | 'query') {
    const c = this.opts.clock
    this.stage = how
    this.startedAt = c.now()
    const url = how === 'header' ? this.url() : this.url() + '?token=' + encodeURIComponent(this.opts.token)
    const headers: Record<string, string> = how === 'header' ? { Authorization: `Bearer ${this.opts.token}` } : {}
    let mine: SocketLike | null = null
    mine = this.opts.openRaw(url, headers, {
      onOpen: () => {
        if (this.sock !== mine) return
        this.via = how
        this.openedAt = c.now()
        this.connectMs = this.openedAt - this.startedAt
        this.stage = 'holding'
        this.holdTimer = c.setTimeout(() => this.finish(), this.opts.holdMs)
        this.opts.onChange()
      },
      onMessage: () => {
        this.messages += 1
      },
      onClose: (code: number | null, reason: string) => {
        if (this.sock !== mine) return
        this.sock = null
        const why = `${code === null ? '' : code + ' '}${reason || 'closed'}`.trim()
        if (this.stage === 'header') {
          this.headerError = why
          this.attempt('query')
        } else if (this.stage === 'query') {
          this.stage = 'failed'
          this.error = why
        } else if (this.stage === 'holding') {
          if (this.holdTimer) c.clearTimeout(this.holdTimer)
          this.stage = 'dropped'
          this.closedAt = c.now()
          this.error = why
        }
        this.opts.onChange()
      },
    })
    this.sock = mine
    this.opts.onChange()
  }

  /** Sends a short note up while the socket is held. The server has no such message, so its log
   *  says `[ws] rejected: unknown type "<note>"`, and `railway logs` is how we read it back:
   *  the key probe uses it so nobody has to read the lens aloud. */
  sendNote(note: string) {
    if (this.stage !== 'holding' || !this.sock) return
    try {
      this.sock.send(JSON.stringify({ v: 0, msg_id: `note-${(this.notes += 1)}`, type: note }))
    } catch (e) {
      this.sendErrors += 1
      this.error = String(e)
    }
  }

  /** Sends a mic frame up while the socket is held (the server ignores audio outside a session). */
  sendAudio(buf: ArrayBuffer) {
    if (this.stage !== 'holding' || !this.sock) return
    try {
      this.sock.send(buf)
      this.sentFrames += 1
      this.sentBytes += buf.byteLength
    } catch (e) {
      this.sendErrors += 1
      this.error = String(e)
    }
  }

  finish() {
    if (this.stage !== 'holding') return
    this.stage = 'held'
    this.closedAt = this.opts.clock.now()
    const s = this.sock
    this.sock = null
    if (s) s.close()
    this.opts.onChange()
  }

  stop() {
    if (this.holdTimer) this.opts.clock.clearTimeout(this.holdTimer)
    const s = this.sock
    this.sock = null
    if (s) s.close()
  }

  /** Seconds the socket has been (or was) open. */
  openSeconds(now: number): number {
    if (this.openedAt === null) return 0
    return Math.floor(((this.closedAt === null ? now : this.closedAt) - this.openedAt) / 1000)
  }

  state(): CheckState {
    if (this.stage === 'off') return this.opts.server ? 'waiting' : 'warn'
    if (this.stage === 'held') return this.via === 'header' && !this.sendErrors ? 'pass' : 'warn'
    if (this.stage === 'dropped' || this.stage === 'failed') return 'fail'
    return 'running'
  }

  line(now: number): string {
    const st = this.state()
    if (!this.opts.server || !this.opts.token) return `SOCK ${MARK.warn} no server: build with npm run live -- --selftest`
    const via = this.via === 'header' ? 'header' : this.via === 'query' ? '?token (no header)' : ''
    const kb = Math.round(this.sentBytes / 1024)
    const hold = `${this.openSeconds(now)}/${Math.round(this.opts.holdMs / 1000)} s`
    if (this.stage === 'header') return `SOCK ${MARK.running} connecting with the header`
    if (this.stage === 'query') return `SOCK ${MARK.running} header failed (${this.headerError}); trying ?token=`
    if (this.stage === 'failed') return `SOCK ${MARK.fail} no connection: ${this.error}`
    if (this.stage === 'dropped') return `SOCK ${MARK.fail} ${via} · dropped after ${hold}: ${this.error}`
    return `SOCK ${MARK[st]} ${via} ${this.connectMs} ms · open ${hold} · ${kb} KB up${this.sendErrors ? ` · ${this.sendErrors} send errors` : ''}`
  }

  report(now: number) {
    return {
      stage: this.stage,
      via: this.via || null,
      header_error: this.headerError || null,
      connect_ms: this.connectMs,
      open_s: this.openSeconds(now),
      sent_frames: this.sentFrames,
      sent_kb: Math.round(this.sentBytes / 1024),
      send_errors: this.sendErrors,
      messages: this.messages,
      error: this.error || null,
    }
  }
}

// ---- KEYS and WAKE ---------------------------------------------------------------------------

/** How many key events the probe holds on to Rokid for (preventDefault): enough for a tap, a
 *  double tap and two swipes with their extra GlobalHooks. After that keys go through, so a
 *  double tap can close the page again. */
export const KEY_PROBE_EVENTS = 16
const KEY_SHORT: Record<string, string> = { Enter: 'Ent', GlobalHook: 'Hook', Backspace: 'Back', ArrowUp: 'Up', ArrowDown: 'Dn', ArrowLeft: 'Lt', ArrowRight: 'Rt' }

/** A probe, not a quiz: the first device run showed one tap sends GlobalHook then Enter, a
 *  double tap closed the page and swipes sent nothing to onKeyUp. So it records every key
 *  event in both phases (d = onKeyDown, u = onKeyUp) and shows the latest on the lens. */
export class KeyCheck {
  /** Every key event, oldest first: 'd Enter', 'u GlobalHook'. */
  log: string[] = []
  wake = ''

  /** Records one event. True while the probe still holds keys, so the page prevents Rokid's default. */
  key(code: string, phase: 'down' | 'up' = 'up'): boolean {
    this.log.push(`${phase === 'down' ? 'd' : 'u'} ${code}`)
    return this.log.length <= KEY_PROBE_EVENTS
  }

  /** onKeyUp codes seen, in order. */
  ups(): string[] {
    return this.log.filter(e => e.startsWith('u ')).map(e => e.slice(2))
  }

  /** The probe never holds up the summary. */
  done(): boolean {
    return true
  }

  /** OK once a tap (Enter), a back (Backspace) and a swipe (an arrow) have all reached the page. */
  state(): CheckState {
    if (!this.log.length) return 'waiting'
    const codes = this.log.map(e => e.slice(2))
    const ok = codes.includes('Enter') && codes.includes('Backspace') && codes.some(c => /^Arrow/.test(c))
    return ok ? 'pass' : 'running'
  }

  line(): string {
    if (!this.log.length) return `KEYS ${MARK.waiting} tap, double tap, swipe fwd, swipe back`
    const last = this.log.slice(-6).map(e => `${e[0]}${KEY_SHORT[e.slice(2)] || e.slice(2)}`).join(' ')
    return `KEYS ${MARK[this.state()]} ${this.log.length}: ${last}`
  }

  wakeLine(): string {
    return this.wake ? `WAKE ${MARK.pass} seen "${this.wake}", blocked` : `WAKE ${MARK.waiting} say "Hi Rokid": the assistant should stay away`
  }
}

// ---- NET and BATT ----------------------------------------------------------------------------

export interface NetInfo {
  online: boolean | null
  transport: string
  type: string
}

/** navigator.onLine and navigator.connection, when the runtime has them. */
export function readNet(nav: any): NetInfo {
  const c = nav && nav.connection ? nav.connection : null
  return {
    online: nav && typeof nav.onLine === 'boolean' ? nav.onLine : null,
    transport: c && c.transport ? String(c.transport) : '',
    type: c && c.type ? String(c.type) : '',
  }
}

export function netLine(n: NetInfo): string {
  const route = n.transport === 'proxy' ? 'proxy (through the phone)' : n.transport === 'direct' ? 'direct (own Wi-Fi)' : n.transport || 'route n/a'
  // 'offline' is only a warning: the socket line says whether the network really works.
  const st: CheckState = n.transport && n.online !== false ? 'pass' : 'warn'
  return `NET  ${MARK[st]} ${route}${n.type ? ` · ${n.type}` : ''}${n.online === null ? '' : n.online ? ' · online' : ' · offline'}`
}

export interface Battery {
  level: number
  charging: boolean
}

export function battLine(start: Battery | null, now: Battery | null, elapsedMs: number): string {
  if (!now) return `BATT ${MARK.warn} n/a on this runtime`
  const pct = (b: Battery) => Math.round(b.level * 100)
  const mins = (elapsedMs / 60000).toFixed(1)
  const drop = start ? ` · ${pct(start) - pct(now)} pts in ${mins} min` : ''
  return `BATT ${MARK.pass} ${pct(now)} %${now.charging ? ' charging' : ''}${drop}`
}

// ---- The whole run ---------------------------------------------------------------------------

/** The run's verdict line: done once the socket hold is over and every prompt is answered. */
export function summaryLine(sock: SocketCheck, mic: MicCheck, keys: KeyCheck, now: number, startedAt: number): string {
  const states = [sock.state(), mic.state(), keys.state()]
  const finished = (sock.stage === 'held' || sock.stage === 'dropped' || sock.stage === 'failed' || !sock.opts.server) && mic.state() !== 'running'
  const secs = Math.floor((now - startedAt) / 1000)
  if (!finished) return `SELF-TEST · ${secs} s · ${keys.log.length ? 'hold on' : 'try the strip'}`
  const bad = states.filter(s => s === 'fail').length
  const warn = states.filter(s => s === 'warn').length
  return `SELF-TEST DONE · ${bad ? `${bad} failed` : warn ? `${warn} to check` : 'all OK'} · double tap closes`
}

/** Where the page runs: its target (_blank is full screen, _current a chat card) and the size the
 *  runtime reports. The mic needs _blank. */
export function pageLine(target: string, width: number, height: number): string {
  const st: CheckState = target === '_blank' ? 'pass' : target ? 'warn' : 'waiting'
  return `PAGE ${MARK[st]} ${target || 'target ?'} · ${width}×${height}${target && target !== '_blank' ? ' · double tap the card for full screen' : ''}`
}
