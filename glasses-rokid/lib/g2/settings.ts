// GENERATED from glasses-app/src/contract/settings.ts by glasses-rokid/tools/g2-copy.mjs. Don't edit: change the
// original, then run `npm run sync-g2`. lib/g2-sync.test.ts checks the copy still matches.
// Per-pitch settings (docs/rokid/phone-app-plan.md section 4). One shape for every part:
//   phone page     edits and saves them (notes-service keeps them as JSON, per talk);
//   notes-service  sends them in device_start;
//   glasses        apply the `lens` and `controls` parts and copy the whole object into session_start;
//   speech-service applies the `cues` and `timing` parts.
// Every receiver runs normalizeSettings() on what arrives: unknown or out-of-range values become
// the defaults, so a bad or old object can never break a pitch.
// Kept free of imports and of syntax the Rokid runtime refuses (copied by glasses-rokid sync-g2).

export type CueType = 'next' | 'back_to' | 'skipped' | 'finish' | 'answer' | 'your_answer' | 'check' | 'time' | 'handoff' | 'notes'
export const CUE_TYPES: CueType[] = ['next', 'back_to', 'skipped', 'finish', 'answer', 'your_answer', 'check', 'time', 'handoff', 'notes']

export type PresetName = 'calm' | 'standard' | 'coach'

export interface LensSettings {
  /** normal: 24 px cue, 13 px label (today's look). */
  text_size: 'normal' | 'large' | 'xl'
  /** problems: the status line only shows when something is wrong (Mic disconnected, Reconnecting, Time up). */
  status_line: 'always' | 'problems'
  /** bright: faint lines at 60/100 % instead of 40/60 %. */
  brightness: 'normal' | 'bright'
  /** Hide a cue this many seconds after it shows. 0 = never. */
  auto_hide_s: number
  debug: boolean
  position: 'bottom' | 'middle' | 'top'
  /** Which lines the lens shows. */
  lines: 'cue' | 'cue_label' | 'all'
  /** "NEXT · SLIDE 4" (true) or "NEXT" (false). */
  slide_label: boolean
  /** Dec 19: a small clock in the lens corner. left: time left (counts past 0 as "+0:12");
   *  elapsed: time since Start; off: none. In Q&A it shows "Q&A 0:45" unless off. */
  timer: 'left' | 'elapsed' | 'off'
}

export interface CueSettings {
  /** Silence before a cue may show, ms (speech-service pause threshold). */
  wait_ms: number
  noise: 'quiet' | 'normal' | 'noisy'
  /** No new main cue until this long after the last one was hidden, s. 0 = off. */
  min_gap_s: number
  /** The lens won't show an identical cue again within this, s. */
  repeat_cooldown_s: number
  /** Dec 19: when the lens shows your next point. pause: as a NEXT cue when you stall (before);
   *  always: one steady line that follows you as you make each point, by meaning, not exact words
   *  (your own script sentence when the pitch has a script). Answers, checks and other cues take
   *  its place while they show. */
  next_line: 'pause' | 'always'
  /** Dec 19: when a question is heard, write the ANSWER cue with AI from your materials (deck,
   *  script, notes); off: keyword matches from the materials only. */
  answer_ai: boolean
  /** Dec 19: a question your materials can't answer goes to your team on Telegram; a reply shows
   *  on the lens as a teammate note. */
  ask_team: boolean
  types: Record<CueType, boolean>
}

export interface TimingSettings {
  /** off: no TIME cues; end: only when the closing section is at risk; behind_or_end: also when behind plan (today). */
  time_cues: 'off' | 'end' | 'behind_or_end'
  /** Fixed warnings at 1:00, 0:30 and 0:00 left (needs a time limit). */
  warn_60: boolean
  warn_30: boolean
  warn_0: boolean
  /** Dec 19: past the limit, a TIME reminder ("Over 0:30 · wrap up") every 30 s until Q&A starts. */
  over_time: boolean
}

