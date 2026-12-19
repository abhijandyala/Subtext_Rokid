// The phone's lens and control settings (contract settings.ts, `lens` and `controls`), turned into
// what the cue page draws. They arrive in device_start, after the page has loaded, and the page's
// <style> never changes: the page switches pre-declared classes (px24, op-60, pos-bottom) through
// setData, and passes the same fonts to lib/lines.ts so cues are fitted to the real width
// (docs/rokid/phone-app-plan.md section 4, Lens).
//
// Pure: lib/lens-settings.test.ts covers it without the Ink renderer.
import { FONTS } from './fit.ts'
import type { FontSet } from './fit.ts'
import { STATUS } from './view.ts'
import type { LensView } from './view.ts'
import type { LensSettings, SubtextSettings } from './g2/settings.ts'
import { timerCorner } from './clock.ts'
import type { TimerFace } from './clock.ts'

/** Normal is today's look. Large lifts the small lines to 16 px (Google's glasses minimum is
 *  18 px, so XL reaches it); the cue grows less, since every px costs characters on the line. */
export const TEXT_SIZES: Record<LensSettings['text_size'], FontSet> = {
  normal: FONTS,
  large: {
    cue: { family: 'monospace', px: 28, weight: 700 },
    label: { family: 'sans-serif', px: 16, weight: 600 },
    mate: { family: 'sans-serif', px: 18, weight: 400 },
    status: { family: 'sans-serif', px: 16, weight: 400 },
    statusBold: { family: 'sans-serif', px: 16, weight: 600 },
    line: { family: 'sans-serif', px: 25, weight: 600 },
    hero: { family: 'sans-serif', px: 50, weight: 700 },
  },
  xl: {
    cue: { family: 'monospace', px: 32, weight: 700 },
    label: { family: 'sans-serif', px: 18, weight: 600 },
    mate: { family: 'sans-serif', px: 20, weight: 400 },
    status: { family: 'sans-serif', px: 18, weight: 400 },
    statusBold: { family: 'sans-serif', px: 18, weight: 600 },
    line: { family: 'sans-serif', px: 28, weight: 600 },
    hero: { family: 'sans-serif', px: 56, weight: 700 },
  },
}

export interface LensLook {
  fonts: FontSet
  bright: boolean
  /** Status line only for problems and time warnings; blank (truly blank lens) while fluent. */
  problemsOnly: boolean
  lines: LensSettings['lines']
  slideLabel: boolean
  /** Teammate notes on the lens (cues.types.notes). */
  notes: boolean
  position: LensSettings['position']
  /** Hide a cue this long after it shows; 0 = never. */
  autoHideMs: number
  debug: boolean
  tap: 'hide' | 'nothing'
  blockWake: boolean
}

/** Before the phone sends settings (standby, demo, aix preview without standby): today's page. */
export function defaultLook(debug: boolean): LensLook {
  return { fonts: FONTS, bright: false, problemsOnly: false, lines: 'all', slideLabel: true, notes: true, position: 'bottom', autoHideMs: 0, debug, tap: 'hide', blockWake: true }
}

/** The look for a pitch's (normalized) settings. `debug` forces the debug line on (page DEBUG). */
export function lensLook(s: SubtextSettings | null, debug: boolean): LensLook {
  if (!s) return defaultLook(debug)
  return {
    fonts: TEXT_SIZES[s.lens.text_size],
    bright: s.lens.brightness === 'bright',
    problemsOnly: s.lens.status_line === 'problems',
    lines: s.lens.lines,
    slideLabel: s.lens.slide_label,
    notes: s.cues.types.notes,
    position: s.lens.position,
    autoHideMs: s.lens.auto_hide_s * 1000,
    debug: debug || s.lens.debug,
    tap: s.controls.tap,
    blockWake: s.controls.block_wake,
  }
}

/** Statuses that mean something is wrong: they show whatever the settings say. */
const PROBLEMS: string[] = [STATUS.micLost, STATUS.reconnecting, STATUS.offline, STATUS.cuesDown]
/** Statuses that only say all is well: "problems only" blanks them. Anything else on the status
 *  line during a pitch is a timing or handoff cue, and stays. */
const ALL_WELL: string[] = [STATUS.listening, STATUS.cuesDegraded]

