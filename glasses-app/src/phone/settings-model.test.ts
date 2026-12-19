import { describe, expect, it } from 'vitest'
import { timerCorner as glassesCorner, timerFace } from '../../../glasses-rokid/lib/clock.ts'
import { CUE_TYPES, DEFAULT_SETTINGS, normalizeSettings, presetSettings, type SubtextSettings } from '../contract/settings'
import { cornerClock, isProblemStatus, lensClasses, lensTimer, linesFor, sampleTimer, sampleView, SAMPLE_VIEW, timerCorner, type PitchClock } from './lens-settings'
import { activePreset, applyPreset, getAt, GROUPS, groupChanges, groupRows, isChanged, optionsFor, parseFillers, presetLabel, resetAll, resetGroup, ROWS, setLocked, settingsLine, withPace, withValue } from './settings-model'

const std = (): SubtextSettings => presetSettings('standard')

describe('settings presets (plan section 4a)', () => {
  it('each preset maps to the values in the plan', () => {
    const calm = applyPreset(std(), 'calm')
    expect(calm).toMatchObject({ preset: 'calm', cues: { wait_ms: 2000, min_gap_s: 10 }, lens: { auto_hide_s: 5 }, timing: { time_cues: 'end', warn_30: true } })
    expect(CUE_TYPES.filter(t => calm.cues.types[t])).toEqual(['next', 'answer', 'check', 'time'])
    const coach = applyPreset(std(), 'coach')
    expect(coach).toMatchObject({ preset: 'coach', cues: { wait_ms: 1000, min_gap_s: 6 }, lens: { auto_hide_s: 8 }, timing: { time_cues: 'behind_or_end', warn_60: true, warn_30: true, warn_0: true } })
    expect(CUE_TYPES.every(t => coach.cues.types[t])).toBe(true)
    expect(applyPreset(coach, 'standard')).toEqual({ ...DEFAULT_SETTINGS })
  })
  it('a preset keeps your review options (they are about you, not the cues)', () => {
    const mine = withValue(std(), 'review.fillers', ['basically'])
    expect(applyPreset(mine, 'calm').review.fillers).toEqual(['basically'])
  })
  it('every row points at a real setting, and every choice row has the current default among its options', () => {
    for (const r of ROWS) {
      const v = getAt(DEFAULT_SETTINGS, r.key)
      expect(v, r.key).not.toBeUndefined()
      if (r.kind === 'choice') expect(r.options!.some(o => o.value === v), r.key).toBe(true)
      if (r.kind === 'switch') expect(typeof v, r.key).toBe('boolean')
    }
    expect(ROWS.filter(r => r.key.startsWith('cues.types.')).length).toBe(CUE_TYPES.length)
  })
})