export interface ControlSettings {
  /** What a temple tap does. */
  tap: 'hide' | 'nothing'
  /** Block "Hi Rokid" during a pitch. */
  block_wake: boolean
}

export interface ReviewSettings {
  pace_min_wpm: number
  pace_max_wpm: number
  /** Extra filler words to count, besides um/uh/er and like/so/you know/I mean. */
  fillers: string[]
}

export interface SubtextSettings {
  preset: PresetName | 'custom'
  lens: LensSettings
  cues: CueSettings
  timing: TimingSettings
  controls: ControlSettings
  review: ReviewSettings
  /** Lock for pitch day: the phone shows the rows read-only. */
  locked: boolean
}

function allTypes(on: boolean): Record<CueType, boolean> {
  const out = {} as Record<CueType, boolean>
  for (const t of CUE_TYPES) out[t] = on
  return out
}

export const DEFAULT_SETTINGS: SubtextSettings = {
  preset: 'standard',
  lens: { text_size: 'normal', status_line: 'problems', brightness: 'normal', auto_hide_s: 8, debug: false, position: 'bottom', lines: 'all', slide_label: true, timer: 'left' },
  cues: { wait_ms: 1500, noise: 'normal', min_gap_s: 6, repeat_cooldown_s: 30, next_line: 'pause', answer_ai: true, ask_team: true, types: allTypes(true) },
  timing: { time_cues: 'behind_or_end', warn_60: false, warn_30: false, warn_0: false, over_time: true },
  controls: { tap: 'hide', block_wake: true },
  review: { pace_min_wpm: 100, pace_max_wpm: 165, fillers: [] },
  locked: false,
}

/** What each preset changes from the defaults (section 4a). */
export const PRESETS: Record<PresetName, { label: string; blurb: string; apply: (s: SubtextSettings) => void }> = {
  calm: {
    label: 'Calm',
    blurb: 'Fewer, later cues. For a pitch you know well.',
    apply: s => {
      s.cues.wait_ms = 2000
      s.cues.min_gap_s = 10
      s.lens.auto_hide_s = 5
      s.cues.types = allTypes(false)
      s.cues.types.next = true
      s.cues.types.answer = true
      s.cues.types.check = true
      s.cues.types.time = true
      s.timing.time_cues = 'end'
      s.timing.warn_30 = true
    },
  },
  standard: { label: 'Standard', blurb: 'The defaults. A cue when you pause.', apply: () => {} },
  coach: {
    label: 'Coach me',
    blurb: 'Every cue, sooner, and your next line always up. For rehearsals.',
    apply: s => {
      s.cues.wait_ms = 1000
      s.cues.min_gap_s = 6
      s.lens.auto_hide_s = 8
      s.cues.next_line = 'always'
      s.cues.types = allTypes(true)
      s.timing.time_cues = 'behind_or_end'
      s.timing.warn_60 = true
      s.timing.warn_30 = true
      s.timing.warn_0 = true
    },
  },
}

function clone(s: SubtextSettings): SubtextSettings {
  return JSON.parse(JSON.stringify(s)) as SubtextSettings
}

/** The settings a preset gives, starting from the defaults. */
export function presetSettings(name: PresetName): SubtextSettings {
  const s = clone(DEFAULT_SETTINGS)
  PRESETS[name].apply(s)
  s.preset = name
  return s
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}
function pick<T extends string>(v: unknown, allowed: T[], fallback: T): T {
  return typeof v === 'string' && (allowed as string[]).indexOf(v) >= 0 ? (v as T) : fallback
}
function num(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback
}
function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

