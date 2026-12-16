// Temple swipes, as the real glasses send them (self-test 1.0.4 on Dec 16, 2026, read from the
// server log; docs/rokid/step6-selftest.md, "Results on the glasses"):
//   - swipe forward: GlobalHook, then ArrowRight and ArrowDown, the two arrows within ~30 ms;
//   - swipe back:    GlobalHook, then ArrowLeft and ArrowUp, the two arrows within ~30 ms.
// Studio's simulator and aix preview send only ArrowDown / ArrowUp. So the first arrow of a
// direction starts a swipe, and another arrow in the same direction within SWIPE_PAIR_MS is the
// rest of that same swipe: one physical swipe is one swipe, never two (it must not both arm and
// confirm the end). GlobalHook is lib/taps.ts's business.

/** Two arrows in one direction this close together are one swipe. The device sends them ~20–30 ms
 *  apart; two real swipes are hundreds of ms apart. */
export const SWIPE_PAIR_MS = 150

export type SwipeDir = 'forward' | 'back'

export interface LastArrow {
  dir: SwipeDir
  at: number
}

export interface SwipeKey {
  /** Keep this for the next key. */
  last: LastArrow | null
  /** The key was an arrow: the page should keep it from Rokid whenever it handles swipes. */
  arrow: boolean
  /** A new swipe started with this key; null for a non-arrow or the rest of a swipe. */
  swipe: SwipeDir | null
}

const DIR: Record<string, SwipeDir> = { ArrowRight: 'forward', ArrowDown: 'forward', ArrowLeft: 'back', ArrowUp: 'back' }

export function swipeDir(code: string): SwipeDir | null {
  return DIR[code] ?? null
}

export function onSwipeKey(last: LastArrow | null, code: string, now: number): SwipeKey {
  const dir = swipeDir(code)
  if (dir === null) return { last, arrow: false, swipe: null }
  const rest = last !== null && last.dir === dir && now - last.at <= SWIPE_PAIR_MS
  return { last: { dir, at: now }, arrow: true, swipe: rest ? null : dir }
}