describe('changes from the preset', () => {
  it('counts changed rows, marks them, and says so in the header', () => {
    let s = std()
    expect(presetLabel(s)).toBe('Standard')
    expect(activePreset(s)).toBe('standard')
    s = withValue(s, 'lens.text_size', 'large')
    s = withValue(s, 'cues.types.handoff', false)
    expect(presetLabel(s)).toBe('Standard · 2 changes')
    expect(isChanged(s, 'lens.text_size')).toBe(true)
    expect(isChanged(s, 'lens.position')).toBe(false)
    expect(groupChanges(s, 'lens')).toBe(1)
    expect(groupChanges(s, 'cues')).toBe(1)
    expect(activePreset(s)).toBe('custom')
    // Changing it back to the preset's value is no change.
    expect(presetLabel(withValue(s, 'lens.text_size', 'normal'))).toBe('Standard · 1 change')
  })
  it('counts from the chosen preset, not the defaults', () => {
    const calm = applyPreset(std(), 'calm')
    expect(presetLabel(calm)).toBe('Calm')
    expect(presetLabel(withValue(calm, 'cues.wait_ms', 1500))).toBe('Calm · 1 change')
  })
  it('an object saved as custom reads "Custom" and counts from Standard', () => {
    const s = { ...withValue(std(), 'lens.debug', true), preset: 'custom' as const }
    expect(presetLabel(s)).toBe('Custom · 1 change')
  })
  it('values are normalized: nothing out of range gets saved', () => {
    expect(withValue(std(), 'lens.auto_hide_s', 999).lens.auto_hide_s).toBe(60)
    expect(withValue(std(), 'lens.text_size', 'huge').lens.text_size).toBe('normal')
  })
  it('resets one group, or all of them (with the old object kept by the caller for Undo)', () => {
    let s = withValue(withValue(applyPreset(std(), 'calm'), 'lens.position', 'top'), 'cues.wait_ms', 3000)
    s = resetGroup(s, 'lens')
    expect(s.lens.position).toBe('bottom')
    expect(s.cues.wait_ms).toBe(3000)
    expect(s.lens.auto_hide_s).toBe(5) // Calm's, not the default 8
    const before = s
    const after = resetAll(s)
    expect(presetLabel(after)).toBe('Calm')
    expect(before.cues.wait_ms).toBe(3000) // untouched: Undo puts it back
  })
  it('the pace pair stays in order and in range', () => {
    expect(withPace(std(), 'min', 180).review).toMatchObject({ pace_min_wpm: 180, pace_max_wpm: 180 })
    expect(withPace(std(), 'max', 20).review).toMatchObject({ pace_min_wpm: 60, pace_max_wpm: 60 })
    expect(withPace(std(), 'max', NaN)).toEqual(std())
  })
  it('filler words are cleaned like the contract keeps them', () => {
    expect(parseFillers(' Basically, kind of ,, ')).toEqual(['basically', 'kind of'])
  })
  it('a saved value no option has still shows', () => {
    const row = ROWS.find(r => r.key === 'lens.auto_hide_s')!
    expect(optionsFor(row, 12).at(-1)).toEqual({ value: 12, label: '12 s' })
    expect(optionsFor(row, 8)).toBe(row.options)
  })
})

describe('Lock for pitch day', () => {
  it('locked: no row, preset or reset changes anything', () => {
    const s = setLocked(withValue(std(), 'lens.text_size', 'xl'), true)
    expect(withValue(s, 'lens.text_size', 'normal')).toBe(s)
    expect(applyPreset(s, 'calm')).toBe(s)
    expect(resetGroup(s, 'lens')).toBe(s)
    expect(resetAll(s)).toBe(s)
    expect(withPace(s, 'min', 120)).toBe(s)
    expect(settingsLine(s)).toBe('Settings: Standard · 1 change · locked')
  })
  it('unlocking makes it editable again', () => {
    const s = setLocked(setLocked(std(), true), false)
    expect(withValue(s, 'lens.text_size', 'xl').lens.text_size).toBe('xl')
  })
})

