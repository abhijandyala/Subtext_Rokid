// Plays a scripted talk through the real live pipeline: synthetic audio goes
// through the same VAD and pause detector as the microphone; the transcript
// comes from the script. No glasses, phone, Telegram or network needed.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { AbhiToAdhvik, AdhvikToAbhi, SessionReview, SessionStart, SpeakerLabel } from '../contract'
import { CONTRACT_VERSION, encodeAudioFrame, decodeAudioFrame, msToSamples } from '../contract'
import type { Answerer } from '../live/answer'
import { LiveSession, fmtMs, type SemanticMatcher } from '../live/session'
import { sessionSettings } from '../live/settings'
import { ScriptedTranscriber, type ScriptLine, type Transcriber } from '../live/transcriber'
import { TalkStore, type PrepMessage } from '../prep/talk-store'

export interface ReplayScript {
  name: string
  description?: string
  /** Path (relative to this file) of a fixture with prep messages. */
  talk: string
  /** Extra prep messages applied after the talk fixture (corrections, revisions). */
  prep?: PrepMessage[]
  lines: Array<{ at: number; dur: number; text: string; speaker?: SpeakerLabel }>
  /** Seconds. Teammate notes, wearer taps, mic loss. */
  events?: Array<
    | { at: number; note: { id: string; text: string; from: string; revision?: number } }
    | { at: number; tap: 'dismiss' | 'recall' }
    | { at: number; prep: PrepMessage }
    | { at: number; handoff: { name: string; presenter_id?: string } }
  >
  /** Audio missing (frames never arrive) for these spans, in seconds. */
  gaps?: Array<{ from: number; to: number }>
  end_at: number
}

export interface ReplayResult {
  out: Array<{ t_ms: number; msg: AdhvikToAbhi }>
  /** Telegram notes fed in, so traces carry the note that note_spoken refers to. */
  notes: Array<{ t_ms: number; msg: AbhiToAdhvik }>
  session: LiveSession
  review: SessionReview
  timeline: string[]
}

const FRAME_MS = 100

/** Deterministic noise: speech-like energy for speech, a quiet room otherwise. */
function synthFrame(speech: boolean, seed: number): Uint8Array {
  const n = msToSamples(FRAME_MS)
  const buf = new Uint8Array(n * 2)
  const view = new DataView(buf.buffer)
  let x = seed * 2654435761
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    const r = (x / 0x7fffffff) * 2 - 1
    view.setInt16(i * 2, Math.round(r * (speech ? 3500 : 60)), true)
  }
  return buf
}

export function loadScript(path: string): ReplayScript {
  const script = JSON.parse(readFileSync(path, 'utf8')) as ReplayScript
  script.talk = resolve(dirname(path), script.talk)
  return script
}

