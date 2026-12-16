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

// The 21:50:45 key-log run (Dec 16): slower swipes, arrows 430–570 ms apart. The 150 ms window
// counted each as two swipes; one swipe forward would have armed and confirmed the end at once.
test('slow real swipes (arrows up to 570 ms apart) are still one swipe each: the GlobalHook marks each gesture', () => {
  const run: Array<[string, number]> = [
    ['GlobalHook', 1420], ['ArrowRight', 2380], ['ArrowDown', 2950],
    ['GlobalHook', 4190], ['ArrowRight', 5090], ['ArrowDown', 5520],
    ['GlobalHook', 7280], ['ArrowLeft', 8470], ['ArrowUp', 9040],
  ]
  assert.deepEqual(swipes(run), ['forward', null, 'forward', null, 'back', null])
})

test('after a GlobalHook there is no time limit: a very slow swipe stays one swipe', () => {
  assert.deepEqual(swipes([['GlobalHook', 0], ['ArrowRight', 100], ['ArrowDown', 100 + 5 * SWIPE_PAIR_MS]]), ['forward', null])
})

test('two quick real swipes the same way are two swipes: each has its own GlobalHook', () => {
  assert.deepEqual(swipes([['GlobalHook', 0], ['ArrowRight', 100], ['ArrowDown', 120], ['GlobalHook', 300], ['ArrowRight', 400], ['ArrowDown', 420]]), ['forward', null, 'forward', null])
})

test('every key-log run on the glasses (Dec 16, 21:50–21:51) counts one swipe per gesture', () => {
  // Key-ups of the swipes in the other four runs, from the Railway log.
  const runs: Array<Array<[string, number]>> = [
    [['GlobalHook', 7490], ['ArrowRight', 7740], ['ArrowDown', 7760], ['GlobalHook', 9030], ['ArrowRight', 9170], ['ArrowDown', 9190]],
    [['GlobalHook', 1590], ['ArrowRight', 1770], ['ArrowDown', 1790], ['GlobalHook', 4430], ['ArrowLeft', 4660], ['ArrowUp', 4680]],
    [['GlobalHook', 2140], ['ArrowRight', 2420], ['ArrowDown', 2440], ['GlobalHook', 3410], ['ArrowRight', 3590], ['ArrowDown', 3610], ['GlobalHook', 4390], ['ArrowLeft', 4620], ['ArrowUp', 4640]],
  ]
  for (const run of runs) assert.equal(swipes(run).filter(s => s !== null).length, run.filter(([c]) => c === 'GlobalHook').length)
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

test('other keys are not arrows and keep the pairing as it was; a GlobalHook starts a new gesture', () => {
  for (const code of ['Enter', 'Backspace']) {
    const r = onSwipeKey({ dir: 'forward', at: 5, hook: false }, code, 10)
    assert.deepEqual(r, { last: { dir: 'forward', at: 5, hook: false }, arrow: false, swipe: null }, code)
  }
  assert.deepEqual(onSwipeKey({ dir: 'forward', at: 5, hook: true }, 'GlobalHook', 10), { last: { dir: null, at: 10, hook: true }, arrow: false, swipe: null })
})
