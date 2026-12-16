// Speech-to-text behind one interface: Deepgram streaming for live audio, a
// scripted transcriber for replays and tests.
import WebSocket from 'ws'
import type { SpeakerLabel } from '../contract'
import { SAMPLE_RATE } from '../contract'

export interface TranscriptEvent {
  utterance_id: string
  text: string
  final: boolean
  start_ms: number
  end_ms: number
  /** Known only in scripted replays; live speakers come from the SDK hints. */
  speaker?: SpeakerLabel
}

export type ServiceState = 'ok' | 'degraded' | 'down'

export interface Transcriber {
  readonly name: string
  onEvent: (e: TranscriptEvent) => void
  onStatus: (state: ServiceState, reason?: string) => void
  start(): Promise<void>
  /** PCM s16le 16 kHz mono that starts at `atMs` on the session timeline. */
  push(pcm: Uint8Array, atMs: number): void
  /** Audio is missing from here; flush what was heard before it. */
  gap(atMs: number): void
  /** A pause just started: finalize the current words now instead of waiting for endpointing. */
  flush?(): void
  /** Flush remaining text and close. */
  finish(): Promise<void>
}

// ---------------------------------------------------------------------------
// Scripted: emits partial and final text as the audio clock passes each line.
// ---------------------------------------------------------------------------

export interface ScriptLine {
  start_ms: number
  end_ms: number
  text: string
  speaker: SpeakerLabel
}

export class ScriptedTranscriber implements Transcriber {
  readonly name = 'scripted'
  onEvent: (e: TranscriptEvent) => void = () => {}
  onStatus: (state: ServiceState, reason?: string) => void = () => {}
  private sentWords = new Map<number, number>()
  private finals = new Set<number>()
  private clock = 0

  constructor(
    private lines: ScriptLine[],
    private opts: { finalLagMs: number; partialEveryMs: number } = { finalLagMs: 250, partialEveryMs: 300 },
  ) {}

  async start() {}

  push(pcm: Uint8Array, atMs: number) {
    this.advance(atMs + (pcm.byteLength / 2 / SAMPLE_RATE) * 1000)
  }

  gap(atMs: number) {
    this.advance(atMs)
  }

  async finish() {
    this.advance(Number.MAX_SAFE_INTEGER)
  }

  private advance(toMs: number) {
    this.clock = Math.max(this.clock, toMs)
    this.lines.forEach((line, i) => {
      if (this.finals.has(i)) return
      const id = `u-${i + 1}`
      const words = line.text.split(/\s+/)
      if (this.clock >= line.end_ms + this.opts.finalLagMs) {
        this.finals.add(i)
        this.onEvent({ utterance_id: id, text: line.text, final: true, start_ms: line.start_ms, end_ms: line.end_ms, speaker: line.speaker })
        return
      }
      if (this.clock <= line.start_ms) return
      const elapsed = Math.min(this.clock, line.end_ms) - line.start_ms
      const steps = Math.floor(elapsed / this.opts.partialEveryMs)
      const n = Math.min(words.length, Math.max(1, Math.round((steps * this.opts.partialEveryMs * words.length) / Math.max(1, line.end_ms - line.start_ms))))
      if (n > (this.sentWords.get(i) ?? 0)) {
        this.sentWords.set(i, n)
        const end = line.start_ms + Math.round(((line.end_ms - line.start_ms) * n) / words.length)
        // Partials carry no punctuation, like a real recognizer mid-sentence
        this.onEvent({ utterance_id: id, text: words.slice(0, n).join(' ').replace(/[.?!]$/, ''), final: false, start_ms: line.start_ms, end_ms: end, speaker: line.speaker })
      }
    })
  }
}

// ---------------------------------------------------------------------------
// Deepgram streaming (nova-3). Interim results for fast partials, endpointing
// for utterance ends. Only received audio is sent, so stream time is mapped
// back to the session timeline segment by segment.
// ---------------------------------------------------------------------------

