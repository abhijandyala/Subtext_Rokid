// Speech activity and the one-second pause rule (PRD p.10), on the AUDIO
// timeline. Missing audio is a fault, never a pause.

export interface VadOptions {
  /** Absolute RMS floor (int16 units) below which nothing counts as speech. */
  minRms: number
  /** Speech must be this many times louder than the tracked noise floor. */
  noiseRatio: number
}

const SUBFRAME_SAMPLES = 320 // 20 ms at 16 kHz

/** Tunable without code changes: VAD_MIN_RMS, VAD_NOISE_RATIO (see `npm run listen` report). */
export function defaultVad(): VadOptions {
  const minRms = Number(process.env.VAD_MIN_RMS)
  const noiseRatio = Number(process.env.VAD_NOISE_RATIO)
  return { minRms: Number.isFinite(minRms) && minRms > 0 ? minRms : 300, noiseRatio: Number.isFinite(noiseRatio) && noiseRatio > 0 ? noiseRatio : 3 }
}

/** RMS of each 20 ms slice, for level reports. */
export function sliceRms(pcm: Int16Array): number[] {
  const out: number[] = []
  for (let start = 0; start < pcm.length; start += SUBFRAME_SAMPLES) {
    const end = Math.min(pcm.length, start + SUBFRAME_SAMPLES)
    let sum = 0
    for (let i = start; i < end; i++) sum += pcm[i] * pcm[i]
    out.push(Math.sqrt(sum / Math.max(1, end - start)))
  }
  return out
}

/** How long after a speech slice the lower "keep talking" threshold applies (hysteresis). */
const HANGOVER_SLICES = 10 // 200 ms

/**
 * Energy VAD with an adaptive noise floor and hysteresis.
 * - Entering speech needs `max(minRms, noise × noiseRatio)`; once speaking, half that keeps it
 *   going, so soft syllables and trailing words aren't mistaken for silence.
 * - The room level is learned only from clearly quiet slices, rising slowly and falling fast.
 *   Quiet speech can never drag the floor (and with it the threshold) upward. Measured on a
 *   real recording: the old tracker climbed from 130 to 476 mid-sentence and caused a false pause.
 */
export class EnergyVad {
  noise = 120
  private slice = 0
  private lastSpeechSlice = -Infinity
  constructor(readonly opts: VadOptions = defaultVad()) {}

  /** Current entry threshold, for reports. */
  get threshold(): number {
    return Math.max(this.opts.minRms, this.noise * this.opts.noiseRatio)
  }

  /** One boolean per 20 ms subframe. */
  classify(pcm: Uint8Array): boolean[] {
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    const samples = Math.floor(pcm.byteLength / 2)
    const out: boolean[] = []
    for (let start = 0; start < samples; start += SUBFRAME_SAMPLES) {
      const end = Math.min(samples, start + SUBFRAME_SAMPLES)
      let sum = 0
      for (let i = start; i < end; i++) {
        const v = view.getInt16(i * 2, true)
        sum += v * v
      }
      const rms = Math.sqrt(sum / Math.max(1, end - start))
      this.slice += 1
      const enter = this.threshold
      const talking = this.slice - this.lastSpeechSlice <= HANGOVER_SLICES
      const speech = rms >= (talking ? enter * 0.5 : enter)
      if (speech) this.lastSpeechSlice = this.slice
      else if (!talking && rms < enter * 0.5) this.noise += (rms - this.noise) * (rms > this.noise ? 0.005 : 0.1)
      out.push(speech)
    }
    return out
  }
}

export interface PauseOptions {
  /** Silence after the last speech frame that makes a pause (PRD: start with 1000 ms). */
  thresholdMs: number
  /** Continuous speech needed to count as speech (filters clicks and taps). */
  onsetMs: number
  /** Total speech before a pause after speaking can fire (silence from the very start has its own rule). */
  meaningfulSpeechMs: number
}

export const DEFAULT_PAUSE: PauseOptions = { thresholdMs: 1000, onsetMs: 60, meaningfulSpeechMs: 400 }

export type PauseEvent = { type: 'pause_start'; atMs: number } | { type: 'pause_end'; atMs: number } | { type: 'speech_start'; atMs: number }

export class PauseDetector {
  inPause = false
  totalSpeechMs = 0
  lastSpeechEndMs: number | null = null
  private run = 0
  private runStart: number | null = null
  private speechSincePause = false
  /** Where the audio starts, and whether the opening silence has been settled (Dec 19). */
  private firstMs: number | null = null
  private openingDone = false

  constructor(readonly opts: PauseOptions = DEFAULT_PAUSE) {}

  /** Feed one classified slice of audio in timeline order. */
  feed(startMs: number, durMs: number, speech: boolean): PauseEvent[] {
    const events: PauseEvent[] = []
    if (this.firstMs === null) this.firstMs = startMs
    if (speech) {
      if (this.runStart === null) this.runStart = startMs
      const before = this.run
      this.run += durMs
      if (this.run >= this.opts.onsetMs) {
        if (before < this.opts.onsetMs) {
          // Onset confirmed: the whole run counts from its first frame.
          this.openingDone = true
          this.totalSpeechMs += this.run
          if (this.inPause) {
            this.inPause = false
            events.push({ type: 'pause_end', atMs: this.runStart })
          }
          if (!this.speechSincePause) events.push({ type: 'speech_start', atMs: this.runStart })
        } else {
          this.totalSpeechMs += durMs
        }
        this.lastSpeechEndMs = startMs + durMs
        this.speechSincePause = true
      }
      return events
    }
    this.run = 0
    this.runStart = null
    const now = startMs + durMs
    // Silent from the very start for the wait (Dec 19): that is a pause too, so the wearer who
    // freezes before the first word gets their first point. Once only, never after they've spoken.
    if (!this.openingDone && !this.inPause && this.totalSpeechMs === 0 && now - this.firstMs! >= this.opts.thresholdMs) {
      this.openingDone = true
      this.inPause = true
      events.push({ type: 'pause_start', atMs: this.firstMs! + this.opts.thresholdMs })
      return events
    }
    if (
      !this.inPause &&
      this.speechSincePause &&
      this.lastSpeechEndMs !== null &&
      this.totalSpeechMs >= this.opts.meaningfulSpeechMs &&
      now - this.lastSpeechEndMs >= this.opts.thresholdMs
    ) {
      this.inPause = true
      this.speechSincePause = false
      events.push({ type: 'pause_start', atMs: this.lastSpeechEndMs + this.opts.thresholdMs })
    }
    return events
  }

  /** Audio missing from `fromMs`. Ends an open pause; the next pause needs fresh speech. */
  gap(fromMs: number): PauseEvent[] {
    const events: PauseEvent[] = []
    if (this.inPause) {
      this.inPause = false
      events.push({ type: 'pause_end', atMs: fromMs })
    }
    this.run = 0
    this.runStart = null
    this.speechSincePause = false
    this.lastSpeechEndMs = null
    return events
  }
}
