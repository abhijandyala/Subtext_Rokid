// The pitch clock in the lens corner (settings lens.timer, Dec 19).
//
// The server sends session_clock (contract events.ts SessionClock) at Start, to a page that
// reattaches, on every phase change and every 30 s as a resync. The page keeps the last one and
// ticks locally once a second from it, so the lens needs no message per second:
//   left     time left, "3:12", counting down; past the limit "+0:12" (emphasised);
//            with no limit it counts up like elapsed
//   elapsed  time since Start, "1:48"
//   Q&A      "Q&A 0:45" since Q&A started, whatever the mode (unless off)
//   off      nothing
//
// Pure: lib/clock.test.ts covers it without timers or the Ink renderer.

export type TimerMode = 'left' | 'elapsed' | 'off'
export type ClockPhase = 'talk' | 'qa'

/** The last session_clock, as the page keeps it. */
export interface PitchClock {
  /** The audio-timeline position when the server sent it, ms. */
  elapsedMs: number
  /** The page's own clock when it arrived (ms, Date.now()). */
  receivedAt: number
  /** The talk's limit in seconds, or null when it has none. */
  limitS: number | null
  phase: ClockPhase
  /** When Q&A started on the audio timeline, ms (0 in the talk). */
  phaseStartedMs: number
}

/** What the corner shows. `over`: past the limit, drawn emphasised. */
export interface TimerFace {
  text: string
  over: boolean
}

/** Whole seconds as "m:ss": "0:07", "3:12", "12:05", "75:00". Negative counts as 0. */
export function formatClock(totalS: number): string {
  const s = Math.max(0, Math.floor(isFinite(totalS) ? totalS : 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${r < 10 ? '0' : ''}${r}`
}

/** The corner text for one moment. `elapsedMs` and `phaseStartedMs` are on the audio timeline. */
export function timerFace(mode: TimerMode, limitS: number | null, elapsedMs: number, phase: ClockPhase, phaseStartedMs: number): TimerFace | null {
  if (mode === 'off') return null
  if (phase === 'qa') return { text: `Q&A ${formatClock((elapsedMs - phaseStartedMs) / 1000)}`, over: false }
  const e = Math.max(0, Math.floor(elapsedMs / 1000))
  const limit = typeof limitS === 'number' && isFinite(limitS) && limitS > 0 ? Math.round(limitS) : null
  // At the limit itself time is up, so "0:00" is already emphasised.
  const over = limit !== null && e >= limit
  if (mode === 'elapsed' || limit === null) return { text: formatClock(e), over }
  const left = limit - e
  return { text: left >= 0 ? formatClock(left) : `+${formatClock(-left)}`, over }
}

/** Where the audio timeline is now, from the last clock message. */
export function clockElapsedMs(c: PitchClock, now: number): number {
  return c.elapsedMs + Math.max(0, now - c.receivedAt)
}

/** The corner text now, or null when there is nothing to show (no clock yet, or off). */
export function timerNow(mode: TimerMode, c: PitchClock | null, now: number): TimerFace | null {
  if (!c) return null
  return timerFace(mode, c.limitS, clockElapsedMs(c, now), c.phase, c.phaseStartedMs)
}

/** How long until the shown second changes, so the page's tick lands just after it (10 ms late,
 *  never a busy loop). */
export function msToNextTick(c: PitchClock, now: number): number {
  const base = clockElapsedMs(c, now) - (c.phase === 'qa' ? c.phaseStartedMs : 0)
  const into = ((base % 1000) + 1000) % 1000
  return Math.max(50, 1000 - into + 10)
}

/** A session_clock message (already parsed) → the clock the page keeps, or null if it is unusable.
 *  `prev`: the clock kept before, so a Q&A resync without its start keeps the Q&A start it had. */
export function readClock(m: Record<string, unknown>, now: number, prev: PitchClock | null = null): PitchClock | null {
  const elapsed = m.elapsed_ms
  if (typeof elapsed !== 'number' || !isFinite(elapsed)) return null
  const limit = typeof m.time_limit_s === 'number' && isFinite(m.time_limit_s) && m.time_limit_s > 0 ? m.time_limit_s : null
  const phase: ClockPhase = m.phase === 'qa' ? 'qa' : 'talk'
  const started = typeof m.phase_started_ms === 'number' && isFinite(m.phase_started_ms) ? m.phase_started_ms : null
  // Q&A without a start time: the one the lens already had, else count from this message.
  const phaseStartedMs = phase === 'qa' ? (started ?? (prev && prev.phase === 'qa' ? prev.phaseStartedMs : elapsed)) : 0
  return { elapsedMs: Math.max(0, elapsed), receivedAt: now, limitS: limit, phase, phaseStartedMs }
}

/** A resync that lands less than a second behind what the lens is already showing (network
 *  jitter: the server's timeline is the audio it has received) keeps the lens's own time, so a
 *  countdown never steps back a second ("3:00" then "3:01") at a resync. A bigger gap (the audio
 *  stopped, a reconnect), a resync ahead of the lens, a phase change or a new limit follows the
 *  server. */
export function mergeClock(prev: PitchClock | null, next: PitchClock): PitchClock {
  if (!prev || prev.phase !== next.phase || prev.phaseStartedMs !== next.phaseStartedMs || prev.limitS !== next.limitS) return next
  const local = clockElapsedMs(prev, next.receivedAt)
  const behind = local - next.elapsedMs
  return behind > 0 && behind < 1000 ? { ...next, elapsedMs: local } : next
}

/** The corner the timer sits in: the one away from the cue block, so it never covers a line. */
export function timerCorner(position: 'bottom' | 'middle' | 'top'): 'top' | 'bottom' {
  return position === 'top' ? 'bottom' : 'top'
}
