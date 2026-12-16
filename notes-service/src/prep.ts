// Section 3 (P1): the speaker's prep, relayed to Adhvik's service in the
// contract's shapes (docs/contract.md §4), and what comes back.
//
// Fact boundary (T9): this is the ONLY module that builds talk_upsert,
// source_upsert, source_remove or correction_confirmed, and only the phone API
// (owner token) calls it. Nothing a teammate can reach (bot, relay, pairing,
// cards) imports it; tests/security.test.ts checks both.
//
// Results are kept only while they match the talk as it is now: a prep result
// or conflict list whose `basis` names an old revision, or a removed source,
// is never shown (PRD p.6: replacing or removing a source retires what was
// built from it).
import { createHash, randomBytes } from 'node:crypto'
import WebSocket from 'ws'
import type { Correction, Store } from './store.ts'

type Basis = Array<{ source_id: string; revision: number }>
type Msg = Record<string, unknown> & { type: string; msg_id: string }
const short = (s: string) => createHash('sha256').update(s).digest('base64url').slice(0, 12)

// ── messages to Adhvik ──────────────────────────────────────────────────────
export function talkUpsert(store: Store, talkId: string): Msg | null {
  const talk = store.getTalk(talkId)
  if (!talk) return null
  const team = store.listPresenters(talkId).map(p => ({ presenter_id: p.presenter_id, name: p.name, ...(p.sections?.length ? { sections: p.sections } : {}) }))
  const wearer = talk.wearer_presenter_id ?? store.listPresenters(talkId).find(p => p.wears_glasses)?.presenter_id ?? team[0]?.presenter_id ?? ''
  const budgets = talk.time_limit_s && talk.section_budgets.length ? { section_budgets: talk.section_budgets } : {}
  const body = { talk_id: talkId, title: talk.title, ...(talk.time_limit_s ? { time_limit_s: talk.time_limit_s } : {}), ...budgets, team, wearer_presenter_id: wearer }
  return { v: 0, type: 'talk_upsert', msg_id: `tu-${talkId}-${short(JSON.stringify(body))}`, ...body }
}

export function sourceUpsert(store: Store, sourceId: string): Msg | null {
  const s = store.getSource(sourceId)
  if (!s || !s.active) return null
  return {
    v: 0,
    type: 'source_upsert',
    msg_id: `su-${s.source_id}-r${s.revision}`,
    talk_id: s.talk_id,
    source_id: s.source_id,
    revision: s.revision,
    name: s.name,
    format: s.format,
    units: store.units(s.source_id, s.revision),
  }
}

export function sourceRemove(store: Store, sourceId: string): Msg | null {
  const s = store.getSource(sourceId)
  if (!s || s.active) return null
  return { v: 0, type: 'source_remove', msg_id: `sr-${s.source_id}-r${s.revision}`, talk_id: s.talk_id, source_id: s.source_id }
}

export function correctionConfirmed(c: Correction): Msg {
  return {
    v: 0,
    type: 'correction_confirmed',
    msg_id: `cc-${c.correction_id}`,
    talk_id: c.talk_id,
    correction_id: c.correction_id,
    ...(c.conflict_id ? { conflict_id: c.conflict_id } : {}),
    // Proposed contract addition (open decision 4): a correction to one point of the outline.
    ...(c.point_id ? { point_id: c.point_id } : {}),
    resolution: c.resolution,
    ...(c.option_index !== null ? { option_index: c.option_index } : {}),
    ...(c.value !== null ? { value: c.value } : {}),
    author: { presenter_id: c.author_presenter_id, via: c.via },
    confirmed_wall: new Date(c.at).toISOString(),
  }
}

/** Everything Adhvik needs to rebuild a talk, in order: used after every (re)connect. */
export function talkState(store: Store, talkId: string): Msg[] {
  const out: Msg[] = []
  const tu = talkUpsert(store, talkId)
  if (tu) out.push(tu)
  for (const s of store.listSources(talkId, { all: true })) {
    const m = s.active ? sourceUpsert(store, s.source_id) : sourceRemove(store, s.source_id)
    if (m) out.push(m)
  }
  for (const c of store.corrections(talkId)) out.push(correctionConfirmed(c))
  return out
}

