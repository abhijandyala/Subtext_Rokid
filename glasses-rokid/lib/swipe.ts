// Temple swipes, as the real glasses send them (self-test 1.0.4 on Dec 16, 2026, read from the
// server log; docs/rokid/step6-selftest.md, "Results on the glasses"):
//   - swipe forward: GlobalHook, then ArrowRight and ArrowDown, the two arrows within ~30 ms;
//   - swipe back:    GlobalHook, then ArrowLeft and ArrowUp, the two arrows within ~30 ms.
// The gap between the two arrows depends on the swipe: 20–30 ms for most, but 430–570 ms for the
// slower swipes of the 21:50:45 key-log run (Dec 16). Every gesture starts with its own GlobalHook
// and none came between the two arrows of one swipe, so a GlobalHook starts a new gesture: after
// it, the first arrow of a direction is a swipe and more arrows that way, however late, are the
// rest of it, until the next GlobalHook. Studio's simulator and aix preview send only ArrowDown /
// ArrowUp, aix preview with no GlobalHook, so without a hook another arrow the same way within
// SWIPE_PAIR_MS is still the same swipe.
// One physical swipe is one swipe, never two: it must not both arm and confirm the end.

/** Without a GlobalHook in between, arrows one way this close together are one swipe. Above the
 *  570 ms seen on the glasses; a person can't swipe twice that fast. */
export const SWIPE_PAIR_MS = 800

export type SwipeDir = 'forward' | 'back'

export interface LastArrow {
  /** The direction of the swipe in progress; null right after a GlobalHook. */
  dir: SwipeDir | null
  at: number
  /** This gesture began with a GlobalHook, as on the glasses: no time limit until the next one. */
  hook: boolean
}

export interface SwipeKey {
  /** Keep this for the next key. */
  last: LastArrow | null
  /** The key was an arrow: the page should keep it from Rokid whenever it handles swipes. */
  arrow: boolean
  /** A new swipe started with this key; null for a non-arrow or the rest of a swipe. Pass every
   *  key, GlobalHook included, and keep `last`. */
  swipe: SwipeDir | null
}

const DIR: Record<string, SwipeDir> = { ArrowRight: 'forward', ArrowDown: 'forward', ArrowLeft: 'back', ArrowUp: 'back' }

export function swipeDir(code: string): SwipeDir | null {
  return DIR[code] ?? null
}

export function onSwipeKey(last: LastArrow | null, code: string, now: number): SwipeKey {
  // A new gesture: whatever arrows come next are a new swipe.
  if (code === 'GlobalHook') return { last: { dir: null, at: now, hook: true }, arrow: false, swipe: null }
  const dir = swipeDir(code)
  if (dir === null) return { last, arrow: false, swipe: null }
  const hook = last !== null && last.hook
  const rest = last !== null && last.dir === dir && (hook || now - last.at <= SWIPE_PAIR_MS)
  return { last: { dir, at: now, hook }, arrow: true, swipe: rest ? null : dir }
}
