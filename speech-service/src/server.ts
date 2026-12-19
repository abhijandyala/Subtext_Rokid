// WebSocket + HTTP front door (contract §2).
// - WS (any path, e.g. /session): JSON text frames both ways, binary audio frames in.
// - Prep messages work on the same socket or via POST /v0/messages (handy for the Telegram bot backend).
// - Device relay (contract §8c): one "glasses" socket (the last to send device_hello) is run by
//   controller sockets (notes-service), which get device_status and a copy of every live-session message.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { aiEnabled, describeProvider } from './ai/provider'
import { configuredToken, isAuthorized, redactUrl, refusalReason, UNAUTHORIZED } from './auth'
import { describeLimits, RateWindow, resolveLimits, type Limits } from './limits'
import type { AbhiToAdhvik, AdhvikToAbhi, ContractMessage, DeviceHello, DeviceStatus } from './contract'
import { CONTRACT_VERSION, decodeAudioFrame, msToSamples, validateMessage } from './contract'
import { msgId } from './ids'
import { LiveSession } from './live/session'
import { describeSettings, sessionSettings } from './live/settings'
import { modelSemanticMatcher } from './live/semantic'
import { modelAnswerer } from './live/answer'
import { talkKeyterms } from './live/keyterms'
import { DeepgramTranscriber, type ServiceState, type Transcriber } from './live/transcriber'
import { extractSourceModel } from './prep/extract-model'
import { interpretCorrection, transcribeClip } from './voice'
import { cachedSpokenWriter, modelSpokenWriter, SPOKEN_PROMPT_VERSION } from './prep/spoken'
import { cachedExtractor, TalkStore, toConflicts, toPrepResult, type Extractor, type PrepMessage } from './prep/talk-store'

const PREP_TYPES = new Set(['talk_upsert', 'source_upsert', 'source_remove', 'correction_confirmed'])
const INBOUND = new Set(['talk_upsert', 'source_upsert', 'source_remove', 'correction_confirmed', 'session_start', 'capture_gap', 'capture_status', 'ui_feedback', 'teammate_note', 'teammate_note_withdrawn', 'note_state', 'teammate_handoff', 'session_end', 'device_hello', 'controller_hello', 'device_start', 'device_end', 'lens_action'])
const REATTACH_MS = 60_000
/** Rejoin: a pitch whose glasses sent audio this recently still has them. A hello from another socket
 *  is then a second device; after a longer silence it is the same glasses with Subtext reopened. */
const STREAMING_MS = 3_000
/** device_end: how long the glasses get to send session_end before the server ends the session itself. */
const DEVICE_END_FALLBACK_MS = 5_000
/** S7: an ended session (its transcript and review) is dropped from memory after this. A second
 *  End within it gets the same review back; the phone's copy lives in notes-service. */
const FORGET_MS = 10 * 60_000

export interface ServerOptions {
  port: number
  /** Address to listen on. Default: every IPv4 and IPv6 address (Node's default, '::' dual-stack). */
  host?: string
  /** Fixture(s) with prep messages to load at startup, e.g. fixtures/demo-talk.json */
  preload?: string[]
  /** Override the transcriber (tests). Default: Deepgram if DEEPGRAM_API_KEY is set. */
  makeTranscriber?: () => Transcriber
  /** Use the configured AI provider (default: on when a key is set). */
  ai?: boolean
  log?: (line: string) => void
  /** Where point IDs and model extractions are kept across restarts. Default: none (memory only). */
  stateDir?: string
  /** How long an ended session stays in memory (tests). Default 10 minutes. */
  forgetMs?: number
  /** P13 (tests): stand-in for Deepgram's pre-recorded transcription. */
  transcribeClip?: typeof transcribeClip
  /** Shared access token. Default: SUBTEXT_TOKEN. Undefined or empty: no auth (local development). */
  token?: string
  /** Usage limits (tests). Default: from LIMIT_* variables, with public defaults when a token is set. */
  limits?: Partial<Limits>
  /** device_end fallback (tests). Default 5 s. */
  deviceEndFallbackMs?: number
  /** How long a live session waits for its socket to come back (tests). Default 60 s. */
  reattachMs?: number
  /** Rejoin: audio newer than this means the pitch's glasses are still there (tests). Default 3 s. */
  streamingMs?: number
}