interface DgWord {
  word: string
  punctuated_word?: string
  start: number
  end: number
}
interface DgResults {
  type: 'Results'
  start: number
  duration: number
  is_final: boolean
  speech_final: boolean
  channel: { alternatives: Array<{ transcript: string; words: DgWord[] }> }
}

export class DeepgramTranscriber implements Transcriber {
  readonly name = 'deepgram'
  onEvent: (e: TranscriptEvent) => void = () => {}
  onStatus: (state: ServiceState, reason?: string) => void = () => {}
  private ws: WebSocket | null = null
  private segments: Array<{ streamMs: number; sessionMs: number }> = []
  private streamSamples = 0
  private nextSessionMs: number | null = null
  private finals: Array<{ text: string; start: number; end: number }> = []
  private utterance = 0
  private keepAlive: NodeJS.Timeout | null = null
  private lastSend = 0
  private closing = false
  private queue: Uint8Array[] = []
  /** Failed or dropped connections in a row (reset when one opens). */
  private failures = 0
  private retryTimer: NodeJS.Timeout | null = null
  private openedAt = 0

  constructor(
    private apiKey: string,
    private log: (l: string) => void = () => {},
    private model = process.env.DEEPGRAM_MODEL ?? 'nova-3',
    /** This talk's names and rare terms (Nova-3 keyterm prompting), so they're heard as written. */
    private keyterms: string[] = [],
    /** Rokid Step 3 (card 11): reconnect backoff and its limit, and the endpoint (tests). */
    private opts: { url?: string; retryMs?: number; maxRetryMs?: number; maxRetries?: number; stableMs?: number } = {},
  ) {}

