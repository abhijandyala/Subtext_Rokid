import { describe, expect, it } from 'vitest'
import { CUE_TYPES, DEFAULT_SETTINGS, normalizeSettings, presetSettings, type SubtextSettings } from '../contract/settings'
import { isProblemStatus, lensClasses, linesFor, sampleView, SAMPLE_VIEW } from './lens-settings'
import { activePreset, applyPreset, getAt, groupChanges, isChanged, optionsFor, parseFillers, presetLabel, resetAll, resetGroup, ROWS, setLocked, settingsLine, withPace, withValue } from './settings-model'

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