interface SessionEntry {
  session: LiveSession
  conn: Conn | null
  /** The reattach or forget timer. */
  timer?: NodeJS.Timeout
  /** Ends the session at the length limit. */
  maxTimer?: NodeJS.Timeout
  /** When the last audio frame arrived (or the session started), for the idle limit. */
  lastAudioAt: number
  /** device_end was forwarded: ends the session if the glasses don't. */
  endTimer?: NodeJS.Timeout
  /** Wall clock of Start, and the settings it ran with: what a rejoin's device_start is built from. */
  startedAt: number
  settings: Record<string, unknown>
  /** Added to every frame's sample_offset: a build that rejoins without resume_at_ms counts from 0 again. */
  rebaseSamples: number
  /** Rokid: teammate notes passed to the glasses and not yet on the lens. A reopened page gets them again. */
  notes: Map<string, Extract<AbhiToAdhvik, { type: 'teammate_note' }>>
}

/** Used when no speech-to-text key is configured: pauses and section cues still work. */
class NoTranscriber implements Transcriber {
  readonly name = 'none'
  onEvent = () => {}
  onStatus: (s: ServiceState, r?: string) => void = () => {}
  async start() {
    this.onStatus('degraded', 'no transcription provider configured (set DEEPGRAM_API_KEY)')
  }
  push() {}
  gap() {}
  async finish() {}
}

interface Conn {
  ws: WebSocket
  /** Answered the last heartbeat ping. */
  alive: boolean
  seen: Set<string>
  talks: Set<string>
  session: LiveSession | null
  /** Sent controller_hello (or a device_* command): gets device_status and the live mirror. */
  controller: boolean
  /** From this socket's last device_hello. */
  device: DeviceStatus['device'] | null
}

