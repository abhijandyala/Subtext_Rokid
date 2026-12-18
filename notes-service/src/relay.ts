// T4: the notes relay, a WebSocket between this service and the glasses app.
// Protocol: docs/notes-relay.md. In short:
//   app → service: relay_hello, note_state, session_closed
//   service → app: relay_ready, teammate_note (contract shape), teammate_note_withdrawn, relay_error
// Delivery is acked: a note is resent until the app reports `delivered` for
// its current revision. The app dedupes by note_id + revision, so a resend
// can never show a note twice.
import { randomBytes } from 'node:crypto'
import type { IncomingMessage, Server } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { FINAL_STATES, type NoteState } from './states.ts'
import type { Note, Store } from './store.ts'

export const RELAY_VERSION = 0
export const RELAY_PATH = '/relay'
/** States the app may report. `withdrawn` and `expired` only ever come from this side. */
const APP_STATES = ['delivered', 'shown', 'hidden', 'spoken'] as const
type AppState = (typeof APP_STATES)[number]

type Inbound =
  | { type: 'relay_hello'; talk_id: string; session_id: string; app_token: string; resumed?: string }
  | { type: 'note_state'; session_id: string; note_id: string; revision: number; state: AppState }
  | { type: 'session_closed'; session_id: string }

export interface RelayOptions {
  store: Store
  /** May this token open this talk's live route? (T9: tokens are per talk.) */
  authorize: (appToken: string, talkId: string) => boolean
  log: (line: string) => void
  /** Resend unacked notes this often. */
  resendMs?: number
  pingMs?: number
  /** A note changed state because of the app (T6 edits the sender's card). */
  onStateChange?: (note: Note) => void
  /** Rokid (Dec 18): a pitch the phone started on the Rokid glasses has no app on this relay. Its notes
   *  go through speech-service instead. `runs`: is this session such a pitch, running now? `send`: the
   *  contract message, false when it could not go out. */
  glasses?: { runs: (sessionId: string) => boolean; running: () => string[]; send: (msg: Record<string, unknown> & { type: string; msg_id: string; session_id: string }, resend: boolean) => boolean }
}

interface Conn {
  ws: WebSocket
  sessionId: string | null
  alive: boolean
}

export class NotesRelay {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  private bySession = new Map<string, Conn>()
  private conns = new Set<Conn>()
  private timers: Array<ReturnType<typeof setInterval>> = []
  private counter = 0
  private readonly prefix = randomBytes(3).toString('hex')
  /** Messages sent, by type (for tests and /health). */
  readonly sent: Record<string, number> = {}

  constructor(private readonly opts: RelayOptions) {
    this.timers.push(setInterval(() => this.resendUnacked(), opts.resendMs ?? 2000))
    this.timers.push(setInterval(() => this.ping(), opts.pingMs ?? 15_000))
  }

  /** Glasses apps with a live session on the relay. */
  get connected() {
    return this.bySession.size
  }

  attach(server: Server) {
    server.on('upgrade', (req: IncomingMessage, socket, head) => {
      if (req.url?.split('?')[0] !== RELAY_PATH) return void socket.destroy()
      this.wss.handleUpgrade(req, socket, head, ws => this.accept(ws))
    })
  }

  /** Drop every app connection without ending sessions (tests: a network blip). */
  disconnectAll() {
    for (const c of this.conns) c.ws.terminate()
  }

  async close() {
    for (const t of this.timers) clearInterval(t)
    for (const c of this.conns) c.ws.close(1001, 'service stopping')
    await new Promise<void>(resolve => this.wss.close(() => resolve()))
  }

  /**
   * A note was created, revised, withdrawn or expired. Sent now if its app is
   * connected; otherwise a new note becomes `pending` and goes out on reconnect.
   */
  noteChanged(note: Note) {
    const conn = this.bySession.get(note.session_id)
    if (!conn && this.opts.glasses?.runs(note.session_id)) return this.toGlasses(note, false)
    if (FINAL_STATES.has(note.state)) {
      if (conn && (note.state === 'withdrawn' || note.state === 'expired')) this.sendWithdrawn(conn, note)
      return
    }
    if (conn) this.sendNote(conn, note)
    else if (note.state === 'received') this.opts.store.setNoteState(note.note_id, 'pending', 'service')
  }

  /** T14: a teammate is taking over. Sent now or not at all (an old "taking over" would mislead). */
  handoff(sessionId: string, who: { name: string; presenter_id?: string | null }): boolean {
    const conn = this.bySession.get(sessionId)
    if (!conn || conn.ws.readyState !== conn.ws.OPEN) return false
    this.send(conn, { type: 'teammate_handoff', session_id: sessionId, name: who.name, ...(who.presenter_id ? { presenter_id: who.presenter_id } : {}), sent_wall: new Date().toISOString() })
    return true
  }