// ── what comes back ─────────────────────────────────────────────────────────
const sameBasis = (a: Basis, b: Basis) =>
  a.length === b.length && a.every(x => b.some(y => y.source_id === x.source_id && y.revision === x.revision))

/** Keep a result only if it is about the talk's current material. Returns why not, or null. */
export function acceptResult(store: Store, msg: Record<string, unknown>): string | null {
  const talkId = typeof msg.talk_id === 'string' ? msg.talk_id : ''
  if (!store.getTalk(talkId)) return 'unknown talk'
  const basis = Array.isArray(msg.basis) ? (msg.basis as Basis) : null
  if (!basis) return 'no basis'
  if (!sameBasis(basis, store.basis(talkId))) return 'based on old or removed material'
  store.putInbox(talkId, msg.type as 'prep_result' | 'conflicts', msg, msg.simulated === true)
  return null
}

export type CorrectionStatus = 'saved' | 'sent' | 'in_use' | 'replaced'

/** What the phone shows on its prep screens (P4, P5). */
export function prepView(store: Store, talkId: string, assistant: AssistantState) {
  const basis = store.basis(talkId)
  const valid = (type: 'prep_result' | 'conflicts') => {
    const got = store.getInbox(talkId, type)
    return got && sameBasis((got.body.basis as Basis) ?? [], basis) ? got : undefined
  }
  const prep = valid('prep_result')
  const conflicts = valid('conflicts')
  // Proposed contract addition: the result lists which corrections it already applies.
  const applied = new Set((prep?.body.applied_corrections as string[] | undefined) ?? [])
  const all = store.corrections(talkId)
  const latestVersion = new Map<string, number>()
  for (const c of all) latestVersion.set(c.target, Math.max(latestVersion.get(c.target) ?? 0, c.version))
  const corrections = all.map(c => ({
    ...c,
    status: (latestVersion.get(c.target)! > c.version ? 'replaced' : applied.has(c.correction_id) ? 'in_use' : c.sent_at ? 'sent' : 'saved') as CorrectionStatus,
  }))
  const decision = (target: string) => corrections.filter(c => c.target === target).at(-1)
  const conflictList = ((conflicts?.body.conflicts as Array<Record<string, unknown>> | undefined) ?? []).map(c => {
    const d = decision(`conflict:${String(c.conflict_id)}`)
    return { ...c, version: d?.version ?? 0, decision: d ?? null }
  })
  return {
    assistant,
    /** The conflicts list is about the current material (so a conflict missing from it is really gone). */
    conflicts_current: !!conflicts,
    /** Material exists but no result about its current version has arrived yet. */
    pending: basis.length > 0 && !prep,
    simulated: !!(prep?.simulated || conflicts?.simulated),
    prep: prep?.body ?? null,
    conflicts: conflictList,
    unresolved: conflictList.filter(c => !c.decision).length,
    corrections,
  }
}

// ── the link to Adhvik's service ────────────────────────────────────────────
export type AssistantState = 'connected' | 'offline' | 'off'

/**
 * One WebSocket client to Adhvik's prep endpoint (contract §2: prep may share
 * the session socket or use its own; this is its own). On every (re)connect it
 * replays each talk's full state with stable msg_ids, so the receiver can
 * dedupe, and nothing needs an outbox. Results go through `acceptResult`.
 */
export class PrepLink {
  private ws: WebSocket | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private backoff = 250
  private stopped = false
  private seen = new Set<string>()
  state: AssistantState

  constructor(
    private readonly url: string | null,
    private readonly store: Store,
    private readonly log: (line: string) => void,
    private readonly onReview?: (sessionId: string) => void,
    /** Rokid Step 3: the speech service's token, sent as `Authorization: Bearer`. Unset = no header. */
    private readonly token?: string,
  ) {
    this.state = url ? 'offline' : 'off'
  }

  start() {
    if (this.url) this.connect()
  }

  stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.ws?.terminate()
  }

  talkChanged(talkId: string) {
    const m = talkUpsert(this.store, talkId)
    if (m) this.send(m)
  }
  sourceChanged(sourceId: string) {
    const m = sourceUpsert(this.store, sourceId) ?? sourceRemove(this.store, sourceId)
    if (m) this.send(m)
  }
  correctionAdded(c: Correction) {
    if (this.send(correctionConfirmed(c))) this.store.markCorrectionSent(c.correction_id)
    this.onChange?.(c.talk_id)
  }

  /** Something the speaker sees changed for this talk (a result, a decision's status). Section 4's cards follow it. */
  onChange?: (talkId: string) => void

  /** Whether the connected assistant is the simulated stand-in (null until it has sent a result). */
  simulated: boolean | null = null

  /** Phone app plan §6: speech-service's device_status, as it arrives (the glasses relay keeps it). */
  onDeviceStatus?: (m: Record<string, unknown>) => void
  /** Phone app plan §6: anything speech-service mirrors to controllers about a session (cues, pauses,
   *  status, the review). Called after a review is stored. */
  onSessionMessage?: (m: Record<string, unknown> & { session_id: string }) => void
  /** The link dropped: whatever device_status said is no longer known. */
  onDisconnect?: () => void

  /** Phone app plan §6: device_start, device_end, lens_action. False when the link is down. */
  sendDevice(m: Msg): boolean {
    return this.send(m)
  }

  private send(m: Msg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false // sent on the next connect's replay
    this.ws.send(JSON.stringify(m))
    return true
  }

  private connect() {
    if (this.stopped || !this.url) return
    const ws = new WebSocket(this.url, this.token ? { headers: { authorization: `Bearer ${this.token}` } } : undefined)
    this.ws = ws
    ws.on('open', () => {
      this.backoff = 250
      this.state = 'connected'
      this.simulated = null // learned from the first result on this connection
      this.log(`[prep] connected to the assistant`)
      // Phone app plan §6: this socket also controls the glasses (device_status and the mirror come back on it).
      ws.send(JSON.stringify({ v: 0, type: 'controller_hello', msg_id: `ch-${randomBytes(6).toString('base64url')}`, name: 'notes-service' }))
      for (const t of this.store.listTalks()) {
        for (const m of talkState(this.store, t.talk_id)) {
          ws.send(JSON.stringify(m))
          if (m.type === 'correction_confirmed') this.store.markCorrectionSent(String(m.correction_id))
        }
        this.onChange?.(t.talk_id)
      }
    })
    ws.on('message', data => this.receive(data.toString()))
    ws.on('error', () => {}) // 'close' follows and handles it
    ws.on('close', () => {
      if (this.ws === ws) this.ws = null
      if (this.state === 'connected') this.log('[prep] assistant disconnected; retrying')
      this.state = this.url ? 'offline' : 'off'
      this.onDisconnect?.()
      if (this.stopped) return
      this.timer = setTimeout(() => this.connect(), this.backoff)
      this.backoff = Math.min(this.backoff * 2, 5000)
    })
  }

  private receive(raw: string) {
    let m: Record<string, unknown>
    try {
      m = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return this.log('[prep] ignored a message that is not JSON')
    }
    const id = String(m.msg_id ?? '')
    if (!id || this.seen.has(id)) return
    this.seen.add(id)
    if (this.seen.size > 5000) this.seen = new Set([...this.seen].slice(-2500))
    if (m.type === 'prep_result' || m.type === 'conflicts' || m.type === 'session_review') this.simulated = m.simulated === true
    if (m.type === 'prep_result' || m.type === 'conflicts') {
      const why = acceptResult(this.store, m)
      this.log(why ? `[prep] ${m.type} for ${String(m.talk_id)} dropped: ${why}` : `[prep] ${m.type} for ${String(m.talk_id)} stored`)
      if (!why) this.onChange?.(String(m.talk_id))
    } else if (m.type === 'session_review') {
      const sid = String(m.session_id ?? '')
      if (!this.store.getSession(sid)) return this.log(`[prep] review for unknown session ${sid} dropped`)
      this.store.putReview(sid, m, m.simulated === true)
      this.log(`[prep] review for ${sid} stored`)
      this.onReview?.(sid)
      this.onSessionMessage?.({ ...m, session_id: sid })
    } else if (m.type === 'device_status') {
      this.onDeviceStatus?.(m)
    } else if (typeof m.session_id === 'string' && m.session_id) {
      this.onSessionMessage?.(m as Record<string, unknown> & { session_id: string })
    }
  }
}
