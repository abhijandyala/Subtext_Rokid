// Dec 19: silence from the very start is a pause too. A speaker who presses Start and freezes gets
// their first point after the wait, as at any other pause; once they have spoken, the old rules apply.
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { PauseDetector, DEFAULT_PAUSE } from '../src/live/pause'
import { loadScript, runReplay } from '../src/replay/run'

/** Feed `ms` of speech or silence in 20 ms slices from `at`; returns the events. */
function feed(d: PauseDetector, at: number, ms: number, speech: boolean) {
  const out = []
  for (let t = at; t < at + ms; t += 20) out.push(...d.feed(t, 20, speech))
  return out
}

describe('silence from the start', () => {
  it('is a pause after the wait, ended by the first words', () => {
    const d = new PauseDetector({ ...DEFAULT_PAUSE, thresholdMs: 1500 })
    expect(feed(d, 0, 1480, false)).toEqual([])
    expect(feed(d, 1480, 40, false)).toEqual([{ type: 'pause_start', atMs: 1500 }])
    expect(feed(d, 1520, 1000, false)).toEqual([]) // still the same pause
    const words = feed(d, 2520, 300, true)
    expect(words[0]).toEqual({ type: 'pause_end', atMs: 2520 })
  })

  it('fires once only: not again after a gap, and never once they have spoken', () => {
    const d = new PauseDetector({ ...DEFAULT_PAUSE, thresholdMs: 1000 })
    feed(d, 0, 1100, false)
    feed(d, 1100, 600, true)
    d.gap(1700)
    // After a gap, silence needs speech first again, as before.
    expect(feed(d, 3000, 3000, false).filter(e => e.type === 'pause_start')).toEqual([])

    const spoke = new PauseDetector({ ...DEFAULT_PAUSE, thresholdMs: 1000 })
    feed(spoke, 0, 200, false)
    feed(spoke, 200, 100, true) // a word too short to count as speech (under 400 ms in all)
    // Under the old rule a lone "uh" would not open a pause; it does not open the opening pause either.
    expect(feed(spoke, 300, 3000, false).filter(e => e.type === 'pause_start')).toEqual([])
  })

  it('a session shows the first point when the speaker freezes at Start', async () => {
    const r = await runReplay(loadScript(fileURLToPath(new URL('../fixtures/runs/opening-silence.json', import.meta.url))))
    const starts = r.out.filter(o => o.msg.type === 'pause_start').map(o => (o.msg as { at_ms: number }).at_ms)
    expect(starts[0]).toBe(1000)
    const first = r.out.find(o => o.msg.type === 'cue_show')
    expect(first, 'a cue at the opening pause').toBeTruthy()
    const msg = first!.msg as { label: string; text: string }
    expect(msg.label).toMatch(/^NEXT\b/)
    expect(first!.t_ms).toBeLessThan(3000) // before the first word
    // The first point of the deck, not a later one.
    expect(msg.text.toLowerCase()).toContain('speakers lose their place')
  })
})