  // ── connections ────────────────────────────────────────────────────────────
  private accept(ws: WebSocket) {
    const conn: Conn = { ws, sessionId: null, alive: true }
    this.conns.add(conn)
    ws.on('pong', () => (conn.alive = true))
    ws.on('message', (data, isBinary) => {
      if (isBinary) return this.fail(conn, 'binary frames are not part of the relay')
      let msg: unknown
      try {
        msg = JSON.parse(data.toString())
      } catch {
        return this.fail(conn, 'not JSON')
      }
      const parsed = parseInbound(msg)
      if (typeof parsed === 'string') return this.fail(conn, parsed)
      this.handle(conn, parsed)
    })
    ws.on('close', () => {
      this.conns.delete(conn)
      if (conn.sessionId && this.bySession.get(conn.sessionId) === conn) {
        this.bySession.delete(conn.sessionId)
        this.opts.log(`[relay] app for ${conn.sessionId} disconnected`)
        // Notes not yet acked wait as pending until the app is back (T8).
        for (const n of this.opts.store.listNotes(conn.sessionId)) if (n.state === 'received') this.opts.store.setNoteState(n.note_id, 'pending', 'service')
      }
    })
    ws.on('error', () => {})
  }

  private handle(conn: Conn, m: Inbound) {
    const { store, log } = this.opts
    if (m.type === 'relay_hello') {
      // The token first: a stranger can't probe which talks exist.
      if (!this.opts.authorize(m.app_token, m.talk_id)) return this.fail(conn, 'bad app_token', 4001)
      if (!store.getTalk(m.talk_id)) return this.fail(conn, `unknown talk ${m.talk_id}`, 4004)
      const existing = store.getSession(m.session_id)
      if (existing && existing.talk_id !== m.talk_id) return this.fail(conn, 'session belongs to another talk', 4003)
      if (existing?.state === 'ended') return this.fail(conn, 'session has ended', 4010)
      // A new Start for the same talk replaces a session the app never closed.
      const live = store.liveSession(m.talk_id)
      if (live && live.session_id !== m.session_id) this.endSession(live.session_id, 'replaced by a new session')
      store.startSession(m.session_id, m.talk_id)
      const previous = this.bySession.get(m.session_id)
      if (previous && previous !== conn) previous.ws.close(4000, 'replaced by a newer connection')
      conn.sessionId = m.session_id
      this.bySession.set(m.session_id, conn)
      log(`[relay] app ${m.resumed ? `resumed (${m.resumed})` : 'connected'}: talk ${m.talk_id}, session ${m.session_id}`)
      this.send(conn, { type: 'relay_ready', session_id: m.session_id, talk_id: m.talk_id })
      // Everything the app should hold. Same-revision repeats are no-ops there.
      for (const n of store.listNotes(m.session_id)) {
        if (!FINAL_STATES.has(n.state)) this.sendNote(conn, n)
        else if (n.state === 'withdrawn' || n.state === 'expired') this.sendWithdrawn(conn, n)
      }
      return
    }
    if (!conn.sessionId) return this.fail(conn, 'say relay_hello first', 4002)
    if (m.session_id !== conn.sessionId) return this.fail(conn, 'message for another session', 4003)
    if (m.type === 'session_closed') {
      this.endSession(m.session_id, 'ended by the app')
      conn.ws.close(1000, 'session closed')
      return
    }
    const note = store.getNote(m.note_id)
    if (!note || note.session_id !== conn.sessionId) return log(`[relay] note_state for unknown note ${m.note_id}`)
    this.advance(note, m.state, m.revision)
  }

  /** Rokid: the glasses' report on a note, as it came back through speech-service. */
  glassesReport(sessionId: string, noteId: string, state: AppState, revision?: number) {
    const note = this.opts.store.getNote(noteId)
    if (!note || note.session_id !== sessionId) return
    this.advance(note, state, revision ?? note.revision)
  }

  private toGlasses(note: Note, resend: boolean) {
    const send = this.opts.glasses!.send
    if (FINAL_STATES.has(note.state)) {
      if (note.state === 'withdrawn' || note.state === 'expired')
        send({ v: 0, type: 'teammate_note_withdrawn', msg_id: this.msgId(), session_id: note.session_id, note_id: note.note_id, ...(note.state === 'expired' ? { reason: 'expired' } : {}) }, resend)
      return
    }
    const sent = send(
      { v: 0, type: 'teammate_note', msg_id: this.msgId(), session_id: note.session_id, note_id: note.note_id, revision: note.revision, sender: { name: note.sender_name }, recipient_presenter_id: note.recipient_presenter_id, text: note.text, sent_wall: new Date(note.created_at).toISOString() },
      resend,
    )
    // Not sent (the cue server is away): it waits, and the resend below tries again.
    if (!sent && note.state === 'received') this.opts.store.setNoteState(note.note_id, 'pending', 'service')
  }

