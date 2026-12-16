import { test } from 'node:test'
import assert from 'node:assert/strict'
import { onNavSwipe } from './nav.ts'
import { onSwipeKey } from './swipe.ts'
import type { LastArrow } from './swipe.ts'
import { initialTaps, onKey } from './taps.ts'
import { EMPTY_VIEW } from './view.ts'

test('swipe forward shows the next frame', () => {
  assert.deepEqual(onNavSwipe(0, 5, 'forward', true), { index: 1, changed: true, consumed: true })
})

test('swipe back shows the previous frame', () => {
  assert.deepEqual(onNavSwipe(3, 5, 'back', true), { index: 2, changed: true, consumed: true })
})

test('clamped at both ends, no wrap, still consumed so Rokid does not scroll', () => {
  assert.deepEqual(onNavSwipe(4, 5, 'forward', true), { index: 4, changed: false, consumed: true })
  assert.deepEqual(onNavSwipe(0, 5, 'back', true), { index: 0, changed: false, consumed: true })
})

test('the second arrow of a swipe (null) is consumed but does not move', () => {
  assert.deepEqual(onNavSwipe(2, 5, null, true), { index: 2, changed: false, consumed: true })
})

test('with DEMO off, swipes are left to Rokid', () => {
  for (const swipe of ['forward', 'back', null] as const) assert.deepEqual(onNavSwipe(2, 5, swipe, false), { index: 2, changed: false, consumed: false })
})

test('a real swipe (GlobalHook, ArrowRight, ArrowDown) moves exactly one frame and leaves the taps alone', () => {
  const ctx = { view: { ...EMPTY_VIEW, cue: 'First customer · 48 hours', focus: 'cue' as const }, phase: 'live' as const }
  const taps = onKey(initialTaps(), 'Enter', 0, ctx).state // cue hidden
  const hook = onKey(taps, 'GlobalHook', 1000, ctx)
  assert.deepEqual(hook.state, taps)
  let last: LastArrow | null = null
  let index = 2
  for (const [code, at] of [['GlobalHook', 1000], ['ArrowRight', 1120], ['ArrowDown', 1140]] as Array<[string, number]>) {
    const k = onSwipeKey(last, code, at)
    last = k.last
    if (k.arrow) index = onNavSwipe(index, 5, k.swipe, true).index
  }
  assert.equal(index, 3)
})

test('an empty frame list never moves', () => {
  assert.deepEqual(onNavSwipe(0, 0, 'forward', true), { index: 0, changed: false, consumed: false })
})
