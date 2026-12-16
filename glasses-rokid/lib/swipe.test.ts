import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SWIPE_PAIR_MS, onSwipeKey } from './swipe.ts'
import type { LastArrow } from './swipe.ts'

/** Feed key-ups with their times; return the swipes that started. */
function swipes(keys: Array<[string, number]>) {
  let last: LastArrow | null = null
  const out: Array<string | null> = []
  for (const [code, at] of keys) {
    const r = onSwipeKey(last, code, at)
    last = r.last
    if (r.arrow) out.push(r.swipe)
  }
  return out
}

// Key-ups from the Dec 16 run (self-test 1.0.4, server log), ms since the page opened.
test('a real swipe forward (GlobalHook, ArrowRight, ArrowDown 20 ms apart) is one swipe', () => {
  assert.deepEqual(swipes([['GlobalHook', 6650], ['ArrowRight', 6770], ['ArrowDown', 6790]]), ['forward', null])
})

test('a real swipe back (GlobalHook, ArrowLeft, ArrowUp 30 ms apart) is one swipe', () => {
  assert.deepEqual(swipes([['GlobalHook', 11090], ['ArrowLeft', 11310], ['ArrowUp', 11340]]), ['back', null])
})

test('the simulators send one arrow per swipe: still one swipe each', () => {
  assert.deepEqual(swipes([['ArrowDown', 1000], ['ArrowDown', 2000], ['ArrowUp', 3000]]), ['forward', 'forward', 'back'])
})

test('two real swipes forward a second apart are two swipes', () => {
  assert.deepEqual(swipes([['ArrowRight', 1000], ['ArrowDown', 1020], ['ArrowRight', 2000], ['ArrowDown', 2025]]), ['forward', null, 'forward', null])
})

test('arrows more than SWIPE_PAIR_MS apart, or in other directions, are separate swipes', () => {
  assert.deepEqual(swipes([['ArrowRight', 1000], ['ArrowDown', 1000 + SWIPE_PAIR_MS + 1]]), ['forward', 'forward'])
  assert.deepEqual(swipes([['ArrowRight', 1000], ['ArrowUp', 1020]]), ['forward', 'back'])
})

test('other keys are not arrows and keep the pairing as it was', () => {
  for (const code of ['Enter', 'GlobalHook', 'Backspace']) {
    const r = onSwipeKey({ dir: 'forward', at: 5 }, code, 10)
    assert.deepEqual(r, { last: { dir: 'forward', at: 5 }, arrow: false, swipe: null }, code)
  }
})