  private msgId() {
    return `ns-${this.prefix}-${++this.counter}`
  }

  /** Apply an app report. A report that skips `delivered` (its ack was lost) implies it. */
  private advance(note: Note, to: AppState, revision: number) {
    const { store } = this.opts
    const source = to === 'spoken' ? 'adhvik' : 'app'
    let current: Note | null = note
    if (to !== 'delivered' && (note.state === 'received' || note.state === 'pending')) current = store.setNoteState(note.note_id, 'delivered', 'app', revision) ?? note
    const moved = store.setNoteState(note.note_id, to, source, revision)
    const latest = moved ?? (current !== note ? current : null)
    if (latest) {
      this.opts.log(`[relay] ${note.note_id} r${revision} → ${latest.state}`)
      this.opts.onStateChange?.(latest)
    }
  }

  /** End: every note not yet shown expires and can never surface later (PRD p.9, T8). */
  private endSession(sessionId: string, why: string) {
    const { store, log } = this.opts
    if (!store.endSession(sessionId)) return
    let expired = 0
    for (const n of store.listNotes(sessionId)) {
      const after = store.setNoteState(n.note_id, 'expired', 'service')
      if (after) {
        expired++
        this.opts.onStateChange?.(after)
      }
    }
    log(`[relay] session ${sessionId} ended (${why}); ${expired} unshown note(s) expired`)
    const conn = this.bySession.get(sessionId)
    if (conn) this.bySession.delete(sessionId)
  }

  private resendUnacked() {
    for (const [sessionId, conn] of this.bySession) {
      for (const n of this.opts.store.listNotes(sessionId)) if (n.state === 'received' || n.state === 'pending') this.sendNote(conn, n)
    }
    // Rokid: the same for a pitch on the glasses, until they say they hold the note.
    if (!this.opts.glasses) return
    for (const sessionId of this.opts.glasses.running()) {
      if (this.bySession.has(sessionId)) continue
      for (const n of this.opts.store.listNotes(sessionId)) if (n.state === 'received' || n.state === 'pending') this.toGlasses(n, true)
    }
  }

  private ping() {
    for (const c of this.conns) {
      if (!c.alive) {
        c.ws.terminate()
        continue
      }
      c.alive = false
      c.ws.ping()
    }
  }

  // ── sending ────────────────────────────────────────────────────────────────
  private sendNote(conn: Conn, n: Note) {
    this.send(conn, {
      type: 'teammate_note',
      session_id: n.session_id,
      note_id: n.note_id,
      revision: n.revision,
      sender: { name: n.sender_name },
      recipient_presenter_id: n.recipient_presenter_id,
      text: n.text,
      sent_wall: new Date(n.created_at).toISOString(),
    })
  }

  private sendWithdrawn(conn: Conn, n: Note) {
    this.send(conn, { type: 'teammate_note_withdrawn', session_id: n.session_id, note_id: n.note_id, ...(n.state === 'expired' ? { reason: 'expired' } : {}) })
  }

  private send(conn: Conn, body: { type: string } & Record<string, unknown>) {
    if (conn.ws.readyState !== conn.ws.OPEN) return
    conn.ws.send(JSON.stringify({ v: RELAY_VERSION, msg_id: `ns-${this.prefix}-${++this.counter}`, ...body }))
    this.sent[body.type] = (this.sent[body.type] ?? 0) + 1
  }

  private fail(conn: Conn, reason: string, code = 4400) {
    this.opts.log(`[relay] refused: ${reason}`)
    this.send(conn, { type: 'relay_error', reason })
    conn.ws.close(code, reason.slice(0, 120))
  }
}


/** Light validation; returns the message or why it was refused. */
export function parseInbound(m: unknown): Inbound | string {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'not an object'
  const o = m as Record<string, unknown>
  if (o.v !== RELAY_VERSION) return `unsupported relay version ${String(o.v)}`
  if (typeof o.msg_id !== 'string' || !o.msg_id) return 'missing msg_id'
  const str = (k: string) => typeof o[k] === 'string' && (o[k] as string).length > 0 && (o[k] as string).length <= 200
  switch (o.type) {
    case 'relay_hello':
      if (!str('talk_id') || !str('session_id') || !str('app_token')) return 'relay_hello needs talk_id, session_id and app_token'
      return o as unknown as Inbound
    case 'note_state':
      if (!str('session_id') || !str('note_id') || typeof o.revision !== 'number') return 'note_state needs session_id, note_id and revision'
      if (!APP_STATES.includes(o.state as AppState)) return `note_state.state must be one of ${APP_STATES.join(', ')}`
      return o as unknown as Inbound
    case 'session_closed':
      if (!str('session_id')) return 'session_closed needs session_id'
      return o as unknown as Inbound
    default:
      return `unknown type ${String(o.type)}`
  }
}

export type { NoteState }
