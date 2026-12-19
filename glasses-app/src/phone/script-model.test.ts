import { describe, expect, it } from 'vitest'
import type { Correction, PrepView } from './api'
import {
  checkEdit,
  clampIndex,
  correctionsPath,
  counterText,
  fitLine,
  lensLabel,
  LINE_MAX,
  lineCorrection,
  pointVersion,
  progressText,
  revertCorrection,
  scriptLines,
  SOURCE_TAGS,
  speakable,
} from './script-model'

const ref = (n: number, source_id = 'deck') => ({ source_id, revision: 1, ref: `slide ${n}` })
const para = (n: number) => ({ source_id: 'script', revision: 1, ref: `para ${n}` })

function prep(over: Partial<PrepView> = {}): PrepView {
  return {
    assistant: 'connected',
    pending: false,
    simulated: false,
    unresolved: 0,
    conflicts: [],
    corrections: [],
    prep: {
      unreadable: [],
      sections: [
        {
          section_id: 's-problem',
          title: 'THE PROBLEM.',
          points: [
            { point_id: 'p1', summary: 'Errands · 3 hours a week', details: [], sources: [ref(2)], line: 'Most of us lose three hours a week just running errands.', line_source: 'written' },
            { point_id: 'p2', summary: 'No car · 68%', details: [], sources: [ref(2)], line: 'And 68% of first-years don’t have a car.', line_source: 'outline' },
          ],
        },
        { section_id: 's-empty', title: 'Nothing here', points: [] },
        {
          section_id: 's-traction',
          title: 'Traction',
          points: [
            { point_id: 'p3', summary: 'Orders · 1,200 a week', details: [], sources: [para(4), ref(4)], line: 'Ten weeks in, we’re doing 1,200 orders a week.', line_source: 'script' },
            { point_id: 'p4', summary: 'Sign-ups · 4,100 in 10 weeks', details: [], sources: [ref(4)], line: 'We leverage a seamless sign-up flow.', line_source: 'written' },
          ],
        },
      ],
    },
    ...over,
  }
}

const cor = (over: Partial<Correction>): Correction => ({
  correction_id: 'c1',
  conflict_id: null,
  point_id: 'p1',
  resolution: 'custom_value',
  option_index: null,
  value: 'We lose three hours a week to errands.',
  via: 'phone',
  version: 1,
  at: 0,
  status: 'saved',
  ...over,
})