export async function startServer(opts: ServerOptions) {
  const log = opts.log ?? ((l: string) => console.log(l))
  const useAi = opts.ai ?? aiEnabled()
  const token = 'token' in opts ? opts.token?.trim() || undefined : configuredToken()
  const limits: Limits = { ...resolveLimits(process.env, token !== undefined), ...opts.limits }
  const voiceRate = new RateWindow(limits.voicePerMinute)
  const talks = new Map<string, TalkStore>()
  const subscribers = new Map<string, Set<Conn>>()
  const sessions = new Map<string, SessionEntry>()
  // Device relay. One glasses slot: every client shares one token, so owners can't be told apart.
  let glasses: Conn | null = null
  /** The session the glasses run (or last ran), for device_status. */
  let deviceEntry: SessionEntry | null = null
  const controllers = new Set<Conn>()
  /** device_start settings by session_id, for a session_start that doesn't carry them itself. */
  const pendingSettings = new Map<string, Record<string, unknown>>()

  const talk = (id: string) => {
    let store = talks.get(id)
    if (!store) {
      const model: Extractor = src => extractSourceModel(src, log)
      // v2: "slide two" is a reference, not a fact; a v1 cache could still hold one.
      const extractor = !useAi ? undefined : opts.stateDir ? cachedExtractor(join(opts.stateDir, 'extractions'), `extract-v2 ${describeProvider()}`, model, log) : model
      // The spoken lines (one sentence per point for the steady next line), cached per point.
      const spoken = modelSpokenWriter(log)
      const writer = !useAi ? undefined : opts.stateDir ? cachedSpokenWriter(join(opts.stateDir, 'spoken'), `${SPOKEN_PROMPT_VERSION} ${describeProvider()}`, spoken, log) : spoken
      store = new TalkStore(id, { extractor, writer, log, stateDir: opts.stateDir })
      talks.set(id, store)
      let queued = false
      store.onChange(() => {
        if (queued) return
        queued = true
        queueMicrotask(() => {
          queued = false
          broadcastPrep(id)
        })
      })
    }
    return store
  }
  const prepMessages = (id: string): AdhvikToAbhi[] => {
    const p = talk(id).prepared
    return [toPrepResult(p), toConflicts(p)]
  }
  const broadcastPrep = (id: string) => {
    const msgs = prepMessages(id)
    for (const c of subscribers.get(id) ?? []) for (const m of msgs) sendTo(c, m)
    const p = talk(id).prepared
    log(`[prep] ${id} v${p.version}: ${p.sections.length} sections, ${p.sections.reduce((n, s) => n + s.points.length, 0)} points, ${p.conflicts.filter(c => !c.resolution).length} open conflicts`)
  }
  const subscribe = (c: Conn, id: string) => {
    if (c.talks.has(id)) return
    c.talks.add(id)
    if (!subscribers.has(id)) subscribers.set(id, new Set())
    subscribers.get(id)!.add(c)
  }
  const isOpen = (c: Conn | null): c is Conn => !!c && c.ws.readyState === c.ws.OPEN
  const sendTo = (c: Conn | null, m: ContractMessage) => {
    if (isOpen(c)) c.ws.send(JSON.stringify(m))
  }

  const deviceStatus = (extra: Pick<DeviceStatus, 'error' | 'about_session_id'> = {}): DeviceStatus => {
    const g = isOpen(glasses) ? glasses : null
    const e = deviceEntry
    return {
      v: CONTRACT_VERSION,
      type: 'device_status',
      msg_id: msgId(),
      connected: !!g,
      ...(g?.device ? { device: g.device } : {}),
      ...(e ? { session_id: e.session.session_id, talk_id: e.session.talk_id, phase: e.session.ended ? 'ended' : 'live' } : { phase: 'idle' }),
      ...extra,
    }
  }
  const broadcastStatus = () => {
    const m = deviceStatus()
    for (const k of controllers) sendTo(k, m)
  }
  const refuse = (c: Conn, error: string, about_session_id: string) => {
    log(`[device] refused for ${about_session_id}: ${error}`)
    sendTo(c, deviceStatus({ error, about_session_id }))
  }
  const becomeController = (c: Conn) => {
    c.controller = true
    controllers.add(c)
  }

  for (const file of opts.preload ?? []) {
    const fixture = JSON.parse(readFileSync(file, 'utf8')) as { messages: PrepMessage[] }
    for (const m of fixture.messages) talk((m as { talk_id: string }).talk_id).apply(m)
    log(`[prep] preloaded ${file}`)
  }

  function applyPrep(m: PrepMessage) {
    talk(m.talk_id).apply(m)
  }

  function startSession(c: Conn, m: Extract<AbhiToAdhvik, { type: 'session_start' }>) {
    const existing = sessions.get(m.session_id)
    if (existing?.session.ended) {
      // The glasses come back to a pitch that ended without them (the phone's End while their socket
      // was down, or a limit): give this socket the same review, so they finish and go back to standby.
      // The session stays ended and its forget timer keeps running.
      log(`[session] ${m.session_id} reattached after it ended; sending its review again`)
      const review = existing.session.finalReview
      if (review) sendTo(c, review)
      return
    }
    if (existing) {
      // Reconnect: same session, new socket.
      if (existing.timer) clearTimeout(existing.timer)
      const old = existing.conn
      // A socket the pitch moved away from must not feed it audio any more.
      if (old && old !== c && old.session === existing.session) old.session = null
      // A reopened Subtext that doesn't know about resume_at_ms (an older build) counts its audio from
      // 0 again, which would all look like repeats: move it to where the pitch is now.
      existing.rebaseSamples = old !== c && !m.resumed ? msToSamples(resumeAt(existing)) : 0
      existing.conn = c
      c.session = existing.session
      existing.lastAudioAt = Date.now()
      // A new page starts with an empty lens: the notes it never showed go to it again.
      if (old !== c) for (const note of existing.notes.values()) sendTo(c, note)
      // …and the steady next line it was showing (cues.next_line 'always').
      const line = existing.session.currentLine
      if (old !== c && line) sendTo(c, line)
      // …and the pitch clock, so its timer picks up where the pitch is.
      if (old !== c && !existing.session.ended) {
        const clock = existing.session.clockNow()
        if (forGlasses(c, clock)) sendTo(c, clock)
      }
      log(`[session] ${m.session_id} reattached${m.resumed === 'app_restart' ? ' (Subtext reopened)' : existing.rebaseSamples ? ' (new page, audio rebased)' : ''}`)
      return
    }
    const store = talk(m.talk_id)
    const transcriber = opts.makeTranscriber?.() ?? (process.env.DEEPGRAM_API_KEY ? new DeepgramTranscriber(process.env.DEEPGRAM_API_KEY, log, undefined, talkKeyterms(store.prepared, store.talk?.title)) : new NoTranscriber())
    if (limits.maxSessions && liveSessions() >= limits.maxSessions) {
      log(`[limits] refused session ${m.session_id}: ${limits.maxSessions} live sessions already`)
      // The glasses' Start: tell the phone now, instead of leaving it to its own timeout.
      if (c === glasses) for (const k of controllers) sendTo(k, deviceStatus({ error: 'server_full', about_session_id: m.session_id }))
      c.ws.close(1013, 'Too many live sessions; try again later')
      return
    }
    const raw = m.settings ?? pendingSettings.get(m.session_id)
    pendingSettings.delete(m.session_id)
    // No settings at all: today's behaviour exactly (not DEFAULT_SETTINGS).
    const tuned = sessionSettings(raw)
    // Glasses packages before rokid-1.3.0 can't draw the steady next line: with it on they'd show
    // nothing at all (the NEXT cue is held back for the line). Those get NEXT at a pause instead.
    const agent = (c.device ?? glasses?.device)?.agent_version
    if (tuned && tuned.cues.nextLine === 'always' && !drawsNextLine(agent)) {
      tuned.cues = { ...tuned.cues, nextLine: 'pause' }
      log(`[session] ${m.session_id}: glasses ${agent} can't show the next line; using NEXT at a pause`)
    }
    const slog = (l: string) => log(`[${m.session_id}] ${l}`)
    const entry: SessionEntry = { session: null as unknown as LiveSession, conn: c, lastAudioAt: Date.now(), startedAt: Date.now(), settings: (raw as Record<string, unknown> | undefined) ?? {}, rebaseSamples: 0, notes: new Map() }
    entry.session = new LiveSession({
      start: m,
      store,
      transcriber,
      ...(tuned ? { pause: tuned.pause, vad: tuned.vad, cues: tuned.cues } : {}),
      // The glasses' socket, plus a copy for every controller (the phone mirrors the lens from it).
      send: msg => {
        if (msg.type === 'note_spoken') entry.notes.delete(msg.note_id)
        if (forGlasses(entry.conn, msg)) {
          sendTo(entry.conn, msg)
          // Dec 19: a readable trace of everything the lens is told (railway logs), LENS_TRACE=off to stop.
          if (process.env.LENS_TRACE !== 'off') {
            const t = lensTrace(msg, entry.conn?.device?.agent_version)
            if (t) slog(t)
          }
        }
        for (const k of controllers) if (k !== entry.conn) sendTo(k, msg)
      },
      log: slog,
      semantic: useAi && process.env.SEMANTIC !== 'off' ? modelSemanticMatcher(slog) : null,
      // Fast answers to questions (settings cues.answer_ai); ANSWER_AI=off turns the model off here.
      answerer: useAi && process.env.ANSWER_AI !== 'off' ? modelAnswerer(slog) : null,
      onEnded: () => {
        if (entry.timer) clearTimeout(entry.timer)
        if (entry.maxTimer) clearTimeout(entry.maxTimer)
        if (entry.endTimer) clearTimeout(entry.endTimer)
        if (deviceEntry === entry) broadcastStatus()
        entry.timer = setTimeout(() => {
          if (sessions.get(m.session_id) === entry) sessions.delete(m.session_id)
          log(`[session] ${m.session_id} forgotten (transcript dropped from memory)`)
        }, opts.forgetMs ?? FORGET_MS)
        entry.timer.unref?.()
      },
    })
    sessions.set(m.session_id, entry)
    c.session = entry.session
    if (limits.sessionMaxMs) {
      entry.maxTimer = setTimeout(() => {
        if (entry.session.ended) return
        log(`[limits] ${m.session_id} reached ${limits.sessionMaxMs / 60_000} min; ending it`)
        void entry.session.end()
      }, limits.sessionMaxMs)
      entry.maxTimer.unref?.()
    }
    void entry.session.start()
    log(`[session] ${m.session_id} started for ${m.talk_id} (mic: ${m.mic_source}, stt: ${transcriber.name}, ai: ${useAi ? describeProvider() : 'off'})`)
    if (tuned) log(`[session] ${m.session_id} settings ${describeSettings(tuned)}`)
  }

  /** What the pitch's own socket gets: everything, except question_asked (the controller's, for
   *  Telegram) unless it is a controller itself, and session_clock for a package that can't draw it. */
  const forGlasses = (c: Conn | null, msg: AdhvikToAbhi): boolean => {
    if (msg.type === 'question_asked') return !!c?.controller
    if (msg.type === 'session_clock') return drawsClock((c?.device ?? null)?.agent_version)
    return true
  }

  // ---- Device relay (contract §8c) -------------------------------------------

  /** Where a running pitch is on its audio timeline, for a page that joins it now: the wall clock
   *  since Start (the glasses count dropped audio too), never behind the audio already heard. */
  const resumeAt = (e: SessionEntry) => Math.max(e.session.audioMs + 1, Date.now() - e.startedAt)

  function onDeviceHello(c: Conn, m: DeviceHello) {
    c.device = {
      device_id: m.device_id,
      agent_version: m.agent_version,
      ...(m.settings_support !== undefined ? { settings_support: m.settings_support } : {}),
      ...(m.battery !== undefined ? { battery: m.battery } : {}),
      ...(m.screen ? { screen: m.screen } : {}),
    }
    // A pitch is running and this socket isn't the one running it.
    const live = deviceEntry && !deviceEntry.session.ended && deviceEntry.conn !== c && c.session !== deviceEntry.session ? deviceEntry : null
    const streaming = live && isOpen(live.conn) && Date.now() - live.lastAudioAt < (opts.streamingMs ?? STREAMING_MS)
    if (live && streaming && m.session_id !== live.session.session_id) {
      // Its glasses are still sending audio, so this is a second device on the same token: it waits.
      log(`[device] ${m.device_id} said hello during ${live.session.session_id}; the pitch stays on its own glasses`)
      return sendTo(c, { v: CONTRACT_VERSION, type: 'device_replaced', msg_id: msgId(), reason: 'busy' })
    }
    if (glasses !== c) {
      log(`[device] glasses ${m.device_id} (${m.agent_version}) connected`)
      // The newest device has the glasses' place; the one before it is told, so it stops asking.
      if (isOpen(glasses)) sendTo(glasses, { v: CONTRACT_VERSION, type: 'device_replaced', msg_id: msgId(), reason: 'newer' })
    }
    glasses = c
    // Rejoin: Subtext was closed mid-pitch (two quick taps are Rokid's back) and opened again. The
    // new page knows nothing of the pitch, so it is handed back: the same session, where it is now.
    if (live && m.session_id !== live.session.session_id) {
      const at = resumeAt(live)
      log(`[device] ${live.session.session_id}: Subtext reopened on ${m.device_id}; resuming at ${Math.round(at / 1000)} s`)
      sendTo(c, { v: CONTRACT_VERSION, type: 'device_start', msg_id: msgId(), talk_id: live.session.talk_id, session_id: live.session.session_id, settings: live.settings, resume_at_ms: at })
    }
    // Back in standby after a pitch: the next status says idle. A hello during a live pitch
    // (sent every 30 s, and after a reconnect) leaves it alone.
    if (deviceEntry?.session.ended) deviceEntry = null
    broadcastStatus()
  }

  function onDeviceCommand(c: Conn, m: Extract<ContractMessage, { type: 'device_start' | 'device_end' | 'lens_action' }>) {
    becomeController(c)
    if (m.type === 'device_start') {
      if (!isOpen(glasses)) return refuse(c, 'no_glasses', m.session_id)
      // The glasses socket's own pitch, or (just reconnected, not yet resumed) the one they were running.
      const running = glasses.session && !glasses.session.ended ? glasses.session : deviceEntry && !deviceEntry.session.ended ? deviceEntry.session : null
      if (running?.session_id === m.session_id) return sendTo(c, deviceStatus()) // a repeat: already live
      if (running) return refuse(c, 'busy', m.session_id)
      if (sessions.has(m.session_id)) return refuse(c, 'session_ended', m.session_id) // an id is never reused
      pendingSettings.set(m.session_id, m.settings)
      if (pendingSettings.size > 50) pendingSettings.delete(pendingSettings.keys().next().value as string)
      log(`[device] start ${m.session_id} (${m.talk_id}) → glasses`)
      return sendTo(glasses, m)
    }
    const entry = sessions.get(m.session_id)
    if (!entry) return refuse(c, 'unknown_session', m.session_id)
    if (m.type === 'lens_action') {
      if (entry.session.ended) return refuse(c, 'unknown_session', m.session_id)
      if (!isOpen(entry.conn)) return refuse(c, 'no_glasses', m.session_id)
      log(`[device] ${m.action} ${m.session_id} → glasses`)
      return sendTo(entry.conn, m)
    }
    // device_end. Already ended: end() sends the same review again (to the controllers too).
    if (entry.session.ended || !isOpen(entry.conn)) {
      log(`[device] end ${m.session_id}: ${entry.session.ended ? 'already ended' : 'no glasses socket, ending it here'}`)
      void entry.session.end()
      return
    }
    log(`[device] end ${m.session_id} → glasses`)
    sendTo(entry.conn, m)
    if (entry.endTimer) return
    entry.endTimer = setTimeout(() => {
      if (entry.session.ended) return
      log(`[device] ${m.session_id}: no session_end from the glasses; ending it here`)
      void entry.session.end()
    }, opts.deviceEndFallbackMs ?? DEVICE_END_FALLBACK_MS)
    entry.endTimer.unref?.()
  }

  function handleJson(c: Conn, raw: string) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return log('[ws] ignoring non-JSON frame')
    }
    // The app's dev-only reports (what the lens shows, raw input) are meant for a dev gateway, not us.
    if (/^dev_/.test(String((parsed as { type?: unknown })?.type ?? ''))) return
    const check = validateMessage(parsed)
    if (!check.ok) return log(`[ws] rejected: ${check.error}`)
    const m = check.message
    if (!INBOUND.has(m.type)) return log(`[ws] "${m.type}" is not an inbound message`)
    if (c.seen.has(m.msg_id)) return
    c.seen.add(m.msg_id)
    if (c.seen.size > 20_000) c.seen.delete(c.seen.values().next().value as string)

    if (m.type === 'device_hello') return onDeviceHello(c, m)
    if (m.type === 'controller_hello') {
      becomeController(c)
      log(`[device] controller connected${m.name ? ` (${m.name})` : ''}`)
      return sendTo(c, deviceStatus())
    }
    if (m.type === 'device_start' || m.type === 'device_end' || m.type === 'lens_action') return onDeviceCommand(c, m)

    if (PREP_TYPES.has(m.type)) {
      const pm = m as PrepMessage
      subscribe(c, pm.talk_id)
      applyPrep(pm)
      return
    }
    if (m.type === 'session_start') {
      subscribe(c, m.talk_id)
      for (const pm of prepMessages(m.talk_id)) sendTo(c, pm)
      startSession(c, m)
      const e = sessions.get(m.session_id)
      if (c === glasses && e && e.conn === c && !e.session.ended) {
        deviceEntry = e
        broadcastStatus()
      }
      return
    }
    // Rokid: the glasses say a teammate note is on the lens. For the controllers (notes-service marks it shown).
    if (m.type === 'note_state') {
      const of = sessions.get(String(m.session_id))
      if (!of || of.conn !== c) return
      if (m.state === 'shown') of.notes.delete(String(m.note_id))
      for (const k of controllers) if (k !== c) sendTo(k, m)
      return
    }
    const msg = m as AbhiToAdhvik
    const entry = 'session_id' in msg ? sessions.get(msg.session_id) : undefined
    if (!entry) return log(`[ws] ${msg.type} for unknown session`)
    entry.session.handleMessage(msg)
    // Rokid: a teammate note comes from notes-service (a controller), not from the glasses' own app as
    // on the Even G2. Pass it on to the glasses, which show it at the next pause.
    if ((msg.type === 'teammate_note' || msg.type === 'teammate_note_withdrawn') && c !== entry.conn && !entry.session.ended) {
      if (msg.type === 'teammate_note') entry.notes.set(msg.note_id, msg)
      else entry.notes.delete(msg.note_id)
      sendTo(entry.conn, msg)
    }
  }

  function handleBinary(c: Conn, data: Buffer) {
    if (!c.session) return
    const entry = sessions.get(c.session.session_id)
    if (entry) entry.lastAudioAt = Date.now()
    try {
      const frame = decodeAudioFrame(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      c.session.handleAudio(entry?.rebaseSamples ? { ...frame, sampleOffset: frame.sampleOffset + entry.rebaseSamples } : frame)
    } catch (err) {
      log(`[ws] bad audio frame: ${String(err)}`)
    }
  }

  // ---- HTTP --------------------------------------------------------------
  const http = createServer((req: IncomingMessage, res: ServerResponse) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': token ? 'content-type, authorization' : 'content-type', ...(status === 401 ? { 'www-authenticate': 'Bearer' } : {}) })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'OPTIONS') return json(204, {})
    const url = new URL(req.url ?? '/', 'http://x')
    // Open without a token. With a token set it leaves out the talk ids, which are the user's own.
    if (req.method === 'GET' && url.pathname === '/health') {
      const status = { sessions: sessions.size, ai: useAi ? describeProvider() : 'off', stt: process.env.DEEPGRAM_API_KEY ? 'deepgram' : 'none' }
      return json(200, token ? { ok: true, ...status, auth: 'token' } : { ok: true, talks: [...talks.keys()], ...status })
    }
    if (url.pathname.startsWith('/v0/') && !isAuthorized(token, req)) {
      log(`[auth] refused ${req.method} ${url.pathname}: ${refusalReason(req)}`)
      return json(401, { error: UNAUTHORIZED })
    }
    const talkMatch = /^\/v0\/talks\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && talkMatch) {
      const id = decodeURIComponent(talkMatch[1])
      if (!talks.has(id)) return json(404, { error: 'unknown talk' })
      return json(200, prepMessages(id))
    }
    if (req.method === 'POST' && url.pathname === '/v0/messages') {
      let body = ''
      req.on('data', chunk => (body += chunk))
      req.on('end', async () => {
        try {
          const input = JSON.parse(body) as unknown
          const list = Array.isArray(input) ? input : [input]
          const touched = new Set<string>()
          for (const item of list) {
            const check = validateMessage(item)
            if (!check.ok || !PREP_TYPES.has(check.message.type)) return json(400, { error: check.ok ? `${check.message.type} is not a prep message` : check.error })
            const pm = check.message as PrepMessage
            applyPrep(pm)
            touched.add(pm.talk_id)
          }
          if (url.searchParams.get('wait') === 'model') await Promise.all([...touched].map(id => talk(id).settled()))
          return json(200, [...touched].flatMap(id => prepMessages(id)))
        } catch (err) {
          return json(400, { error: String(err) })
        }
      })
      return
    }
    // P13: a spoken correction. {audio_base64, mime, options: ["13 customers", "30 customers"]}
    // → {transcript, proposal}. Nothing is kept; the phone reads it back before anything is saved.
    if (req.method === 'POST' && url.pathname === '/v0/voice-correction') {
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size <= 3_000_000) chunks.push(c)
      })
      req.on('end', async () => {
        if (size > 3_000_000) return json(413, { error: 'that recording is too long: say just the value' })
        if (!voiceRate.take()) return json(429, { error: 'too many voice corrections; wait a minute' })
        const key = process.env.DEEPGRAM_API_KEY ?? (opts.transcribeClip ? 'test' : undefined)
        if (!key) return json(503, { error: 'voice needs DEEPGRAM_API_KEY in speech-service/.env' })
        try {
          const b = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { audio_base64?: string; mime?: string; options?: unknown }
          const options = Array.isArray(b.options) ? b.options.map(String).slice(0, 20) : []
          if (!b.audio_base64 || !options.length) return json(400, { error: 'give audio_base64 and the conflict’s options' })
          const transcript = await (opts.transcribeClip ?? transcribeClip)(new Uint8Array(Buffer.from(b.audio_base64, 'base64')), String(b.mime ?? ''), key)
          log(`[voice] correction clip: ${transcript.length} chars heard`)
          return json(200, { transcript, proposal: interpretCorrection(transcript, options) })
        } catch (err) {
          return json(502, { error: `couldn’t transcribe it (${err instanceof Error ? err.message : String(err)})` })
        }
      })
      return
    }
    json(404, { error: 'not found' })
  })

  const wss = new WebSocketServer({
    server: http,
    ...(limits.maxMessageBytes ? { maxPayload: limits.maxMessageBytes } : {}),
    verifyClient: (info, cb) => {
      if (!isAuthorized(token, info.req)) {
        log(`[auth] refused WebSocket ${redactUrl(info.req.url)}: ${refusalReason(info.req)}`)
        return cb(false, 401, UNAUTHORIZED, { 'WWW-Authenticate': 'Bearer' })
      }
      if (limits.maxSockets && wss.clients.size >= limits.maxSockets) {
        log(`[limits] refused WebSocket: ${limits.maxSockets} sockets already open`)
        return cb(false, 503, 'Too many connections; try again later')
      }
      cb(true)
    },
  })
  const conns = new WeakMap<WebSocket, Conn>()
  const liveSessions = () => [...sessions.values()].filter(e => !e.session.ended).length

  // Idle limit: a live session with no audio for limits.idleMs is ended (it stops Deepgram).
  const idleSweep = limits.idleMs
    ? setInterval(() => {
        const now = Date.now()
        for (const [id, e] of sessions) {
          if (e.session.ended || now - e.lastAudioAt < limits.idleMs) continue
          log(`[limits] ${id} had no audio for ${Math.round(limits.idleMs / 1000)} s; ending it`)
          void e.session.end()
        }
      }, Math.max(50, Math.min(10_000, limits.idleMs / 4)))
    : undefined
  idleSweep?.unref?.()

  // Heartbeat: drop sockets that stop answering pings (dead phones, dropped Wi-Fi).
  const heartbeat = limits.heartbeatMs
    ? setInterval(() => {
        for (const ws of wss.clients) {
          const c = conns.get(ws)
          if (!c) continue
          if (!c.alive) {
            ws.terminate()
            continue
          }
          c.alive = false
          ws.ping()
        }
      }, limits.heartbeatMs)
    : undefined
  heartbeat?.unref?.()

  wss.on('connection', (ws, req) => {
    const c: Conn = { ws, alive: true, seen: new Set(), talks: new Set(), session: null, controller: false, device: null }
    conns.set(ws, c)
    ws.on('pong', () => (c.alive = true))
    // e.g. a message over the size limit: ws closes the socket (1009) itself; without a listener it would crash the process.
    ws.on('error', err => log(`[ws] socket error: ${err.message}`))
    log(`[ws] connected ${redactUrl(req.url)}`)
    ws.on('message', (data, isBinary) => (isBinary ? handleBinary(c, data as Buffer) : handleJson(c, String(data))))
    ws.on('close', () => {
      for (const id of c.talks) subscribers.get(id)?.delete(c)
      controllers.delete(c)
      if (glasses === c) {
        glasses = null
        log('[device] glasses disconnected')
        broadcastStatus()
      }
      const s = c.session
      if (!s || s.ended) return
      const entry = sessions.get(s.session_id)
      if (!entry || entry.conn !== c) return
      entry.conn = null
      const wait = opts.reattachMs ?? REATTACH_MS
      log(`[session] ${s.session_id} socket closed; waiting ${wait / 1000} s for reconnect`)
      s.handleMessage({ v: 0, type: 'capture_status', msg_id: `srv-close-${Date.now()}`, session_id: s.session_id, state: 'broken', at_ms: s.audioMs, reason: 'socket_closed' })
      entry.timer = setTimeout(() => void s.end(), wait)
    })
  })

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    if (opts.host) http.listen(opts.port, opts.host, resolve)
    else http.listen(opts.port, resolve)
  })
  const port = (http.address() as { port: number }).port
  log(`[server] listening on ws://localhost:${port} (ai: ${useAi ? describeProvider() : 'off'}, stt: ${process.env.DEEPGRAM_API_KEY ? 'deepgram' : 'none'})`)
  log(`[server] auth: ${token ? 'token required on WebSockets and /v0' : 'off (SUBTEXT_TOKEN unset)'}; limits: ${describeLimits(limits)}`)
  if (token && token.length < 24) log('[server] warning: SUBTEXT_TOKEN is short; use at least 32 random characters')
  return {
    port,
    talks,
    async close() {
      if (idleSweep) clearInterval(idleSweep)
      if (heartbeat) clearInterval(heartbeat)
      for (const { timer, maxTimer, endTimer } of sessions.values()) {
        if (timer) clearTimeout(timer)
        if (maxTimer) clearTimeout(maxTimer)
        if (endTimer) clearTimeout(endTimer)
      }
      for (const client of wss.clients) client.terminate()
      await new Promise<void>(r => wss.close(() => r()))
      await new Promise<void>(r => http.close(() => r()))
    },
  }
}

