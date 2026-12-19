// The phone's lens settings → what the cue page draws (lib/lens-settings.ts with lib/lines.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TEXT_SIZES, defaultLook, isSentenceCue, lensClass, lensLook, shapeView, stripSlide } from './lens-settings.ts'
import type { LensLook } from './lens-settings.ts'
import { lensLines, pageRows } from './lines.ts'
import { FONTS, LINE_WIDTH, SAFETY_PX, measure } from './fit.ts'
import { EMPTY_VIEW, STATUS } from './view.ts'
import type { LensView } from './view.ts'
import { DEFAULT_SETTINGS, normalizeSettings } from './g2/settings.ts'

const v = (over: Partial<LensView>): LensView => ({ ...EMPTY_VIEW, ...over })
const look = (lens: Record<string, unknown> = {}, rest: Record<string, unknown> = {}): LensLook =>
  lensLook(normalizeSettings({ ...rest, lens: { ...DEFAULT_SETTINGS.lens, ...lens } }), false)
/** The rows the page would draw for this view during a pitch. */
const rows = (view: LensView, l: LensLook, pitching = true) => {
  const shaped = shapeView(view, l, pitching)
  return pageRows(lensLines(shaped, undefined, { fonts: l.fonts, bright: l.bright }), l.fonts, l.bright)
}
const full = v({ label: 'NEXT · SLIDE 4', cue: 'The ask · two introductions', mate: { sender: 'Adhvik', text: 'Mention the pilot' }, status: STATUS.listening, focus: 'cue' })

test('before any settings the page looks as it did: every line, status always, bottom', () => {
  const l = defaultLook(false)
  assert.deepEqual(shapeView(full, l, true), full)
  assert.deepEqual(rows(full, l).map(r => [r.key, r.cls, r.size]), [
    ['label', 'label op-60', 'px13'],
    ['cue', 'cue op-100', 'px24'],
    ['mate', 'mate op-60', 'px15'],
    ['status', 'status op-40', 'px13'],
  ])
  assert.equal(lensClass(l), 'lens pos-bottom')
  assert.equal(l.autoHideMs, 0)
  assert.equal(lensLook(null, true).debug, true)
})

test('the default settings: status only for problems, auto-hide 8 s, no debug line', () => {
  const l = lensLook(normalizeSettings(DEFAULT_SETTINGS), false)
  assert.deepEqual([l.problemsOnly, l.autoHideMs, l.debug, l.tap, l.blockWake, l.position], [true, 8000, false, 'hide', true, 'bottom'])
  assert.equal(lensLook(normalizeSettings({ lens: { debug: true } }), false).debug, true)
})

test('status line "problems": a fluent speaker sees a truly blank lens', () => {
  const l = look({ status_line: 'problems' })
  assert.deepEqual(rows(v({ status: STATUS.listening }), l), [])
  assert.deepEqual(rows(v({ status: STATUS.cuesDegraded }), l), [])
  for (const s of [STATUS.micLost, STATUS.reconnecting, STATUS.offline, STATUS.cuesDown, '20 s left · move to ask', 'Time up · ask'])
    assert.deepEqual(rows(v({ status: s }), l).map(r => r.text), [s], s)
  // Outside a pitch (standby, ended) the status always shows.
  assert.deepEqual(rows(v({ status: 'Ready · start on your phone' }), l, false).map(r => r.text), ['Ready · start on your phone'])
  assert.deepEqual(rows(v({ status: STATUS.ended }), l, false).map(r => r.text), [STATUS.ended])
  // "always" keeps Listening.
  assert.deepEqual(rows(v({ status: STATUS.listening }), look({ status_line: 'always' })).map(r => r.text), ['Listening'])
})

test('slide_label off: "NEXT · SLIDE 4" → "NEXT"; other references stay', () => {
  assert.equal(stripSlide('NEXT · SLIDE 4'), 'NEXT')
  assert.equal(stripSlide('BACK TO · SLIDE 12'), 'BACK TO')
  assert.equal(stripSlide('SCRIPT · PARA 6'), 'SCRIPT · PARA 6')
  assert.equal(rows(full, look({ slide_label: false }))[0].text, 'NEXT')
  assert.equal(rows(full, look({ slide_label: true }))[0].text, 'NEXT · SLIDE 4')
})

