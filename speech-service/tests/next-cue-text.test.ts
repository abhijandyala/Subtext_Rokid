// Dec 19: NEXT / BACK TO / SKIPPED cues say a sentence to say, not "Slide title · label", and the
// server logs a readable trace of what the lens is told.
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { loadScript, runReplay } from '../src/replay/run'
import { lensTrace } from '../src/server'

const settings = { cues: { wait_ms: 1000, min_gap_s: 0 }, lens: { auto_hide_s: 0 }, timing: {} }
const nextCues = async (run: string) => {
  const r = await runReplay(loadScript(fileURLToPath(new URL(`../fixtures/runs/${run}.json`, import.meta.url))), { settings })
  return r.out.map(o => o.msg).filter((m): m is Extract<typeof m, { type: 'cue_show' }> => m.type === 'cue_show' && /^(NEXT|BACK TO|SKIPPED)/.test(m.label))
}

describe('NEXT cue text', () => {
  it('a script pitch: the cue is the speaker’s own next sentence', async () => {
    const cues = await nextCues('script-offscript')
    expect(cues.length).toBeGreaterThan(0)
    for (const c of cues) {
      expect(c.text).not.toContain(' · ')
      expect(c.text).toMatch(/^[A-Z].*[.?!]$/)
    }
    expect(cues[0].text).toBe('Most speakers rehearse with slides, then a judge asks about pricing on slide two.')
  })

  it('a deck with nothing but its outline keeps the short form', async () => {
    const cues = await nextCues('run-a')
    expect(cues[0].text).toBe('How it works · glasses listen')
  })
})

describe('lens trace', () => {
  it('one plain line per message the lens acts on, none for transcript or pauses', () => {
    const base = { v: 0 as const, msg_id: 'm', session_id: 's' }
    expect(lensTrace({ ...base, type: 'cue_show', cue_id: 'c-1', kind: 'next', label: 'NEXT · SLIDE 1', text: 'Domino tests every change.', sources: [], turn_id: 0, recipient_presenter_id: 'p', priority: 4 } as never, 'rokid-1.2.0')).toBe('[lens rokid-1.2.0] show c-1 NEXT · SLIDE 1 | "Domino tests every change."')
    expect(lensTrace({ ...base, type: 'next_line', line_id: 'l-1', label: 'SCRIPT · PARA 2', text: null, sources: [] } as never)).toBe('[lens glasses ?] line SCRIPT · PARA 2 | (none)')
    expect(lensTrace({ ...base, type: 'session_clock', elapsed_ms: 61_400, time_limit_s: 300, phase: 'talk' } as never, 'rokid-1.4.0')).toBe('[lens rokid-1.4.0] clock talk at 61 s, limit 300')
    expect(lensTrace({ ...base, type: 'pause_start', pause_id: 'p', at_ms: 0, turn_id: 0 } as never)).toBeNull()
  })
})
