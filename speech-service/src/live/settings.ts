// Per-pitch settings (contract/settings.ts) → what a LiveSession runs with. The glasses copy the
// phone's settings into session_start.settings; this service applies the `cues` and `timing` parts.
import { normalizeSettings, type CueType, type SubtextSettings } from '../contract'
import { DEFAULT_PAUSE, defaultVad, type PauseOptions, type VadOptions } from './pause'

/** The cue rules' switches. Absent (no settings sent) means every rule behaves as before settings existed. */
export interface CueOptions {
  /** A switched-off type is skipped, so the next allowed rule still gets the pause. */
  types: Record<CueType, boolean>
  /** No new main cue until this long after the last one was hidden. 0 = off. */
  minGapMs: number
  /** The lens hides a cue this long after it shows (0 = never); counts as hidden for the gap. */
  autoHideMs: number
  /** always: the next point goes out as a steady next_line as soon as the last one is made, and the
   *  NEXT cue at a pause is left out (the line already says it); pause: NEXT cues only, as before. */
  nextLine: 'pause' | 'always'
  /** off: no "move to …" TIME cues; end: only when the closing section is at risk; behind_or_end: also when behind plan. */
  timeCues: 'off' | 'end' | 'behind_or_end'
  /** Fixed warnings by time left (need a time limit). */
  warn60: boolean
  warn30: boolean
  warn0: boolean
  /** Dec 19: past the limit, a TIME reminder every 30 s ("Over 0:30 · wrap up") until Q&A starts. */
  overTime: boolean
  /** Dec 19: a question also gets a short answer written by the model from the materials. */
  answerAi: boolean
  /** Dec 19: a question the materials can't answer goes to the team (question_asked forward). */
  askTeam: boolean
}

export interface SessionSettings {
  settings: SubtextSettings
  pause: PauseOptions
  vad: VadOptions
  cues: CueOptions
}

/** Background noise → VAD. "normal" is today's default, which VAD_MIN_RMS / VAD_NOISE_RATIO can still tune. */
export function vadFor(noise: SubtextSettings['cues']['noise']): VadOptions {
  if (noise === 'quiet') return { minRms: 200, noiseRatio: 2.5 }
  if (noise === 'noisy') return { minRms: 600, noiseRatio: 4 }
  return defaultVad()
}

/**
 * Settings from session_start (or the device_start that led to it), normalized and mapped.
 * undefined → undefined: a session without settings runs exactly as before (1 s wait, no gap),
 * not with DEFAULT_SETTINGS, whose 1.5 s wait and 6 s gap would change every existing client.
 */
export function sessionSettings(raw: unknown): SessionSettings | undefined {
  if (raw === undefined || raw === null) return undefined
  const s = normalizeSettings(raw)
  return {
    settings: s,
    pause: { ...DEFAULT_PAUSE, thresholdMs: s.cues.wait_ms },
    vad: vadFor(s.cues.noise),
    cues: {
      types: { ...s.cues.types },
      minGapMs: s.cues.min_gap_s * 1000,
      autoHideMs: s.lens.auto_hide_s * 1000,
      nextLine: s.cues.next_line,
      timeCues: s.timing.time_cues,
      warn60: s.timing.warn_60,
      warn30: s.timing.warn_30,
      warn0: s.timing.warn_0,
      overTime: s.timing.over_time,
      answerAi: s.cues.answer_ai,
      askTeam: s.cues.ask_team,
    },
  }
}

/** One line for the log: what this pitch changed. */
export function describeSettings(s: SessionSettings): string {
  const off = Object.entries(s.cues.types).filter(([, on]) => !on).map(([t]) => t)
  const warns = [s.cues.warn60 && '1:00', s.cues.warn30 && '0:30', s.cues.warn0 && '0:00'].filter(Boolean)
  return `${s.settings.preset}: wait ${s.pause.thresholdMs} ms, noise ${s.settings.cues.noise}, gap ${s.cues.minGapMs / 1000} s, auto-hide ${s.cues.autoHideMs / 1000} s, time cues ${s.cues.timeCues}, next line ${s.cues.nextLine}${warns.length ? `, warnings ${warns.join('/')}` : ''}${s.cues.overTime ? '' : ', no over-time reminders'}${s.cues.answerAi ? '' : ', no AI answers'}${s.cues.askTeam ? '' : ', no asking the team'}${off.length ? `, off: ${off.join(' ')}` : ''}`
}