test('lines: cue only, cue + label, or all four', () => {
  const problem = { ...full, status: STATUS.micLost }
  const timing = { ...full, status: '20 s left · move to ask' }
  const all = look({ lines: 'all', status_line: 'always' })
  const cueLabel = look({ lines: 'cue_label', status_line: 'always' })
  const cue = look({ lines: 'cue', status_line: 'always' })
  assert.deepEqual(rows(full, all).map(r => r.key), ['label', 'cue', 'mate', 'status'])
  assert.deepEqual(rows(full, cueLabel).map(r => r.key), ['label', 'cue'])
  assert.deepEqual(rows(full, cue).map(r => r.key), ['cue'])
  // A problem still shows on a cue-only lens; timing advice doesn't.
  assert.deepEqual(rows(problem, cue).map(r => r.key), ['cue', 'status'])
  assert.deepEqual(rows(timing, cue).map(r => r.key), ['cue'])
})

test('teammate notes switched off (cues.types.notes) leave the teammate line out', () => {
  const l = look({ status_line: 'always' }, { cues: { types: { notes: false } } })
  assert.deepEqual(rows(full, l).map(r => r.key), ['label', 'cue', 'status'])
  const onlyMate = v({ mate: { sender: 'Adhvik', text: 'Mention the pilot' }, status: STATUS.listening, focus: 'mate' })
  assert.equal(shapeView(onlyMate, l, true).focus, null) // nothing left for a tap to hide
})

test('brightness "bright": faint lines go 40 → 60 and 60 → 100', () => {
  const l = look({ brightness: 'bright', status_line: 'always' })
  assert.deepEqual(rows(full, l).map(r => [r.key, r.cls]), [
    ['label', 'label op-100'],
    ['cue', 'cue op-100'],
    ['mate', 'mate op-100'],
    ['status', 'status op-60'],
  ])
  const r = rows(full, l)
  assert.equal(r[2].whoCls, 'op-100')
  assert.equal(r[3].markerCls, 'op-60')
  const normal = rows(full, look({ status_line: 'always' }))
  assert.deepEqual([normal[2].whoCls, normal[3].markerCls], ['op-60', 'op-40'])
})

test('text size: size classes and fitting both use the bigger fonts', () => {
  assert.equal(TEXT_SIZES.normal, FONTS)
  const large = look({ text_size: 'large', status_line: 'always' })
  const xl = look({ text_size: 'xl', status_line: 'always' })
  assert.deepEqual(rows(full, large).map(r => r.size), ['px16', 'px28', 'px18', 'px16'])
  assert.deepEqual(rows(full, xl).map(r => r.size), ['px18', 'px32', 'px20', 'px18'])
  // A cue that fits at 24 px is shortened at 32 px, to the real width, keeping its number.
  const view = v({ label: 'ANSWER · SLIDE 5', cue: 'Up to 30 paying customers', focus: 'cue' })
  const normalCue = lensLines(view).find(l => l.role === 'cue')!
  const xlCue = lensLines(view, undefined, { fonts: xl.fonts }).find(l => l.role === 'cue')!
  assert.equal(normalCue.text, 'Up to 30 paying customers')
  assert.notEqual(xlCue.text, normalCue.text)
  assert.match(xlCue.text, /Up to 30 paying/)
  assert.ok(measure(xlCue.text, xl.fonts.cue) <= LINE_WIDTH - SAFETY_PX, xlCue.text)
})

test('position switches the lens class', () => {
  assert.equal(lensClass(look({ position: 'top' })), 'lens pos-top')
  assert.equal(lensClass(look({ position: 'middle' })), 'lens pos-middle')
})

test('an auto-hidden cue leaves the lens with its label and no "hidden" marker', () => {
  const l = look({ status_line: 'problems' })
  const shaped = shapeView(full, l, true, true)
  assert.deepEqual([shaped.label, shaped.cue, shaped.focus], [null, null, 'mate'])
  assert.deepEqual(pageRows(lensLines(shapeView({ ...full, mate: null }, l, true, true))), [])
})