describe('scriptLines', () => {
  it('lists every point’s line in order, grouped by slide, skipping empty sections', () => {
    const s = scriptLines(prep())
    expect(s.groups.map(g => g.heading)).toEqual(['Slide 2 · The problem', 'Slide 4 · Traction'])
    expect(s.items.map(i => [i.index, i.point_id])).toEqual([
      [0, 'p1'],
      [1, 'p2'],
      [2, 'p3'],
      [3, 'p4'],
    ])
    expect(s.groups[1].items.map(i => i.index)).toEqual([2, 3])
    expect(s.missing).toBe(0)
    expect(s.removed).toBe(0)
    expect(s.offLens).toBe(0)
  })
  it('tags where each line came from', () => {
    const s = scriptLines(prep())
    expect(s.items.map(i => i.tag)).toEqual(['Written from your slides', 'From the outline', 'From your script', 'Written from your slides'])
    expect(SOURCE_TAGS).toEqual({ yours: 'Your edit', script: 'From your script', written: 'Written from your slides', outline: 'From the outline' })
  })
  it('checks written lines but never the speaker’s own script', () => {
    const s = scriptLines(prep())
    expect(s.items[3].lint.map(h => h.reason)).toEqual(['“leverage”', '“seamless”'])
    const p = prep()
    p.prep!.sections[2].points[0].line = 'Here’s the thing: we’re fast.'
    expect(scriptLines(p).items[2].lint).toEqual([])
  })
  it('shows the speaker’s newest edit at once, before the service uses it', () => {
    const p = prep({ corrections: [cor({ version: 1, value: 'First try.', status: 'replaced' }), cor({ correction_id: 'c2', version: 2, value: 'We lose three hours a week to errands.', status: 'sent' })] })
    const item = scriptLines(p).items[0]
    expect(item.text).toBe('We lose three hours a week to errands.')
    expect(item.source).toBe('yours')
    expect(item.tag).toBe('Your edit')
    expect(item.edit?.correction_id).toBe('c2')
    expect(item.before).toBe('Most of us lose three hours a week just running errands.')
  })
  it('has no written line to go back to once the service sends the edit as the line', () => {
    const p = prep({ corrections: [cor({ status: 'in_use' })] })
    p.prep!.sections[0].points[0].line = 'We lose three hours a week to errands.'
    p.prep!.sections[0].points[0].line_source = 'yours'
    const item = scriptLines(p).items[0]
    expect(item.source).toBe('yours')
    expect(item.before).toBeNull()
  })
  it('leaves out points the speaker stopped using', () => {
    const s = scriptLines(prep({ corrections: [cor({ point_id: 'p2', resolution: 'exclude', value: null })] }))
    expect(s.items.map(i => i.point_id)).toEqual(['p1', 'p3', 'p4'])
    expect(s.items.map(i => i.index)).toEqual([0, 1, 2])
    expect(s.removed).toBe(1)
  })
  it('a point used again after being removed comes back', () => {
    const s = scriptLines(prep({ corrections: [cor({ point_id: 'p2', resolution: 'exclude', value: null, status: 'replaced' }), cor({ correction_id: 'c2', point_id: 'p2', version: 2, value: 'No car, no groceries.' })] }))
    expect(s.items[1].text).toBe('No car, no groceries.')
  })
  it('leaves out points the service sends no line for: the lens never shows them', () => {
    const p = prep()
    // A web address on the last slide, and a teammate's part: the service sends no line.
    delete p.prep!.sections[0].points[1].line
    delete p.prep!.sections[0].points[1].line_source
    p.prep!.sections[2].points.push({ point_id: 'p5', summary: 'campuscrate.com', details: [], sources: [ref(9)] })
    const s = scriptLines(p)
    expect(s.items.map(i => i.point_id)).toEqual(['p1', 'p3', 'p4'])
    expect(s.offLens).toBe(2)
    expect(s.missing).toBe(0)
  })
  it('never shows an edit of a point the lens skips', () => {
    const p = prep({ corrections: [cor({ point_id: 'p5', value: 'Find us at campuscrate.com.' })] })
    p.prep!.sections[2].points.push({ point_id: 'p5', summary: 'campuscrate.com', details: [], sources: [ref(9)] })
    expect(scriptLines(p).items.map(i => i.point_id)).not.toContain('p5')
  })
  it('shows an edit cut where the lens cuts it, and checks it whole', () => {
    const long = 'We lose three hours a week to errands, and that is time nobody on campus can spare in finals week at all.'
    const item = scriptLines(prep({ corrections: [cor({ value: long })] })).items[0]
    expect(item.text).toBe(fitLine(long))
    expect(item.text.length).toBeLessThanOrEqual(LINE_MAX)
    expect(item.text.endsWith('…')).toBe(true)
    expect(item.lint.map(h => h.rule)).toEqual(['long'])
  })
  it('marks a line going back to the written one until the service sends it', () => {
    const undo = cor({ correction_id: 'c2', resolution: 'use_option', option_index: 0, value: null, version: 2, status: 'sent' })
    const p = prep({ corrections: [cor({ status: 'replaced' }), undo] })
    p.prep!.sections[0].points[0].line = 'We lose three hours a week to errands.'
    p.prep!.sections[0].points[0].line_source = 'yours'
    const item = scriptLines(p).items[0]
    expect(item).toMatchObject({ edit: null, source: 'yours', tag: 'Going back to the written line' })
    expect(item.undo?.correction_id).toBe('c2')
    // Once the service sends the written line, it's just that line again.
    p.prep!.sections[0].points[0].line = 'Most of us lose three hours a week just running errands.'
    p.prep!.sections[0].points[0].line_source = 'written'
    expect(scriptLines(p).items[0]).toMatchObject({ undo: null, source: 'written', tag: 'Written from your slides' })
  })
  it('checks the talk as a whole: the same opener again is flagged, never in their script', () => {
    const p = prep()
    p.prep!.sections[0].points[0].line = 'So, most of us lose three hours a week to errands.'
    p.prep!.sections[0].points[1].line = 'So, 68% of first-years don’t have a car.'
    p.prep!.sections[2].points[0].line = 'So, ten weeks in, we do 1,200 orders a week.'
    const s = scriptLines(p)
    expect(s.items[1].lint.map(h => h.reason)).toEqual(['“So” again'])
    expect(s.items[2].lint).toEqual([])
  })
  it('stands the summary in for a missing line (an older service)', () => {
    const p = prep()
    for (const sec of p.prep!.sections) for (const pt of sec.points) (delete pt.line, delete pt.line_source)
    const s = scriptLines(p)
    expect(s.missing).toBe(4)
    expect(s.items[0]).toMatchObject({ text: 'Errands · 3 hours a week', source: null, tag: null, label: 'NEXT · SLIDE 2' })
  })
  it('is empty with nothing learned', () => {
    expect(scriptLines(prep({ prep: null }))).toEqual({ groups: [], items: [], removed: 0, missing: 0, offLens: 0 })
  })
})

