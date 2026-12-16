// Demo navigation: temple swipes step through lib/demo.ts frames.
//
// lib/swipe.ts turns the arrows into swipes (the real glasses send ArrowRight + ArrowDown for one
// swipe forward and ArrowLeft + ArrowUp for one swipe back; the simulators send only the second
// arrow). In demo mode the swipes are ours: forward and back move one frame, clamped at the first
// and last frame (no wrap), and every arrow is consumed so Rokid doesn't scroll the page. Outside
// demo mode they're left to Rokid. GlobalHook is lib/taps.ts's business: navigation ignores it.
import type { SwipeDir } from './swipe.ts'

export interface NavResult {
  index: number
  /** True when a different frame is now showing. */
  changed: boolean
  /** The page should call preventDefault(). */
  consumed: boolean
}

/** `swipe` is null for the second arrow of a swipe: consumed, but no move. */
export function onNavSwipe(index: number, count: number, swipe: SwipeDir | null, demo: boolean): NavResult {
  if (!demo || count <= 0) return { index, changed: false, consumed: false }
  let next = index
  if (swipe === 'forward') next = Math.min(index + 1, count - 1)
  else if (swipe === 'back') next = Math.max(index - 1, 0)
  return { index: next, changed: next !== index, consumed: true }
}
