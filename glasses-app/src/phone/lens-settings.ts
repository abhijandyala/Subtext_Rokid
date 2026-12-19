// The lens as the settings shape it, for the phone's previews (the Settings tab's sample and the glasses
// mirror). Pure: what each line says, and the classes for size, position and brightness. The glasses
// apply the same rules themselves (glasses-rokid); this only has to look like them.
import type { CueType, SubtextSettings } from '../contract/settings'
import type { LensView } from '../lens/view'
import type { LensLines } from './look'

// Same rules as the glasses' shapeView (glasses-rokid/lib/lens-settings.ts), so the preview and the
// live mirror show what the real lens shows. Keep the two in step.
import { STATUS } from '../session/derive'

/** Statuses that mean something is wrong: they show whatever the settings say. */
const PROBLEMS: string[] = [STATUS.micLost, STATUS.reconnecting, STATUS.offline, STATUS.cuesDown]
/** Statuses that only say all is well: "Only problems" blanks them. Timing and handoff advice stays. */
const ALL_WELL: string[] = [STATUS.listening, STATUS.cuesDegraded]
export const isProblemStatus = (status: string | null | undefined): boolean => !!status && PROBLEMS.indexOf(status) >= 0

/** "NEXT · SLIDE 4" → "NEXT" when the slide number is off. Other references (PARA 6) stay. */
export const stripSlide = (label: string) => label.replace(/\s*·\s*SLIDE\s+\d+\b/gi, '').trim()
export const labelFor = (label: string | null, s: SubtextSettings) => (label !== null && !s.lens.slide_label ? stripSlide(label) || null : label)

/** For this long after Start the glasses show the status line whatever the settings say, so the wearer
 *  sees "Listening" and knows the pitch is running (glasses-rokid cue page, START_SHOW_MS). */
export const START_SHOW_MS = 3000

/** A LensView (or a sample) → the lines the lens shows with these settings. An empty status is a
 *  blank line. `pitching`: a pitch is running (standby and "Ended" always show their status).
 *  `announce`: the first moments of a pitch, when the status shows anyway. */
export function linesFor(view: Pick<LensView, 'label' | 'cue' | 'mate' | 'status'>, s: SubtextSettings, pitching = true, announce = false): LensLines {
  let label = labelFor(view.label, s)
  let mate = view.mate
  let status = view.status
  if (s.lens.lines !== 'all') {
    mate = null
    if (s.lens.lines === 'cue') label = null
  }
  if (!s.cues.types.notes) mate = null
  if (pitching && status !== null && !announce) {
    const problem = PROBLEMS.indexOf(status) >= 0
    // Cue-only lenses keep the problems but drop the time advice.
    if (s.lens.lines !== 'all' && !problem) status = null
    else if (s.lens.status_line === 'problems' && ALL_WELL.indexOf(status) >= 0) status = null
  }
  return { label, cue: view.cue, mate: mate ? `${mate.sender} · ${mate.text}` : null, status: status ?? '' }
}

/** Classes on the .lens box: text size, where the lines sit, faint-line brightness. */
export const lensClasses = (s: SubtextSettings) => `lz lz-${s.lens.text_size} lz-${s.lens.position}${s.lens.brightness === 'bright' ? ' lz-bright' : ''}`

/** What the Settings tab plays when a setting changes. */
export const SAMPLE_VIEW: Pick<LensView, 'label' | 'cue' | 'mate' | 'status'> = {
  label: 'NEXT · SLIDE 4',
  cue: 'Traction · 1,200 orders a week',
  mate: { sender: 'Maya', text: 'mention the pilot' },
  status: 'Listening',
}

/** One sample cue per main cue type, in the order the Settings sample prefers them. */
const SAMPLES: Array<[CueType, string, string]> = [
  ['next', SAMPLE_VIEW.label!, SAMPLE_VIEW.cue!],
  ['answer', 'ANSWER · SLIDE 6', 'Payback · 5 weeks a campus'],
  ['check', 'CHECK · SLIDE 4', '1,200 orders a week · not 1,500'],
  ['back_to', 'BACK TO · SLIDE 3', 'Why students skip lunch'],
  ['finish', 'FINISH · SLIDE 4', '4,100 students signed up'],
  ['skipped', 'SKIPPED · SLIDE 5', 'Pilot · two campuses'],
  ['your_answer', 'YOUR ANSWER', 'Unit costs · you said later'],
]

/** The sample for these settings: a cue of the first type that is switched on (NEXT while it is), so
 *  switching a type off shows on the sample. No main type on: no cue at all, as on the glasses. */
export function sampleView(s: SubtextSettings): Pick<LensView, 'label' | 'cue' | 'mate' | 'status'> {
  // Next line always on: the lens holds the next point, whatever cue types are on.
  if (s.cues.next_line === 'always') return { ...SAMPLE_VIEW }
  const on = SAMPLES.find(([t]) => s.cues.types[t])
  return { ...SAMPLE_VIEW, label: on ? on[1] : null, cue: on ? on[2] : null }
}

// ── the pitch clock in the lens corner (settings lens.timer, Dec 19) ─────────

/** The last session_clock, ticked on locally: where the pitch is now. */
export interface PitchClock {
  /** Audio-timeline position now, ms. */
  elapsedMs: number
  /** The talk's limit, or null (the lens counts up). */
  limitS: number | null
  phase: 'talk' | 'qa'
  /** For qa: when Q&A started on the audio timeline, ms. */
  phaseStartedMs?: number
}

/** "3:12": minutes without a leading zero, as the lens corner shows it. */
export const cornerClock = (totalS: number) => {
  const s = Math.max(0, Math.floor(totalS))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** The lens corner for these settings: "3:12" left, "+0:12" over, "1:48" since Start, or "Q&A 0:45" once
 *  questions start. No limit: it counts up. From the limit on it is emphasised (`over`), in either mode.
 *  Off, or no clock yet: nothing. Same rules as the glasses' corner (glasses-rokid/lib/clock.ts timerFace);
 *  keep the two in step. */
export function lensTimer(c: PitchClock | null, s: SubtextSettings): { text: string; over: boolean } | null {
  if (!c || s.lens.timer === 'off') return null
  if (c.phase === 'qa') return { text: `Q&A ${cornerClock((c.elapsedMs - (c.phaseStartedMs ?? c.elapsedMs)) / 1000)}`, over: false }
  const e = Math.max(0, Math.floor(c.elapsedMs / 1000))
  const limit = c.limitS && c.limitS > 0 ? Math.round(c.limitS) : null
  // At the limit itself time is up, so "0:00" is already emphasised.
  const over = limit !== null && e >= limit
  if (s.lens.timer === 'elapsed' || limit === null) return { text: cornerClock(e), over }
  const left = limit - e
  return { text: left >= 0 ? cornerClock(left) : `+${cornerClock(-left)}`, over }
}

/** The corner the timer sits in: the one away from the lines, so it never covers one (the glasses'
 *  timerCorner, glasses-rokid/lib/clock.ts). Lines at the top: the timer goes to the bottom. */
export const timerCorner = (s: SubtextSettings): 'top' | 'bottom' => (s.lens.position === 'top' ? 'bottom' : 'top')

/** The Settings sample's clock: 1:48 into a 5:00 pitch (3:12 left). */
export const SAMPLE_CLOCK: PitchClock = { elapsedMs: 108_000, limitS: 300, phase: 'talk' }
export const sampleTimer = (s: SubtextSettings) => lensTimer(SAMPLE_CLOCK, s)
