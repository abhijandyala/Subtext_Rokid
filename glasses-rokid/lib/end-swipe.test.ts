import { test } from 'node:test'
import assert from 'node:assert/strict'
import { END_CONFIRM_MS, onEndSwipe } from './end-swipe.ts'
import { onSwipeKey } from './swipe.ts'
import type { LastArrow } from './swipe.ts'

test('two swipes forward within 3 s end the pitch; one alone only arms it', () => {
  const a = onEndSwipe(null, 'forward', 1000, 'live')
  assert.deepEqual(a, { armedUntil: 1000 + END_CONFIRM_MS, end: false, consumed: true })
  assert.deepEqual(onEndSwipe(a.armedUntil, 'forward', 3000, 'live'), { armedUntil: null, end: true, consumed: true })
})

test('the arm runs out after 3 s', () => {
  const a = onEndSwipe(null, 'forward', 0, 'live')
  const late = onEndSwipe(a.armedUntil, 'forward', END_CONFIRM_MS + 1, 'live')
  assert.deepEqual(late, { armedUntil: 2 * END_CONFIRM_MS + 1, end: false, consumed: true })
})

test('a swipe back is recall: it leaves the arm to run out instead of cancelling it', () => {
  const a = onEndSwipe(null, 'forward', 0, 'live')
  assert.deepEqual(onEndSwipe(a.armedUntil, 'back', 100, 'live'), { armedUntil: a.armedUntil, end: false, consumed: true })
  assert.equal(onEndSwipe(a.armedUntil, 'back', END_CONFIRM_MS + 1, 'live').armedUntil, null)
})

test('one real swipe forward (GlobalHook, ArrowRight, ArrowDown) only arms, fast or slow; it never ends the pitch alone', () => {
  // 20 ms apart (most swipes) and 570 ms apart (the slow swipes of the Dec 16 21:50:45 run).
  for (const gap of [20, 570]) {
    let last: LastArrow | null = null
    let armed: number | null = null
    let ended = false
    for (const [code, at] of [['GlobalHook', 800], ['ArrowRight', 1000], ['ArrowDown', 1000 + gap]] as Array<[string, number]>) {
      const k = onSwipeKey(last, code, at)
      last = k.last
      if (k.swipe === null) continue
      const r = onEndSwipe(armed, k.swipe, at, 'live')
      armed = r.armedUntil
      ended = ended || r.end
    }
    assert.equal(ended, false, `gap ${gap}`)
    assert.equal(armed, 1000 + END_CONFIRM_MS, `gap ${gap}`)
  }
})

test('before Start and after End the swipes are Rokid\'s', () => {
  assert.equal(onEndSwipe(null, 'forward', 0, 'idle').consumed, false)
  assert.equal(onEndSwipe(null, 'forward', 0, 'ended').consumed, false)
  assert.equal(onEndSwipe(null, 'back', 0, 'ended').consumed, false)
})