test('controls: tap nothing, wake not blocked', () => {
  const l = lensLook(normalizeSettings({ controls: { tap: 'nothing', block_wake: false } }), false)
  assert.deepEqual([l.tap, l.blockWake], ['nothing', false])
})

test('announce: the status shows whatever the settings say (Start, or a tap that found nothing)', () => {
  const quiet = lensLook({ ...DEFAULT_SETTINGS, lens: { ...DEFAULT_SETTINGS.lens, status_line: 'problems' } }, false)
  const blank: LensView = { label: null, cue: null, mate: null, status: 'Listening', focus: null, sim: false }
  assert.equal(shapeView(blank, quiet, true).status, null) // a fluent speaker: blank lens
  assert.equal(shapeView(blank, quiet, true, false, true).status, 'Listening')
  const cueOnly = lensLook({ ...DEFAULT_SETTINGS, lens: { ...DEFAULT_SETTINGS.lens, lines: 'cue' } }, false)
  assert.equal(shapeView(blank, cueOnly, true).status, null)
  assert.equal(shapeView(blank, cueOnly, true, false, true).status, 'Listening')
  // It never invents a cue: an auto-hidden one stays hidden.
  const withCue: LensView = { ...blank, label: 'NEXT', cue: 'Traction', focus: 'cue' }
  assert.equal(shapeView(withCue, quiet, true, true, true).cue, null)
})

test('Dec 19: a NEXT cue that is a sentence is drawn like the steady line, whole', () => {
  const l = defaultLook()
  const sentence = 'Most speakers rehearse with slides, then a judge asks about pricing on slide two.'
  const shaped = shapeView(v({ label: 'NEXT · SLIDE 2', cue: sentence, focus: 'cue' }), l, true)
  assert.equal(shaped.steady, true)
  const rows = lensLines(shaped).filter(r => r.role === 'cue' || r.role === 'cue2')
  assert.equal(rows.map(r => r.text).join(' '), sentence)
  // The short outline form and other cue kinds keep the cue look.
  assert.equal(isSentenceCue('NEXT · SLIDE 2', 'How it works · glasses listen'), false)
  assert.equal(isSentenceCue('ANSWER · SLIDE 4', 'First customer came within 48 hours of launch.'), true) // Dec 19: answers are sentences too
  assert.equal(isSentenceCue('TIME', 'Over 0:30 · wrap up and take questions now'), false)
  assert.equal(isSentenceCue('BACK TO · SLIDE 3', 'Our glasses listen during the talk.'), true)
  assert.equal(shapeView(v({ label: 'NEXT · SLIDE 2', cue: 'How it works · glasses listen', focus: 'cue' }), l, true).steady, undefined)
})

test('Dec 19: an answer comes up with the steady line on: the line stays under it, one dim row; the answer reads as a sentence', () => {
  const l = defaultLook()
  const under = { id: 'l-4', label: 'NEXT · SLIDE 3', cue: 'One change crossed five systems across four teams, and no one saw the crash.', script: false }
  const shaped = shapeView(v({ label: 'ANSWER · WEB', cue: 'It happened on July 19, 2024, and it hit millions of Windows PCs.', focus: 'cue', under }), l, true)
  assert.equal(shaped.steady, true)
  assert.equal(shaped.below, under.cue)
  const rows = lensLines(shaped)
  const roles = rows.map(r => r.role)
  assert.deepEqual(roles.filter(r => r !== 'cue3' && r !== 'cue4' && r !== 'next2').slice(0, 4), ['label', 'cue', 'cue2', 'next'])
  const next = rows.find(r => r.role === 'next')!
  assert.equal(next.opacity, 60)
  assert.ok(next.text.length > 10)
  // No cue: the line itself fills the cue's place, nothing below.
  const plain = shapeView(v({ under }), l, true)
  assert.equal(plain.below, undefined)
  assert.equal(plain.cue, under.cue)
})