/** "NEXT · SLIDE 4" → "NEXT" (slide_label off). Other references (PARA 6) stay. */
export function stripSlide(label: string): string {
  return label.replace(/\s*·\s*SLIDE\s+\d+\b/gi, '').trim()
}

/**
 * The view as the settings want it drawn. `pitching`: a pitch is running (standby and "Ended"
 * always show their status). `autoHidden`: the auto-hide timer took the current cue down; unlike
 * a tap it leaves no "1 hidden" marker, so a quiet lens stays blank. `announce`: the status line
 * shows whatever the settings say (the page sets it for a moment at Start, and when a tap or swipe
 * found nothing to act on), so the wearer sees "Listening" and knows the glasses are with them.
 */
/** A NEXT / BACK TO / SKIPPED / SCRIPT cue whose text is a sentence (not "Title · label"). */
export function isSentenceCue(label: string | null, cue: string): boolean {
  return /^(NEXT|BACK TO|SKIPPED|SCRIPT|ANSWER|YOUR ANSWER|DECK|CHECK)\b/.test(label ?? '') && cue.indexOf(' · ') < 0 && cue.trim().split(/\s+/).length >= 5
}

export function shapeView(view: LensView, look: LensLook, pitching: boolean, autoHidden = false, announce = false): LensView {
  let label = view.label
  let cue = view.cue
  let mate = view.mate
  let status = view.status
  let script = false
  let steady = false
  let below: string | null = null
  if (autoHidden) {
    label = null
    cue = null
  }
  // The steady next line fills the cue's place when no cue is showing.
  if ((cue === null || cue.trim() === '') && view.under) {
    label = view.under.label
    cue = view.under.cue
    script = view.under.script
    steady = true
  } else if (cue !== null && view.under && view.under.cue && view.under.cue !== cue) {
    // Dec 19: a cue is up and the steady line is on: keep the line under it.
    below = view.under.cue
    if (isSentenceCue(label, cue)) steady = true
  } else if (cue !== null && isSentenceCue(label, cue)) {
    // Dec 19: NEXT / BACK TO / SKIPPED now say a sentence to say. Draw it like the steady line
    // (readable font, up to two rows, cut at a word) instead of compressing it like a fact.
    steady = true
  }
  if (label !== null && !look.slideLabel) label = stripSlide(label) || null
  if (look.lines !== 'all') {
    mate = null
    if (look.lines === 'cue') label = null
  }
  if (!look.notes) mate = null
  if (pitching && status !== null && !announce) {
    const problem = PROBLEMS.indexOf(status) >= 0
    // Cue-only lenses keep the problems but drop the time advice.
    if (look.lines !== 'all' && !problem) status = null
    else if (look.problemsOnly && ALL_WELL.indexOf(status) >= 0) status = null
  }
  const has = (s: string | null) => s !== null && s.trim() !== ''
  const focusOk = view.focus === 'cue' ? has(cue) : view.focus === 'mate' ? mate !== null : false
  const focus = focusOk ? view.focus : has(cue) ? 'cue' : mate !== null ? 'mate' : null
  return { ...view, label, cue, mate, status, focus, ...(script ? { script } : {}), ...(steady ? { steady } : {}), ...(below ? { below } : {}) }
}

/** The lens container's classes: where the block sits on the 352 px lens. */
export function lensClass(look: LensLook): string {
  return `lens pos-${look.position}`
}

/** The corner timer as the page draws it (Dec 19): one small text, in the corner away from the
 *  cue block, so it never covers a line. `corner` '' draws nothing. */
export interface TimerRow {
  text: string
  /** Classes: the status font size, dim (40 %, 60 % bright), or full and bold when over time. */
  cls: string
  corner: 'top' | 'bottom' | ''
}

export const NO_TIMER: TimerRow = { text: '', cls: '', corner: '' }

/** `face` from LiveSession.timer() (null: outside a pitch, no clock yet, or lens.timer off).
 *  `hero`: the big status screens show no timer. */
export function timerRow(face: TimerFace | null, look: LensLook, hero: boolean): TimerRow {
  if (!face || hero || !face.text) return NO_TIMER
  const op = face.over ? 100 : look.bright ? 60 : 40
  return { text: face.text, cls: `timer px${look.fonts.status.px} op-${op}${face.over ? ' bold' : ''}`, corner: timerCorner(look.position) }
}
