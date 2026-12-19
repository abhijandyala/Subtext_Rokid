// The Settings tab's rules, without the DOM (docs/rokid/phone-app-plan.md section 4a): which rows there
// are, and what changing one, a preset, a reset or the pitch-day lock does. The settings shape and the
// presets are the contract's (contract/settings.ts).
import { CUE_TYPES, PRESETS, changedFromPreset, normalizeSettings, presetSettings, type CueType, type PresetName, type SubtextSettings } from '../contract/settings'

/** Most groups are a part of the settings object; 'qa' (Dec 19) gathers the two question rows, which live
 *  under `cues` in the contract. Group membership is the rows', never a path prefix. */
export type Group = 'lens' | 'cues' | 'qa' | 'timing' | 'controls' | 'review'
export type Value = string | number | boolean | string[]
export interface Option { value: string | number; label: string }
export interface Row {
  /** Path into SubtextSettings, e.g. "lens.text_size", "cues.types.next". */
  key: string
  group: Group
  label: string
  help: string
  kind: 'choice' | 'switch' | 'number' | 'words'
  options?: Option[]
  /** Shown on the main settings screen under the presets, not inside its folded group (Dec 19). */
  featured?: boolean
}

export const GROUPS: Array<{ id: Group; label: string }> = [
  { id: 'lens', label: 'Lens' },
  { id: 'cues', label: 'Cues' },
  { id: 'qa', label: 'Questions' },
  { id: 'timing', label: 'Timing' },
  { id: 'controls', label: 'Controls' },
  { id: 'review', label: 'Review' },
]

const secs = (xs: number[], zero?: string): Option[] => xs.map(x => ({ value: x, label: x === 0 && zero ? zero : `${x} s` }))

const CUE_ROW: Record<CueType, [string, string]> = {
  next: ['NEXT', 'Your next point, when you stall.'],
  back_to: ['BACK TO', 'The point you left, after a detour.'],
  skipped: ['SKIPPED', 'A point you went past without saying.'],
  finish: ['FINISH', 'The rest of a point, or its number.'],
  answer: ['ANSWER', 'A fact from your deck for a judge’s question.'],
  your_answer: ['YOUR ANSWER', 'A question you said you’d come back to.'],
  check: ['CHECK', 'The right figure after a wrong number.'],
  time: ['TIME', 'You’re behind, or the end is at risk.'],
  handoff: ['HANDOFF', 'Pass to the next presenter.'],
  notes: ['Teammate notes', 'Notes your team sends on Telegram.'],
}