describe('lensLabel', () => {
  it('is NEXT and the slide, or SCRIPT and the script ref, as the service writes it', () => {
    expect(lensLabel({ sources: [ref(3)] }, 'written')).toBe('NEXT · SLIDE 3')
    expect(lensLabel({ sources: [ref(3)] }, 'yours')).toBe('NEXT · SLIDE 3')
    expect(lensLabel({ sources: [ref(4), para(6)] }, 'script')).toBe('SCRIPT · PARA 6')
    expect(lensLabel({ sources: [ref(4), { source_id: 'deck', revision: 1, ref: 'speaker notes 4' }] }, 'script')).toBe('SCRIPT · SPEAKER NOTES 4')
    expect(lensLabel({ sources: [] }, null)).toBe('NEXT')
  })
})

describe('moving through the script', () => {
  it('counts and stays in range', () => {
    expect(progressText(2, 24)).toBe('3 of 24')
    expect(clampIndex(-1, 5)).toBe(0)
    expect(clampIndex(9, 5)).toBe(4)
    expect(clampIndex(3, 0)).toBe(0)
  })
  it('reads the line as said', () => {
    expect(speakable('Traction · 1,200 orders a week')).toBe('Traction, 1,200 orders a week')
    expect(speakable('We break even at 2,000…')).toBe('We break even at 2,000')
  })
})

describe('checkEdit', () => {
  it('tidies spaces and accepts a changed line', () => {
    expect(checkEdit('  We lose three\nhours a week.  ', 'Old line.')).toEqual({ ok: true, value: 'We lose three hours a week.' })
  })
  it('refuses an empty line, one too long for the lens, and an unchanged one', () => {
    expect(checkEdit('   ', 'Old')).toEqual({ ok: false, problem: 'Write the line first.' })
    expect(checkEdit('x'.repeat(LINE_MAX + 1), 'Old')).toEqual({ ok: false, problem: `Keep it to ${LINE_MAX} characters so it fits the lens.` })
    expect(checkEdit('x'.repeat(LINE_MAX), 'Old').ok).toBe(true)
    expect(checkEdit(' Same  line. ', 'Same line.')).toEqual({ ok: false, problem: null })
  })
  it('counts the tidied characters', () => {
    expect(LINE_MAX).toBe(90)
    expect(counterText('  two  words ')).toBe('9 / 90')
  })
})

describe('fitLine', () => {
  it('cuts at a word to 90 characters with “…”, like the service', () => {
    expect(fitLine('  A short  line. ')).toBe('A short line.')
    const cut = fitLine(`${'word '.repeat(30)}end`)
    expect(cut.length).toBeLessThanOrEqual(LINE_MAX)
    expect(cut).toMatch(/word…$/)
    expect(fitLine(`${'a'.repeat(50)}, ${'b'.repeat(50)}`)).toBe(`${'a'.repeat(50)}…`)
  })
})

describe('revertCorrection', () => {
  it('is a use_option on the point, the service’s undo, against the decisions seen', () => {
    const seen = [cor({ version: 1 }), cor({ version: 2 })]
    expect(revertCorrection('p1', seen)).toEqual({ point_id: 'p1', resolution: 'use_option', option_index: 0, version: 2 })
  })
})

describe('lineCorrection', () => {
  it('is the point correction What it learned sends, against the decisions seen', () => {
    expect(lineCorrection('p1', 'New line.', [])).toEqual({ point_id: 'p1', resolution: 'custom_value', value: 'New line.', version: 0 })
    const seen = [cor({ version: 1 }), cor({ version: 3 }), cor({ point_id: 'p2', version: 7 }), cor({ point_id: null, conflict_id: 'k', version: 9 })]
    expect(pointVersion(seen, 'p1')).toBe(3)
    expect(lineCorrection('p1', 'New line.', seen)).toEqual({ point_id: 'p1', resolution: 'custom_value', value: 'New line.', version: 3 })
    expect(correctionsPath('talk 1')).toBe('/talks/talk%201/corrections')
  })
})