export async function runReplay(
  script: ReplayScript,
  opts: {
    print?: (line: string) => void
    semantic?: SemanticMatcher | null
    transcriber?: Transcriber
    sessionId?: string
    settings?: unknown
    answerer?: Answerer | null
    answerBudgetMs?: number
    /** Called before each 100 ms frame and awaited (tests: let a model answer land mid-talk). */
    tick?: (t_ms: number, session: LiveSession) => unknown
  } = {},
): Promise<ReplayResult> {
  const print = opts.print ?? (() => {})
  const store = new TalkStore('replay')
  const talk = JSON.parse(readFileSync(script.talk, 'utf8')) as { messages: PrepMessage[] }
  for (const m of [...talk.messages, ...(script.prep ?? [])]) store.apply(m)
  const talk_id = store.prepared.talk_id

  const lines: ScriptLine[] = script.lines.map(l => ({ start_ms: l.at * 1000, end_ms: (l.at + l.dur) * 1000, text: l.text, speaker: l.speaker ?? 'wearer' }))
  const transcriber = opts.transcriber ?? new ScriptedTranscriber(lines)
  const out: ReplayResult['out'] = []
  const notes: ReplayResult['notes'] = []
  const timeline: string[] = []
  let session!: LiveSession
  const say = (line: string) => {
    timeline.push(line)
    print(line)
  }
  const start: SessionStart = {
    v: CONTRACT_VERSION,
    type: 'session_start',
    msg_id: 'replay-start',
    talk_id,
    session_id: opts.sessionId ?? `replay-${script.name}`,
    started_wall: new Date(0).toISOString(),
    audio: { encoding: 's16le', sample_rate: 16000, channels: 1 },
    mic_source: 'glasses',
  }
  // As the server does: settings mapped and normalized; none means today's behaviour.
  const tuned = sessionSettings(opts.settings)
  session = new LiveSession({
    start,
    store,
    transcriber,
    ...(tuned ? { pause: tuned.pause, vad: tuned.vad, cues: tuned.cues } : {}),
    semantic: opts.semantic ?? null,
    answerer: opts.answerer ?? null,
    ...(opts.answerBudgetMs !== undefined ? { answerBudgetMs: opts.answerBudgetMs } : {}),
    send: msg => {
      out.push({ t_ms: Math.round(session?.audioMs ?? 0), msg })
      say(describe(session?.audioMs ?? 0, msg))
    },
  })
  await session.start()

  const events = [...(script.events ?? [])].sort((a, b) => a.at - b.at)
  let nextEvent = 0
  let seq = 0
  let segment = 0
  let inGap = false
  const inc = (msg: AbhiToAdhvik) => session.handleMessage(msg)
  for (let t = 0; t < script.end_at * 1000; t += FRAME_MS) {
    if (opts.tick) await opts.tick(t, session)
    while (nextEvent < events.length && events[nextEvent].at * 1000 <= t) {
      const ev = events[nextEvent++]
      if ('note' in ev) {
        say(`${fmtMs(t)}  ← telegram  ${ev.note.from}: "${ev.note.text}"`)
        const noteMsg: AbhiToAdhvik = { v: 0, type: 'teammate_note', msg_id: `rp-note-${ev.note.id}-${ev.note.revision ?? 1}`, session_id: start.session_id, note_id: ev.note.id, revision: ev.note.revision ?? 1, sender: { name: ev.note.from }, recipient_presenter_id: store.prepared.wearer_presenter_id ?? 'wearer', text: ev.note.text, sent_wall: new Date(t).toISOString() }
        notes.push({ t_ms: t, msg: noteMsg })
        inc(noteMsg)
      } else if ('handoff' in ev) {
        say(`${fmtMs(t)}  ← telegram  ${ev.handoff.name}: /next (taking over)`)
        inc({ v: 0, type: 'teammate_handoff', msg_id: `rp-handoff-${t}`, session_id: start.session_id, name: ev.handoff.name, ...(ev.handoff.presenter_id ? { presenter_id: ev.handoff.presenter_id } : {}), sent_wall: new Date(t).toISOString() })
      } else if ('tap' in ev) {
        const cue = [...session.cueHistory].reverse().find(c => c.slot === 'main' && c.shown_pause && (ev.tap === 'recall' || !c.cleared))
        say(`${fmtMs(t)}  ← wearer   ${ev.tap === 'dismiss' ? 'single tap' : 'double tap'}${cue ? ` on ${cue.cue_id}` : ''}`)
        if (cue) inc({ v: 0, type: 'ui_feedback', msg_id: `rp-tap-${t}`, session_id: start.session_id, cue_id: cue.cue_id, action: ev.tap, at_ms: t })
      } else {
        say(`${fmtMs(t)}  ← phone    ${ev.prep.type}`)
        store.apply(ev.prep)
      }
    }
    const gap = script.gaps?.find(g => t >= g.from * 1000 && t < g.to * 1000)
    if (gap) {
      if (!inGap) say(`${fmtMs(t)}  ✕ audio   frames stop (mic lost)`)
      inGap = true
      continue
    }
    if (inGap) {
      say(`${fmtMs(t)}  ✓ audio   frames resume`)
      segment += 1
      inGap = false
    }
    const speech = lines.some(l => t + FRAME_MS / 2 >= l.start_ms && t + FRAME_MS / 2 < l.end_ms)
    const role = lines.find(l => t >= l.start_ms && t < l.end_ms)?.speaker === 'other' ? 'other' : 'self'
    const frame = encodeAudioFrame({ source: 'glasses', speakerRole: speech ? role : 'unknown', direction: null, segmentId: segment, seq: seq++, sampleOffset: msToSamples(t), capturedMs: t }, synthFrame(speech, seq))
    session.handleAudio(decodeAudioFrame(frame))
  }
  say(`${fmtMs(script.end_at * 1000)}  ← phone    session_end`)
  inc({ v: 0, type: 'session_end', msg_id: 'replay-end', session_id: start.session_id, ended_wall: new Date(script.end_at * 1000).toISOString(), at_ms: script.end_at * 1000 })
  const review = await session.end()
  return { out, notes, session, review, timeline }
}