  /** After a drop: wait 1 s, 2 s, 4 s… up to 30 s, and give up after DEEPGRAM_MAX_RECONNECTS (default 8)
   *  failures in a row, so a broken key or an outage never turns into a reconnect loop for the rest of the
   *  session. The session goes on without transcription (pauses and section cues still work). Never after
   *  finish(): a session that has ended must not open a new Deepgram stream. */
  private scheduleReconnect() {
    if (this.closing || this.retryTimer) return
    this.failures += 1
    const max = this.opts.maxRetries ?? Number(process.env.DEEPGRAM_MAX_RECONNECTS ?? 8)
    if (this.failures > max) {
      this.log(`[stt] deepgram: ${max} reconnects failed; giving up for this session`)
      this.onStatus('down', 'transcription unavailable')
      return
    }
    const delay = Math.min(this.opts.maxRetryMs ?? 30_000, (this.opts.retryMs ?? 1000) * 2 ** (this.failures - 1))
    this.onStatus('degraded', 'transcription reconnecting')
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (this.closing) return
      void this.start().catch(() => {}) // a failed attempt closes too, and that schedules the next one
    }, delay)
    this.retryTimer.unref?.()
  }

  start(): Promise<void> {
    if (this.closing) return Promise.resolve()
    const params = new URLSearchParams({
      model: this.model,
      encoding: 'linear16',
      sample_rate: String(SAMPLE_RATE),
      channels: '1',
      interim_results: 'true',
      punctuate: 'true',
      smart_format: 'true',
      endpointing: '300',
      utterance_end_ms: '1000',
      vad_events: 'true',
      // Keep "um" and "uh" in the transcript so the review can count them; cue matching strips
      // them first (text/normalize.ts stripFillers).
      filler_words: 'true',
      // S7 (PRD p.23, minimize exposure): opted-out audio is kept only while it is processed and is
      // never used for Deepgram's model improvement. DEEPGRAM_MIP_OPT_OUT=false turns this off.
      ...(process.env.DEEPGRAM_MIP_OPT_OUT === 'false' ? {} : { mip_opt_out: 'true' }),
    })
    if (this.model.startsWith('nova-3')) for (const k of this.keyterms) params.append('keyterm', k)
    if (this.keyterms.length) this.log(`[stt] ${this.keyterms.length} keyterms for this talk`)
    // Each connection is a fresh stream clock.
    this.segments = []
    this.streamSamples = 0
    this.nextSessionMs = null
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${this.opts.url ?? 'wss://api.deepgram.com/v1/listen'}?${params}`, { headers: { Authorization: `Token ${this.apiKey}` } })
      this.ws = ws
      ws.on('open', () => {
        if (this.closing) {
          ws.terminate()
          return resolve()
        }
        this.openedAt = Date.now()
        this.onStatus('ok')
        for (const chunk of this.queue.splice(0)) ws.send(chunk)
        this.keepAlive = setInterval(() => {
          if (Date.now() - this.lastSend > 4000 && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'KeepAlive' }))
        }, 2000)
        resolve()
      })
      ws.on('message', data => this.receive(String(data)))
      ws.on('error', err => {
        this.log(`[stt] deepgram error: ${String(err)}`)
        reject(err)
      })
      ws.on('close', code => {
        if (this.keepAlive) clearInterval(this.keepAlive)
        this.keepAlive = null
        if (this.ws === ws) this.ws = null
        // Only a connection that stayed up a while counts as recovered; one that opens and drops at once doesn't.
        if (this.openedAt && Date.now() - this.openedAt >= (this.opts.stableMs ?? 10_000)) this.failures = 0
        this.openedAt = 0
        if (!this.closing) {
          this.log(`[stt] deepgram closed (${code}); reconnecting`)
          this.flushUtterance()
          this.scheduleReconnect()
        }
      })
    })
  }

  push(pcm: Uint8Array, atMs: number) {
    if (this.nextSessionMs === null || Math.abs(atMs - this.nextSessionMs) > 1) {
      this.segments.push({ streamMs: (this.streamSamples / SAMPLE_RATE) * 1000, sessionMs: atMs })
    }
    const samples = pcm.byteLength / 2
    this.streamSamples += samples
    this.nextSessionMs = atMs + (samples / SAMPLE_RATE) * 1000
    this.lastSend = Date.now()
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(pcm)
    else if (this.queue.length < 300) this.queue.push(pcm)
  }

  gap(_atMs?: number) {
    // Ask for everything heard so far; the next push opens a new segment.
    this.flush()
    this.nextSessionMs = null
  }

  flush() {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'Finalize' }))
  }

  async finish() {
    this.closing = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      ws?.terminate() // still connecting: don't leave it to open after the session
      this.flushUtterance()
      return
    }
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => resolve(), 3000)
      ws.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
      ws.send(JSON.stringify({ type: 'CloseStream' }))
    })
    this.flushUtterance()
    ws.terminate()
  }

  private toSession(streamSec: number): number {
    const ms = streamSec * 1000
    let seg = this.segments[0] ?? { streamMs: 0, sessionMs: 0 }
    for (const s of this.segments) if (s.streamMs <= ms + 1) seg = s
    return Math.round(seg.sessionMs + (ms - seg.streamMs))
  }

  private receive(raw: string) {
    let msg: { type?: string }
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (msg.type === 'UtteranceEnd') return this.flushUtterance()
    if (msg.type !== 'Results') return
    const r = msg as DgResults
    const alt = r.channel.alternatives[0]
    const text = alt?.transcript?.trim() ?? ''
    const start = alt?.words?.[0]?.start ?? r.start
    const end = alt?.words?.at(-1)?.end ?? r.start + r.duration
    if (r.is_final) {
      if (text) this.finals.push({ text, start, end })
      if (r.speech_final) this.flushUtterance()
      else if (this.finals.length) this.emit(false)
    } else if (text) {
      this.emit(false, { text, start, end })
    }
  }

  private emit(final: boolean, interim?: { text: string; start: number; end: number }) {
    const parts = interim ? [...this.finals, interim] : this.finals
    if (!parts.length) return
    this.onEvent({
      utterance_id: `u-${this.utterance + 1}`,
      text: parts.map(p => p.text).join(' '),
      final,
      start_ms: this.toSession(parts[0].start),
      end_ms: this.toSession(parts[parts.length - 1].end),
    })
  }

  private flushUtterance() {
    if (!this.finals.length) return
    this.emit(true)
    this.finals = []
    this.utterance += 1
  }
}
