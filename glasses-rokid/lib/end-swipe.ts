// Ending a pitch on the glasses (live mode). The temple has no long press, a tap hides a line, a
// swipe back recalls one, and the double tap is Rokid's back: it closes Subtext and the page
// can't stop it (Dec 16 device test). So: swipe forward once to arm the end, and again within
// END_CONFIRM_MS to end. One swipe forward is one swipe however many arrows it sends
// (lib/swipe.ts pairs them), so a single swipe can never both arm and confirm. A swipe back is
// recall (lib/taps.ts) and leaves the arm alone: an unconfirmed end just runs out.
// Before Start and after End the swipes are left to Rokid.
import type { DemoPhase } from './demo.ts'
import type { SwipeDir } from './swipe.ts'

export const END_CONFIRM_MS = 3000

export interface EndSwipe {
  /** Until when a second swipe forward ends the pitch; null when not armed. */
  armedUntil: number | null
  end: boolean
  consumed: boolean
}

export function onEndSwipe(armedUntil: number | null, swipe: SwipeDir, now: number, phase: DemoPhase): EndSwipe {
  const armed = armedUntil !== null && now <= armedUntil ? armedUntil : null
  if (phase !== 'live') return { armedUntil: armed, end: false, consumed: false }
  if (swipe === 'back') return { armedUntil: armed, end: false, consumed: true }
  if (armed !== null) return { armedUntil: null, end: true, consumed: true }
  return { armedUntil: now + END_CONFIRM_MS, end: false, consumed: true }
}
