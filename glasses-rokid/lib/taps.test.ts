import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOUBLE_AFTER_TAP_MS, DUPLICATE_MS, hideFocus, initialTaps, onKey, showHidden } from './taps.ts'
import type { TapContext, TapState } from './taps.ts'
import { EMPTY_VIEW, STATUS } from './view.ts'
import type { LensView } from './view.ts'

// Demo frames 'teammate' (GLANCE_FRAMES prd-example) and 'teammate-focus' (LENS_FIXTURES focus-on-mate).
const prd: LensView = { ...EMPTY_VIEW, label: 'DECK · SLIDE 4', cue: 'First customer · 48 hours', mate: { sender: 'Adhvik', text: 'Mention the pilot' }, status: STATUS.listening, focus: 'cue' }
const focusMate: LensView = { ...prd, cue: 'Recurring revenue · $30/month', status: null, focus: 'mate' }
const cueOnly: LensView = { ...EMPTY_VIEW, label: 'ANSWER · SLIDE 5', cue: 'Up to 30 paying customers', status: STATUS.listening, focus: 'cue' }
const live = (view: LensView): TapContext => ({ view, phase: 'live' })

/** Press keys one second apart (no double-tap pairing, no repeats) unless times are given. */
function press(ctx: TapContext, keys: Array<string | [string, number]>, start: TapState = initialTaps()) {
  let state = start
  let t = 10_000
  const results = []
  for (const k of keys) {
    const [code, at] = typeof k === 'string' ? [k, (t += 1000)] : k
    const r = onKey(state, code, at, ctx)
    state = r.state
    results.push(r)
  }
  return { state, results, last: results[results.length - 1] }
}

test('a tap hides the cue first, a second tap the teammate note (G2 dismiss)', () => {
  const { results, state } = press(live(prd), ['Enter', 'Enter'])
  assert.deepEqual(results.map(r => r.action), ['hide-cue', 'hide-mate'])
  assert.deepEqual(state.hidden, { cue: true, mate: true })
  assert.ok(results.every(r => r.consumed))
})

test('with the focus on the note, a tap hides the note first', () => {
  const { last, state } = press(live(focusMate), ['Enter'])
  assert.equal(last.action, 'hide-mate')
  assert.deepEqual(state.hidden, { cue: false, mate: true })
})

test('a tap with nothing left to hide does nothing, but is still kept from Rokid', () => {
  const { results } = press(live(cueOnly), ['Enter', 'Enter'])
  assert.deepEqual(results.map(r => [r.action, r.consumed]), [['hide-cue', true], ['none', true]])
})

test('a double tap brings back the most recently hidden line, then the one before (G2 recall)', () => {
  const { results, state } = press(live(prd), ['Enter', 'Enter', 'Backspace', 'Backspace'])
  assert.deepEqual(results.map(r => r.action), ['hide-cue', 'hide-mate', 'recall-mate', 'recall-cue'])
  assert.deepEqual(state.hidden, { cue: false, mate: false })
})

test('a double tap with nothing hidden never closes Subtext mid-pitch, and says so for the flash', () => {
  const { last, state } = press(live(prd), ['Backspace'])
  assert.deepEqual([last.action, last.consumed], ['nothing-to-recall', true])
  assert.deepEqual(state.hidden, { cue: false, mate: false })
})

test('a tap right before a double tap is undone first, then recall runs (G2 rollbackTap)', () => {
  // Cue hidden a while ago; then a tap hides the note and a double tap follows 200 ms later.
  const { results, state } = press(live(prd), ['Enter', ['Enter', 20_000], ['Backspace', 20_200]])
  assert.deepEqual(results.map(r => r.action), ['hide-cue', 'hide-mate', 'undo-and-recall'])
  // The note's tap is undone and the cue is recalled: everything shows.
  assert.deepEqual(state.hidden, { cue: false, mate: false })
})

test('a tap more than 350 ms before a double tap is a real tap: recall brings back only what it hid', () => {
  const { results, state } = press(live(prd), [['Enter', 20_000], ['Backspace', 20_000 + DOUBLE_AFTER_TAP_MS + 1]])
  assert.deepEqual(results.map(r => r.action), ['hide-cue', 'recall-cue'])
  assert.deepEqual(state.hidden, { cue: false, mate: false })
})

test('a double tap on the Ended frame is left to Rokid, so Subtext closes', () => {
  const { last } = press({ view: { ...EMPTY_VIEW, status: STATUS.ended }, phase: 'ended' }, ['Backspace'])
  assert.deepEqual([last.action, last.consumed], ['none', false])
})

test('before Start, a tap does nothing and a double tap is left to Rokid, so Subtext closes (as on G2)', () => {
  const ctx: TapContext = { view: { ...EMPTY_VIEW, status: STATUS.ready }, phase: 'idle' }
  const { results } = press(ctx, ['Enter', 'Backspace'])
  assert.deepEqual(results.map(r => [r.action, r.consumed]), [['none', true], ['none', false]])
})

test('GlobalHook is swallowed and changes nothing; a real tap is GlobalHook then Enter', () => {
  const start = press(live(prd), ['Enter']).state
  const hook = onKey(start, 'GlobalHook', 50_000, live(prd))
  assert.deepEqual([hook.action, hook.consumed], ['none', true])
  assert.deepEqual(hook.state, start)
  const tap = onKey(hook.state, 'Enter', 50_001, live(prd))
  assert.equal(tap.action, 'hide-mate')
})

test('GlobalHook between a tap and a double tap keeps the undo pairing', () => {
  const { results } = press(live(prd), [['Enter', 20_000], ['GlobalHook', 20_150], ['Backspace', 20_151]])
  assert.deepEqual(results.map(r => r.action), ['hide-cue', 'none', 'recall-cue'])
})

test('the same key again within 100 ms is a firmware repeat and is ignored', () => {
  const { results, state } = press(live(prd), [['Enter', 20_000], ['Enter', 20_000 + DUPLICATE_MS - 1]])
  assert.deepEqual(results.map(r => [r.action, r.consumed]), [['hide-cue', true], ['none', true]])
  assert.deepEqual(state.hidden, { cue: true, mate: false })
})

test('swipes and other keys are not taps', () => {
  for (const code of ['ArrowUp', 'ArrowDown', 'Escape']) {
    const r = onKey(initialTaps(), code, 0, live(prd))
    assert.deepEqual([r.action, r.consumed], ['none', false], code)
  }
})

test("the phone's Hide hides what a tap would; Show brings the cue back first", () => {
  const view: LensView = { ...EMPTY_VIEW, label: 'NEXT · SLIDE 4', cue: 'The ask', mate: { sender: 'Adhvik', text: 'Pilot' }, status: 'Listening', focus: 'cue' }
  let s = initialTaps()
  let r = hideFocus(s, view)
  assert.equal(r.action, 'hide-cue')
  s = r.state
  r = hideFocus(s, view)
  assert.equal(r.action, 'hide-mate')
  s = r.state
  assert.deepEqual(s.hidden, { cue: true, mate: true })
  r = showHidden(s)
  assert.equal(r.action, 'recall-cue') // the cue, though the note was hidden last
  s = r.state
  r = showHidden(s)
  assert.equal(r.action, 'recall-mate')
  assert.deepEqual(r.state.hidden, { cue: false, mate: false })
  assert.equal(showHidden(r.state).action, 'nothing-to-recall')
  assert.equal(hideFocus(initialTaps(), EMPTY_VIEW).action, 'none')
})
