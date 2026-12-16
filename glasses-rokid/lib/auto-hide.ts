// Auto-hide (settings lens.auto_hide_s): a cue leaves the lens this long after it shows, so a
// fluent speaker sees a blank lens again. A new cue shows again and starts its own timer; the
// phone's Show brings the hidden one back. speech-service counts its minimum gap between cues
// from the same moment (shown_at + auto_hide_s), so the two stay in step without a message.
import type { Clock } from './live.ts'

export class AutoHide {
  clock: Clock
  /** The timer took a cue down: the page redraws. */
  onHide: () => void
  /** The main cue on the lens now, and the one the timer took down. */
  cueId: string | null = null
  hiddenId: string | null = null
  timer: unknown = null

  constructor(clock: Clock, onHide: () => void) {
    this.clock = clock
    this.onHide = onHide
  }

  /** Called on every redraw with the main cue now on the lens (null: none) and the delay
   *  (0: never). Only a different cue restarts the timer; a cue_update keeps it running. */
  track(cueId: string | null, ms: number) {
    if (cueId === this.cueId) return
    this.stop()
    this.cueId = cueId
    if (cueId === null || ms <= 0) return
    this.timer = this.clock.setTimeout(() => {
      this.timer = null
      if (this.cueId !== cueId) return
      this.hiddenId = cueId
      this.onHide()
    }, ms)
  }

  /** The current cue was taken down by the timer. */
  get hidden(): boolean {
    return this.cueId !== null && this.hiddenId === this.cueId
  }

  /** The phone's Show: put the timed-out cue back (until the next cue). True if there was one. */
  reveal(): boolean {
    if (!this.hidden) return false
    this.hiddenId = null
    return true
  }

  stop() {
    if (this.timer) this.clock.clearTimeout(this.timer)
    this.timer = null
  }

  /** A new pitch: forget the last one's cue. */
  reset() {
    this.stop()
    this.cueId = null
    this.hiddenId = null
  }
}
