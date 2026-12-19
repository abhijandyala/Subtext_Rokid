// Lightweight runtime checks for JSON messages arriving from the other side.
// Not a full schema: it rejects messages that would break our state machine
// (wrong version, unknown type, missing required fields) and says why.
import { CONTRACT_VERSION, type AdhvikToAbhi, type ContractMessage, type MessageType } from './events'

type FieldKind = 'string' | 'number' | 'boolean' | 'array' | 'object'
type Spec = Record<string, FieldKind>

const SESSION: Spec = { session_id: 'string' }

const REQUIRED: Record<MessageType, Spec> = {
  // Abhi → Adhvik
  talk_upsert: { talk_id: 'string', title: 'string', team: 'array', wearer_presenter_id: 'string' },
  source_upsert: { talk_id: 'string', source_id: 'string', revision: 'number', name: 'string', format: 'string', units: 'array' },
  source_remove: { talk_id: 'string', source_id: 'string' },
  correction_confirmed: { talk_id: 'string', correction_id: 'string', resolution: 'string', author: 'object', confirmed_wall: 'string' },
  session_start: { talk_id: 'string', ...SESSION, started_wall: 'string', audio: 'object', mic_source: 'string' },
  capture_gap: { ...SESSION, from_ms: 'number', to_ms: 'number', reason: 'string' },
  capture_status: { ...SESSION, state: 'string', at_ms: 'number' },
  ui_feedback: { ...SESSION, cue_id: 'string', action: 'string', at_ms: 'number' },
  teammate_note: { ...SESSION, note_id: 'string', revision: 'number', sender: 'object', recipient_presenter_id: 'string', text: 'string', sent_wall: 'string' },
  teammate_note_withdrawn: { ...SESSION, note_id: 'string' },
  teammate_handoff: { ...SESSION, name: 'string', sent_wall: 'string' },
  session_end: { ...SESSION, ended_wall: 'string', at_ms: 'number' },
  // Adhvik → Abhi
  prep_result: { talk_id: 'string', basis: 'array', sections: 'array', unreadable: 'array' },
  conflicts: { talk_id: 'string', basis: 'array', conflicts: 'array' },
  pause_start: { ...SESSION, pause_id: 'string', at_ms: 'number', turn_id: 'number' },
  pause_end: { ...SESSION, pause_id: 'string', at_ms: 'number' },
  transcript_update: { ...SESSION, utterance_id: 'string', text: 'string', final: 'boolean', start_ms: 'number', end_ms: 'number', speaker: 'string', turn_id: 'number' },
  cue_show: { ...SESSION, cue_id: 'string', kind: 'string', label: 'string', text: 'string', sources: 'array', turn_id: 'number', recipient_presenter_id: 'string', priority: 'number' },
  cue_update: { ...SESSION, cue_id: 'string', kind: 'string', label: 'string', text: 'string', sources: 'array', turn_id: 'number', recipient_presenter_id: 'string', priority: 'number' },
  cue_clear: { ...SESSION, cue_id: 'string', reason: 'string' },
  // text may be null (clears the line), so it isn't listed.
  next_line: { ...SESSION, line_id: 'string', label: 'string', sources: 'array' },
  session_clock: { ...SESSION, elapsed_ms: 'number', phase: 'string' },
  question_asked: { ...SESSION, question_id: 'string', text: 'string', asked_ms: 'number', speaker: 'string', forward: 'boolean' },
  note_spoken: { ...SESSION, note_id: 'string', evidence_utterance_id: 'string' },
  service_status: { ...SESSION, state: 'string' },
  session_review: { ...SESSION, transcript: 'array', gaps: 'array', review: 'object' },
  // Device relay (Rokid, Dec 16)
  device_hello: { device_id: 'string', agent_version: 'string' },
  controller_hello: {},
  device_start: { talk_id: 'string', ...SESSION, settings: 'object' },
  device_end: { ...SESSION },
  lens_action: { ...SESSION, action: 'string' },
  device_status: { connected: 'boolean' },
  device_replaced: { reason: 'string' },
  note_state: { ...SESSION, note_id: 'string', revision: 'number', state: 'string' },
}

const ADHVIK_TYPES = new Set<MessageType>([
  'prep_result', 'conflicts', 'pause_start', 'pause_end', 'transcript_update',
  'cue_show', 'cue_update', 'cue_clear', 'next_line', 'session_clock', 'question_asked', 'note_spoken', 'service_status', 'session_review',
])

function kindOf(value: unknown): FieldKind | 'missing' | 'other' {
  if (value === undefined || value === null) return 'missing'
  if (Array.isArray(value)) return 'array'
  const t = typeof value
  return t === 'string' || t === 'number' || t === 'boolean' || t === 'object' ? t : 'other'
}

export type ValidationResult<T> = { ok: true; message: T } | { ok: false; error: string }

export function validateMessage(input: unknown): ValidationResult<ContractMessage> {
  if (kindOf(input) !== 'object') return { ok: false, error: 'not a JSON object' }
  const msg = input as Record<string, unknown>
  if (msg.v !== CONTRACT_VERSION) return { ok: false, error: `unsupported contract version ${String(msg.v)}` }
  if (typeof msg.msg_id !== 'string' || msg.msg_id === '') return { ok: false, error: 'missing msg_id' }
  const type = msg.type as MessageType
  const spec = REQUIRED[type]
  if (!spec) return { ok: false, error: `unknown type "${String(msg.type)}"` }
  for (const [field, want] of Object.entries(spec)) {
    const got = kindOf(msg[field])
    if (got !== want) return { ok: false, error: `${type}.${field}: expected ${want}, got ${got}` }
  }
  return { ok: true, message: msg as unknown as ContractMessage }
}

/** For the app's inbound socket: only Adhvik's message types are accepted. */
export function validateInbound(input: unknown): ValidationResult<AdhvikToAbhi> {
  const r = validateMessage(input)
  if (!r.ok) return r
  if (!ADHVIK_TYPES.has(r.message.type)) return { ok: false, error: `"${r.message.type}" is not an inbound message` }
  return { ok: true, message: r.message as AdhvikToAbhi }
}