describe('the lens with these settings', () => {
  it('status line: "only problems" leaves it blank while fine, shows problems and time', () => {
    const s = std()
    expect(linesFor(SAMPLE_VIEW, s).status).toBe('')
    expect(linesFor({ ...SAMPLE_VIEW, status: 'Mic disconnected' }, s).status).toBe('Mic disconnected')
    expect(linesFor({ ...SAMPLE_VIEW, status: 'Reconnecting' }, s).status).toBe('Reconnecting')
    expect(isProblemStatus('0:30 left')).toBe(false)
    // Timing and handoff advice stays with "Only problems" (as on the glasses); only the all-is-well lines go.
    expect(linesFor({ ...SAMPLE_VIEW, status: 'TIME · 30 s left' }, s).status).toBe('TIME · 30 s left')
    expect(linesFor({ ...SAMPLE_VIEW, status: "HANDOFF · You're next" }, s).status).toBe("HANDOFF · You're next")
    expect(isProblemStatus('Listening')).toBe(false)
    expect(isProblemStatus('HANDOFF · Maya')).toBe(false)
    expect(linesFor(SAMPLE_VIEW, withValue(s, 'lens.status_line', 'always')).status).toBe('Listening')
  })
  it('lines shown and the slide label', () => {
    const s = std()
    expect(linesFor(SAMPLE_VIEW, s)).toMatchObject({ label: 'NEXT · SLIDE 4', cue: SAMPLE_VIEW.cue, mate: 'Maya · mention the pilot' })
    expect(linesFor(SAMPLE_VIEW, withValue(s, 'lens.lines', 'cue_label'))).toMatchObject({ label: 'NEXT · SLIDE 4', mate: null, status: '' })
    expect(linesFor(SAMPLE_VIEW, withValue(s, 'lens.lines', 'cue'))).toMatchObject({ label: null, cue: SAMPLE_VIEW.cue, mate: null })
    expect(linesFor(SAMPLE_VIEW, withValue(s, 'lens.slide_label', false)).label).toBe('NEXT')
    // Only the slide number goes; other references stay (glasses stripSlide).
    expect(linesFor({ ...SAMPLE_VIEW, label: 'SCRIPT · PARA 6' }, withValue(s, 'lens.slide_label', false)).label).toBe('SCRIPT · PARA 6')
    // Cue-only lenses keep problems, drop advice; notes off removes the teammate line.
    expect(linesFor({ ...SAMPLE_VIEW, status: 'Reconnecting' }, withValue(s, 'lens.lines', 'cue')).status).toBe('Reconnecting')
    expect(linesFor({ ...SAMPLE_VIEW, status: 'TIME · 30 s left' }, withValue(s, 'lens.lines', 'cue')).status).toBe('')
    const notesOff = withValue(s, 'cues.types.notes', false)
    expect(linesFor(SAMPLE_VIEW, notesOff).mate).toBeNull()
    // Outside a pitch (standby, Ended) the status always shows.
    expect(linesFor({ ...SAMPLE_VIEW, status: 'Ready' }, s, false).status).toBe('Ready')
  })
  it('size, position and brightness become classes', () => {
    expect(lensClasses(std())).toBe('lz lz-normal lz-bottom')
    const s = withValue(withValue(withValue(std(), 'lens.text_size', 'xl'), 'lens.position', 'top'), 'lens.brightness', 'bright')
    expect(lensClasses(s)).toBe('lz lz-xl lz-top lz-bright')
  })
})

describe('next line on the lens (Dec 19)', () => {
  it('is one featured row, shown on the main screen rather than in Cues', () => {
    expect(ROWS.filter(r => r.featured).map(r => r.key)).toEqual(['cues.next_line'])
    const row = ROWS.find(r => r.key === 'cues.next_line')!
    expect(row.options!.map(o => o.label)).toEqual(['Always', 'At a pause'])
  })
  it('a change to it does not count toward the Cues group, and resetting Cues keeps it', () => {
    const s = withValue(presetSettings('standard'), 'cues.next_line', 'always')
    expect(groupChanges(s, 'cues')).toBe(0)
    expect(isChanged(s, 'cues.next_line')).toBe(true)
    const r = resetGroup(withValue(s, 'cues.wait_ms', 3000), 'cues')
    expect(r.cues.wait_ms).toBe(presetSettings('standard').cues.wait_ms)
    expect(r.cues.next_line).toBe('always')
  })
  it('settings saved before it existed take their preset’s value', () => {
    const coach = presetSettings('coach') as unknown as { cues: Record<string, unknown> }
    const old = JSON.parse(JSON.stringify(coach))
    delete old.cues.next_line
    expect(normalizeSettings(old).cues.next_line).toBe('always')
    const std = JSON.parse(JSON.stringify(presetSettings('standard')))
    delete std.cues.next_line
    expect(normalizeSettings(std).cues.next_line).toBe('pause')
  })
  it('the sample lens shows the next point when it is always on, even with NEXT cues off', () => {
    const s = withValue(withValue(presetSettings('standard'), 'cues.next_line', 'always'), 'cues.types.next', false)
    expect(sampleView(s).cue).toBe(SAMPLE_VIEW.cue)
  })
})