/** Whether a glasses package draws the pitch clock (session_clock): rokid-1.4.0 on; other agents
 *  (the Even app, unknown builds) get it and ignore what they don't draw. rokid-1.3.x would only drop
 *  it (lib/live.ts hands unknown types to the model, which ignores them), so this just saves the bytes. */
export function drawsClock(agentVersion: string | undefined): boolean {
  const m = /^rokid-(\d+)\.(\d+)/.exec(agentVersion ?? '')
  return !m || Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 4)
}

/** Whether a glasses package draws the steady next line (rokid-1.3.0 on; other agents: yes). */
/** One readable log line for a message to the glasses, or null for the noisy ones (transcript, pauses). */
export function lensTrace(m: ContractMessage, agent?: string): string | null {
  const v = agent ?? 'glasses ?'
  const q = (t: string | null | undefined) => (t == null ? '(none)' : `"${t}"`)
  switch (m.type) {
    case 'cue_show':
    case 'cue_update':
      return `[lens ${v}] ${m.type === 'cue_show' ? 'show' : 'update'} ${m.cue_id} ${m.label} | ${q(m.text)}`
    case 'cue_clear':
      return `[lens ${v}] clear ${m.cue_id} (${m.reason})`
    case 'next_line':
      return `[lens ${v}] line ${m.label} | ${q(m.text)}`
    case 'session_clock':
      return `[lens ${v}] clock ${m.phase} at ${Math.round(m.elapsed_ms / 1000)} s, limit ${m.time_limit_s ?? 'none'}`
    case 'teammate_note':
      return `[lens ${v}] note from ${m.sender.name} | ${q(m.text)}`
    case 'service_status':
      return `[lens ${v}] status ${m.state}`
    default:
      return null
  }
}

export function drawsNextLine(agentVersion: string | undefined): boolean {
  const m = /^rokid-(\d+)\.(\d+)/.exec(agentVersion ?? '')
  return !m || Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 3)
}
