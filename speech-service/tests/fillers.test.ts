// Deepgram now sends "um" and "uh" (filler_words=true). The transcript keeps them for the review;
// cue matching must not notice them.
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { stripFillers } from '../src/text/normalize'
import { loadScript, runReplay, type ReplayScript } from '../src/replay/run'

const script = (name: string) => loadScript(fileURLToPath(new URL(`../fixtures/runs/${name}.json`, import.meta.url)))
const withText = (s: ReplayScript, map: Record<string, string>): ReplayScript => ({ ...s, lines: s.lines.map(l => ({ ...l, text: map[l.text] ?? l.text })) })

describe('stripFillers', () => {
  it('drops filler sounds and keeps the sentence shape', () => {
    expect(stripFillers('Um, we signed our first customer in, uh.')).toBe('we signed our first customer in.')
    expect(stripFillers('Is anyone paying, um?')).toBe('Is anyone paying?')
    expect(stripFillers('So uhh the glasses, er, listen')).toBe('So the glasses, listen')
    expect(stripFillers('Uh-huh, that works. Umbrella sales.')).toBe('Uh-huh, that works. Umbrella sales.')
    expect(stripFillers('Is anyone paying? Uh.')).toBe('Is anyone paying?')
    expect(stripFillers('Um.')).toBe('')
  })
})

describe('cues with fillers in the transcript', () => {
  it('the finish cue, its clear and the note still work; the transcript keeps the fillers', async () => {
    const s = withText(script('integration-check'), {
      'We signed our first customer in': 'Um, we signed our first customer in, uh',
      'two days.': 'Uh, two days.',
      "We're also running a pilot with two clinics": "We're, um, also running a pilot with two clinics",
    })
    const r = await runReplay(s)
    const first = r.session.cueHistory[0]
    expect(first.kind).toBe('finish') // "…customer in, uh" still ends on "in"
    expect(first.text).toBe('First customer · 48 hours')
    expect(first.shown_pause).toBe('pz-1')
    expect(first.cleared?.reason).toBe('spoken')
    expect(r.out.some(o => o.msg.type === 'note_spoken')).toBe(true)
    expect(r.review.transcript.map(t => t.text)).toContain('Uh, two days.')
  })

  it('a question with a filler after the question mark is still a question and gets its answer', async () => {
    const r = await runReplay(withText(script('run-a'), { 'Is anyone paying?': 'Um, is anyone paying? Uh.' }))
    const answer = r.session.cueHistory.find(c => c.label.startsWith('ANSWER'))!
    expect(answer.text).toBe('First customer · $30/month · 48 hours')
    expect(answer.cleared?.reason).toBe('spoken')
    expect(r.review.review.answered_questions).toHaveLength(1)
  })
})