describe('timer, over-time reminders and questions (Dec 19)', () => {
  it('every setting has exactly one row, so a group reset by its rows covers the whole object', () => {
    const leaves: string[] = []
    const walk = (v: unknown, path: string) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k)
      else leaves.push(path)
    }
    const d = DEFAULT_SETTINGS
    walk({ lens: d.lens, cues: d.cues, timing: d.timing, controls: d.controls, review: d.review }, '')
    expect(ROWS.map(r => r.key).sort()).toEqual(leaves.sort())
    // Every row is in a group on screen, or featured on the main screen.
    for (const r of ROWS) expect(r.featured || GROUPS.some(g => g.id === r.group), r.key).toBeTruthy()
  })
  it('the four new rows, where they belong, with their words', () => {
    const row = (k: string) => ROWS.find(r => r.key === k)!
    expect(row('lens.timer')).toMatchObject({ group: 'lens', label: 'Timer on the lens', kind: 'choice' })
    expect(row('lens.timer').options!.map(o => o.label)).toEqual(['Time left', 'Since start', 'Off'])
    expect(row('timing.over_time')).toMatchObject({ group: 'timing', label: 'Remind me when I go over', kind: 'switch' })
    expect(row('cues.answer_ai')).toMatchObject({ group: 'qa', label: 'Answer questions with AI', kind: 'switch' })
    expect(row('cues.ask_team')).toMatchObject({ group: 'qa', label: 'Send questions it can’t answer to your team', kind: 'switch' })
    expect(groupRows('qa').map(r => r.key)).toEqual(['cues.answer_ai', 'cues.ask_team'])
    expect(GROUPS.map(g => g.label)).toEqual(['Lens', 'Cues', 'Questions', 'Timing', 'Controls', 'Review'])
    for (const r of ROWS) expect(`${r.label} ${r.help}`, r.key).not.toMatch(/—/)
  })
  it('the question rows count toward Questions, not Cues, and each group resets only its own rows', () => {
    let s = withValue(withValue(std(), 'cues.answer_ai', false), 'cues.wait_ms', 3000)
    expect(groupChanges(s, 'qa')).toBe(1)
    expect(groupChanges(s, 'cues')).toBe(1)
    s = resetGroup(s, 'cues')
    expect(s.cues.wait_ms).toBe(1500)
    expect(s.cues.answer_ai).toBe(false)
    s = resetGroup(withValue(s, 'cues.ask_team', false), 'qa')
    expect(s.cues).toMatchObject({ answer_ai: true, ask_team: true })
    const t = resetGroup(withValue(withValue(std(), 'timing.over_time', false), 'lens.timer', 'off'), 'timing')
    expect(t.timing.over_time).toBe(true)
    expect(t.lens.timer).toBe('off')
    expect(resetGroup(t, 'lens').lens.timer).toBe('left')
  })
  it('presets leave the four at their defaults', () => {
    for (const p of ['calm', 'standard', 'coach'] as const) {
      const s = presetSettings(p)
      expect([s.lens.timer, s.timing.over_time, s.cues.answer_ai, s.cues.ask_team], p).toEqual(['left', true, true, true])
    }
  })
})