export const ROWS: Row[] = [
  { key: 'lens.text_size', group: 'lens', label: 'Text size', help: 'How big the cue is. Try Large on the glasses first.', kind: 'choice', options: [{ value: 'normal', label: 'Normal' }, { value: 'large', label: 'Large' }, { value: 'xl', label: 'Extra large' }] },
  { key: 'lens.position', group: 'lens', label: 'Position', help: 'Where the lines sit in your view.', kind: 'choice', options: [{ value: 'bottom', label: 'Bottom' }, { value: 'middle', label: 'Middle' }, { value: 'top', label: 'Top' }] },
  { key: 'lens.lines', group: 'lens', label: 'Lines shown', help: 'The cue alone, with its label, or every line.', kind: 'choice', options: [{ value: 'cue', label: 'Cue only' }, { value: 'cue_label', label: 'Cue + label' }, { value: 'all', label: 'All' }] },
  { key: 'lens.slide_label', group: 'lens', label: 'Slide number on the label', help: '“NEXT · SLIDE 4” instead of “NEXT”.', kind: 'switch' },
  { key: 'lens.timer', group: 'lens', label: 'Timer on the lens', help: 'A small clock in the corner: the time you have left (past it, how far over), or the time since Start. In Q&A it shows the time since questions began.', kind: 'choice', options: [{ value: 'left', label: 'Time left' }, { value: 'elapsed', label: 'Since start' }, { value: 'off', label: 'Off' }] },
  { key: 'lens.status_line', group: 'lens', label: 'Status line', help: 'Only problems keeps the lens blank while you’re fluent.', kind: 'choice', options: [{ value: 'problems', label: 'Only problems' }, { value: 'always', label: 'Always' }] },
  { key: 'lens.brightness', group: 'lens', label: 'Faint lines', help: 'A brighter label and status line, for a bright room.', kind: 'choice', options: [{ value: 'normal', label: 'Normal' }, { value: 'bright', label: 'Brighter' }] },
  { key: 'lens.auto_hide_s', group: 'lens', label: 'Hide a cue after', help: 'The lens goes blank again on its own.', kind: 'choice', options: secs([0, 5, 8, 15], 'Never') },
  { key: 'lens.debug', group: 'lens', label: 'Debug line', help: 'Connection details on the lens, for testing.', kind: 'switch' },
  { key: 'cues.next_line', group: 'cues', label: 'Next line on the lens', help: 'Always: your next point stays on the lens and moves on as you make each one, even in your own words. At a pause: it shows only when you go quiet.', kind: 'choice', options: [{ value: 'always', label: 'Always' }, { value: 'pause', label: 'At a pause' }], featured: true },
  { key: 'cues.wait_ms', group: 'cues', label: 'Wait before a cue', help: 'Silence before a cue may show. Longer lets you pause on purpose.', kind: 'choice', options: [500, 1000, 1500, 2000, 3000].map(ms => ({ value: ms, label: `${ms / 1000} s` })) },
  { key: 'cues.min_gap_s', group: 'cues', label: 'Gap between cues', help: 'No new cue this soon after the last one hid.', kind: 'choice', options: secs([0, 6, 10, 20], 'Off') },
  { key: 'cues.repeat_cooldown_s', group: 'cues', label: 'Repeat a cue after', help: 'The same cue won’t show again sooner.', kind: 'choice', options: secs([15, 30, 60]) },
  { key: 'cues.noise', group: 'cues', label: 'Room', help: 'How loud the room is, so chatter isn’t taken for you.', kind: 'choice', options: [{ value: 'quiet', label: 'Quiet room' }, { value: 'normal', label: 'Normal' }, { value: 'noisy', label: 'Noisy hall' }] },
  ...CUE_TYPES.map((t): Row => ({ key: `cues.types.${t}`, group: 'cues', label: CUE_ROW[t][0], help: CUE_ROW[t][1], kind: 'switch' })),
  { key: 'timing.time_cues', group: 'timing', label: 'Time cues', help: 'When TIME shows on the status line.', kind: 'choice', options: [{ value: 'off', label: 'Off' }, { value: 'end', label: 'Near the end' }, { value: 'behind_or_end', label: 'Behind or near the end' }] },
  { key: 'timing.warn_60', group: 'timing', label: '1:00 left', help: 'A fixed warning. Needs a time limit.', kind: 'switch' },
  { key: 'timing.warn_30', group: 'timing', label: '0:30 left', help: 'A fixed warning. Needs a time limit.', kind: 'switch' },
  { key: 'timing.warn_0', group: 'timing', label: 'Time’s up', help: 'A fixed warning. Needs a time limit.', kind: 'switch' },
  { key: 'timing.over_time', group: 'timing', label: 'Remind me when I go over', help: 'Past the limit, a TIME reminder every 30 s until questions start. Needs a time limit.', kind: 'switch' },
  { key: 'cues.answer_ai', group: 'qa', label: 'Answer questions with AI', help: 'Written from your deck, script and notes. Off uses exact matches only.', kind: 'switch' },
  { key: 'cues.ask_team', group: 'qa', label: 'Send questions it can’t answer to your team', help: 'On Telegram, and their reply shows on the lens.', kind: 'switch' },
  { key: 'controls.tap', group: 'controls', label: 'A tap on the glasses', help: 'Hide and Show are on the phone either way.', kind: 'choice', options: [{ value: 'hide', label: 'Hides the cue' }, { value: 'nothing', label: 'Does nothing' }] },
  { key: 'controls.block_wake', group: 'controls', label: 'Block “Hi Rokid”', help: 'So the Rokid assistant doesn’t wake mid-pitch.', kind: 'switch' },
  { key: 'review.pace_min_wpm', group: 'review', label: 'Slowest pace', help: 'Words a minute. Below this is “slow” in the review.', kind: 'number' },
  { key: 'review.pace_max_wpm', group: 'review', label: 'Fastest pace', help: 'Words a minute. Above this is “fast”.', kind: 'number' },
  { key: 'review.fillers', group: 'review', label: 'Your filler words', help: 'Counted besides um, uh, like and you know. Commas between.', kind: 'words' },
]

export function getAt(s: SubtextSettings, key: string): Value {
  let v: unknown = s
  for (const k of key.split('.')) v = (v as Record<string, unknown>)[k]
  return v as Value
}

const clone = (s: SubtextSettings): SubtextSettings => JSON.parse(JSON.stringify(s)) as SubtextSettings

/** The preset changes are counted from. */
export const basePreset = (s: SubtextSettings): PresetName => (s.preset === 'custom' ? 'standard' : s.preset)