/** Any input (missing, partial, old or hostile) → a complete, in-range settings object. */
export function normalizeSettings(input: unknown): SubtextSettings {
  const d = DEFAULT_SETTINGS
  const i = obj(input)
  const lens = obj(i.lens)
  const cues = obj(i.cues)
  const types = obj(cues.types)
  const timing = obj(i.timing)
  const controls = obj(i.controls)
  const review = obj(i.review)
  const outTypes = {} as Record<CueType, boolean>
  for (const t of CUE_TYPES) outTypes[t] = bool(types[t], d.cues.types[t])
  const fillers = Array.isArray(review.fillers)
    ? review.fillers.filter((f): f is string => typeof f === 'string').map(f => f.trim().toLowerCase().slice(0, 30)).filter(f => f.length > 0).slice(0, 20)
    : d.review.fillers.slice()
  const paceMin = num(review.pace_min_wpm, 60, 250, d.review.pace_min_wpm)
  const paceMax = num(review.pace_max_wpm, 60, 250, d.review.pace_max_wpm)
  const preset = pick(i.preset, ['calm', 'standard', 'coach', 'custom'], d.preset)
  return {
    preset,
    lens: {
      text_size: pick(lens.text_size, ['normal', 'large', 'xl'], d.lens.text_size),
      status_line: pick(lens.status_line, ['always', 'problems'], d.lens.status_line),
      brightness: pick(lens.brightness, ['normal', 'bright'], d.lens.brightness),
      auto_hide_s: num(lens.auto_hide_s, 0, 60, d.lens.auto_hide_s),
      debug: bool(lens.debug, d.lens.debug),
      position: pick(lens.position, ['bottom', 'middle', 'top'], d.lens.position),
      lines: pick(lens.lines, ['cue', 'cue_label', 'all'], d.lens.lines),
      slide_label: bool(lens.slide_label, d.lens.slide_label),
      timer: pick(lens.timer, ['left', 'elapsed', 'off'], d.lens.timer),
    },
    cues: {
      wait_ms: num(cues.wait_ms, 500, 4000, d.cues.wait_ms),
      noise: pick(cues.noise, ['quiet', 'normal', 'noisy'], d.cues.noise),
      min_gap_s: num(cues.min_gap_s, 0, 60, d.cues.min_gap_s),
      repeat_cooldown_s: num(cues.repeat_cooldown_s, 5, 120, d.cues.repeat_cooldown_s),
      // Settings saved before Dec 19 have no next_line: take the preset's, so a saved Coach me
      // gets the line (as Coach me does now) instead of reading as "1 change from Coach me".
      next_line: pick(cues.next_line, ['pause', 'always'], preset === 'coach' ? 'always' : d.cues.next_line),
      answer_ai: bool(cues.answer_ai, d.cues.answer_ai),
      ask_team: bool(cues.ask_team, d.cues.ask_team),
      types: outTypes,
    },
    timing: {
      time_cues: pick(timing.time_cues, ['off', 'end', 'behind_or_end'], d.timing.time_cues),
      warn_60: bool(timing.warn_60, d.timing.warn_60),
      warn_30: bool(timing.warn_30, d.timing.warn_30),
      warn_0: bool(timing.warn_0, d.timing.warn_0),
      over_time: bool(timing.over_time, d.timing.over_time),
    },
    controls: {
      tap: pick(controls.tap, ['hide', 'nothing'], d.controls.tap),
      block_wake: bool(controls.block_wake, d.controls.block_wake),
    },
    review: { pace_min_wpm: Math.min(paceMin, paceMax), pace_max_wpm: Math.max(paceMin, paceMax), fillers },
    locked: bool(i.locked, d.locked),
  }
}

/** Which settings differ from what the preset gives (for the phone's "Standard · 2 changes"). */
export function changedFromPreset(s: SubtextSettings): string[] {
  const base = presetSettings(s.preset === 'custom' ? 'standard' : s.preset)
  const out: string[] = []
  const walk = (a: unknown, b: unknown, path: string) => {
    if (a && typeof a === 'object' && !Array.isArray(a)) {
      for (const k of Object.keys(a as Record<string, unknown>)) walk((a as Record<string, unknown>)[k], obj(b)[k], path ? `${path}.${k}` : k)
    } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path)
  }
  walk({ lens: s.lens, cues: s.cues, timing: s.timing, controls: s.controls, review: s.review }, { lens: base.lens, cues: base.cues, timing: base.timing, controls: base.controls, review: base.review }, '')
  return out
}