describe('the lens corner timer (lens.timer)', () => {
  const left = std()
  const elapsed = withValue(std(), 'lens.timer', 'elapsed')
  const off = withValue(std(), 'lens.timer', 'off')
  const talk = (ms: number, limitS: number | null = 300): PitchClock => ({ elapsedMs: ms, limitS, phase: 'talk' })
  it('time left counts down, then "+0:12" over; emphasised from the limit on', () => {
    expect(lensTimer(talk(108_000), left)).toEqual({ text: '3:12', over: false })
    expect(lensTimer(talk(0), left)).toEqual({ text: '5:00', over: false })
    expect(lensTimer(talk(297_600), left)).toEqual({ text: '0:03', over: false })
    expect(lensTimer(talk(299_999), left)).toEqual({ text: '0:01', over: false })
    expect(lensTimer(talk(300_000), left)).toEqual({ text: '0:00', over: true })
    expect(lensTimer(talk(301_000), left)).toEqual({ text: '+0:01', over: true })
    expect(lensTimer(talk(312_400), left)).toEqual({ text: '+0:12', over: true })
    expect(lensTimer(talk(372_000), left)).toEqual({ text: '+1:12', over: true })
  })
  it('since start counts up; with no limit, time left counts up too', () => {
    expect(lensTimer(talk(108_900), elapsed)).toEqual({ text: '1:48', over: false })
    expect(lensTimer(talk(400_000), elapsed)).toEqual({ text: '6:40', over: true }) // past the 5:00 limit
    expect(lensTimer(talk(400_000, null), elapsed)).toEqual({ text: '6:40', over: false })
    expect(lensTimer(talk(65_000, null), left)).toEqual({ text: '1:05', over: false })
  })
  it('in Q&A it counts the questions from when they started', () => {
    const qa: PitchClock = { elapsedMs: 345_000, limitS: 300, phase: 'qa', phaseStartedMs: 300_000 }
    expect(lensTimer(qa, left)).toEqual({ text: 'Q&A 0:45', over: false })
    expect(lensTimer(qa, elapsed)).toEqual({ text: 'Q&A 0:45', over: false })
    expect(lensTimer({ ...qa, phaseStartedMs: undefined }, left)).toEqual({ text: 'Q&A 0:00', over: false })
    expect(lensTimer({ ...qa, phaseStartedMs: 0 }, left)).toEqual({ text: 'Q&A 5:45', over: false })
  })
  it('off, or no clock yet: nothing', () => {
    expect(lensTimer(talk(108_000), off)).toBeNull()
    expect(lensTimer({ elapsedMs: 1, limitS: 300, phase: 'qa', phaseStartedMs: 0 }, off)).toBeNull()
    expect(lensTimer(null, left)).toBeNull()
  })
  it('sits in the corner away from the lines, as on the glasses (lines at the top: timer at the bottom)', () => {
    expect(timerCorner(left)).toBe('top')
    expect(timerCorner(withValue(std(), 'lens.position', 'middle'))).toBe('top')
    expect(timerCorner(withValue(std(), 'lens.position', 'top'))).toBe('bottom')
  })
  it('matches the glasses’ corner (glasses-rokid lib/clock.ts) second by second and in every position', () => {
    for (const s of [left, elapsed, off])
      for (const limitS of [300, null])
        for (const phase of ['talk', 'qa'] as const)
          for (let ms = 0; ms <= 420_000; ms += 3_700) {
            const c: PitchClock = { elapsedMs: ms, limitS, phase, phaseStartedMs: phase === 'qa' ? 200_000 : undefined }
            expect(lensTimer(c, s), `${s.lens.timer} ${limitS} ${phase} ${ms}`).toEqual(timerFace(s.lens.timer, limitS, ms, phase, phase === 'qa' ? 200_000 : 0))
          }
    for (const position of ['bottom', 'middle', 'top'] as const) expect(timerCorner(withValue(std(), 'lens.position', position))).toBe(glassesCorner(position))
  })
  it('the Settings sample shows each option its own way', () => {
    expect(sampleTimer(left)?.text).toBe('3:12')
    expect(sampleTimer(elapsed)?.text).toBe('1:48')
    expect(sampleTimer(off)).toBeNull()
    expect(cornerClock(-5)).toBe('0:00')
    expect(cornerClock(3600)).toBe('60:00')
  })
})