export function describe(atMs: number, m: AdhvikToAbhi): string {
  const t = `${fmtMs(atMs)}  → `
  switch (m.type) {
    case 'pause_start':
      return `${t}pause_start ${m.pause_id} (turn ${m.turn_id})`
    case 'pause_end':
      return `${t}pause_end   ${m.pause_id}`
    case 'transcript_update':
      return m.final ? `${t}heard       [${m.speaker}, turn ${m.turn_id}] "${m.text}"` : `${t}partial     "${m.text}"`
    case 'cue_show':
    case 'cue_update': {
      const src = m.sources[0]
      const ev = src ? `  ← ${src.source_id}@${src.revision} ${src.ref}${src.excerpt ? `: "${src.excerpt.slice(0, 60)}"` : ''}` : ''
      return `${t}${m.type.padEnd(11)} ${m.cue_id} ${m.kind} | ${m.label} | "${m.text}"${m.pause_id ? ` (now, ${m.pause_id})` : ' (held)'}${ev}`
    }
    case 'cue_clear':
      return `${t}cue_clear   ${m.cue_id} ${m.reason}${m.evidence_utterance_id ? ` by ${m.evidence_utterance_id}` : ''}`
    case 'note_spoken':
      return `${t}note_spoken ${m.note_id} by ${m.evidence_utterance_id}`
    case 'service_status':
      return `${t}service     ${m.state}${m.reason ? ` (${m.reason})` : ''}`
    case 'session_clock':
      return `${t}clock       ${m.phase} ${fmtMs(m.elapsed_ms)}${m.time_limit_s ? ` of ${m.time_limit_s} s` : ''}${m.phase_started_ms !== undefined ? ` (Q&A from ${fmtMs(m.phase_started_ms)})` : ''}`
    case 'question_asked':
      return `${t}question    ${m.question_id} "${m.text}" → ${m.answer ? `"${m.answer}" (${m.answer_source})` : 'no answer'}${m.forward ? ', ask the team' : ''}`
    case 'session_review':
      return `${t}review      ${m.transcript.length} utterances, ${m.review.missed_points.length} missed, ${m.review.open_questions.length} open questions`
    default:
      return `${t}${m.type}`
  }
}

/** Abhi's fake-gateway scenario format, so his app can replay real service output. */
export function toScenarioJsonl(result: ReplayResult, note: string): string {
  const rows: string[] = [JSON.stringify({ note })]
  const lines = [...result.out.map(o => ({ ...o, from: 'adhvik' })), ...result.notes.map(n => ({ ...n, from: 'telegram' }))].sort((a, b) => a.t_ms - b.t_ms)
  for (const { t_ms, msg, from } of lines) {
    if (msg.type === 'transcript_update' && !msg.final) continue
    const bound = JSON.parse(JSON.stringify(msg).replaceAll(JSON.stringify(result.session.session_id), '"$SESSION"'))
    rows.push(JSON.stringify({ t_ms, from, msg: bound }))
  }
  return `${rows.join('\n')}\n`
}