/** One row changed (nothing while locked). `preset` keeps naming the base preset, so the dots and
 *  "Standard · 2 changes" stay relative to it; the preset picker shows "Custom" while there are changes. */
export function withValue(s: SubtextSettings, key: string, value: Value): SubtextSettings {
  if (s.locked) return s
  const out = clone(s)
  setAt(out, key, value)
  return normalizeSettings(out)
}

function setAt(s: SubtextSettings, key: string, value: unknown) {
  const path = key.split('.')
  let o = s as unknown as Record<string, unknown>
  for (const k of path.slice(0, -1)) o = o[k] as Record<string, unknown>
  o[path[path.length - 1]] = JSON.parse(JSON.stringify(value)) as unknown
}

/** A preset button: its values. The review options are about you, not the cues, so they stay. */
export function applyPreset(s: SubtextSettings, name: PresetName): SubtextSettings {
  if (s.locked) return s
  const out = presetSettings(name)
  out.review = clone(s).review
  return out
}

/** "Reset to preset" for one group: its rows go back to the base preset's values. A featured row isn't in
 *  the group on screen, so its reset button doesn't touch it. */
export function resetGroup(s: SubtextSettings, group: Group): SubtextSettings {
  if (s.locked) return s
  const base = presetSettings(basePreset(s))
  const out = clone(s)
  for (const row of groupRows(group)) setAt(out, row.key, getAt(base, row.key))
  return normalizeSettings(out)
}

/** "Reset all": everything back to the preset. The caller keeps the old object for Undo. */
export function resetAll(s: SubtextSettings): SubtextSettings {
  return s.locked ? s : presetSettings(basePreset(s))
}

export const setLocked = (s: SubtextSettings, locked: boolean): SubtextSettings => ({ ...clone(s), locked })

/** Paths changed from the base preset (the contract's changedFromPreset). */
export const changes = (s: SubtextSettings): string[] => changedFromPreset(s)
export const isChanged = (s: SubtextSettings, key: string) => changes(s).some(p => p === key || p.startsWith(`${key}.`))
/** The rows a folded group holds on screen (featured rows sit outside their group). */
export const groupRows = (g: Group): Row[] => ROWS.filter(r => r.group === g && !r.featured)
/** Changes inside a group, by its rows (featured rows' changes don't count toward it). */
export const groupChanges = (s: SubtextSettings, g: Group) => {
  const rows = groupRows(g)
  return changes(s).filter(p => rows.some(r => p === r.key || p.startsWith(`${r.key}.`))).length
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** The header: "Standard", "Standard · 2 changes", or "Custom · 3 changes" for an object saved as custom. */
export function presetLabel(s: SubtextSettings): string {
  const n = changes(s).length
  const name = s.preset === 'custom' ? 'Custom' : PRESETS[s.preset].label
  return n ? `${name} · ${plural(n, 'change')}` : name
}

/** Which preset button is lit: the base one, only while nothing differs from it. */
export const activePreset = (s: SubtextSettings): PresetName | 'custom' => (s.preset !== 'custom' && changes(s).length === 0 ? s.preset : 'custom')

/** The Start tab's line: "Settings: Standard · locked". */
export const settingsLine = (s: SubtextSettings) => `Settings: ${presetLabel(s)}${s.locked ? ' · locked' : ''}`

/** One end of the pace target; the other end moves too if they'd cross. */
export function withPace(s: SubtextSettings, which: 'min' | 'max', wpm: number): SubtextSettings {
  if (s.locked || !Number.isFinite(wpm)) return s
  const v = Math.round(Math.min(250, Math.max(60, wpm)))
  const out = clone(s)
  if (which === 'min') out.review.pace_min_wpm = v
  else out.review.pace_max_wpm = v
  if (out.review.pace_min_wpm > out.review.pace_max_wpm) {
    if (which === 'min') out.review.pace_max_wpm = v
    else out.review.pace_min_wpm = v
  }
  return out
}

/** "basically, kind of" → cleaned words, as the contract keeps them. */
export const parseFillers = (text: string): string[] => normalizeSettings({ review: { fillers: text.split(',') } }).review.fillers

/** A row's options, plus the current value when no option has it (a value saved by an older phone). */
export function optionsFor(row: Row, current: Value): Option[] {
  const opts = row.options ?? []
  if ((typeof current === 'string' || typeof current === 'number') && !opts.some(o => o.value === current))
    return [...opts, { value: current, label: typeof current === 'number' ? (row.key.endsWith('_ms') ? `${current / 1000} s` : `${current} s`) : current }]
  return opts
}
