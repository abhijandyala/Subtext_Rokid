// From the Dec 19 device test (session rk-mxu0xrvc): a question split in two, and checks that
// fired on figures the deck has.
import { describe, expect, it } from 'vitest'
import { continuesQuestion } from '../src/live/session'
import { extractQuantities, quantitiesEquivalent } from '../src/text/normalize'

describe('a question the recognizer split in two', () => {
  it('"Could you explain each of the" + "changes?" is one question', () => {
    expect(continuesQuestion('Could you explain each of the', 'changes?')).toBe(true)
    expect(continuesQuestion('And how many of', 'those pay you today?')).toBe(true)
  })
  it('a piece that is its own question stands alone', () => {
    expect(continuesQuestion('We charge thirty dollars a month', 'Is anyone paying?')).toBe(false)
    expect(continuesQuestion('So that is the workflow', 'What does it cost?')).toBe(false)
  })
})

describe('years are exact', () => {
  it('2025 is not "about" 2024', () => {
    const [a] = extractQuantities('in November 2025')
    const [b] = extractQuantities('in July 2024')
    expect(a && b).toBeTruthy()
    expect(quantitiesEquivalent(a!, b!)).toBe(false)
    expect(quantitiesEquivalent(a!, a!)).toBe(true)
  })
})

describe('the web answer when the materials have nothing', () => {
  it('modelAnswerer falls back to the web only for OpenAI, and WEB_ANSWER=off stops it', async () => {
    const { setStructuredCallerForTests } = await import('../src/ai/provider')
    const { modelAnswerer } = await import('../src/live/answer')
    setStructuredCallerForTests((async () => ({ output: { answer: null, point_id: null }, ms: 1, provider: 'openai', model: 'fake' })) as never)
    const was = process.env.WEB_ANSWER
    process.env.WEB_ANSWER = 'off'
    try {
      const res = await modelAnswerer()({ question: 'Who founded Rokid?', context: [], materials: [] })
      expect(res).toEqual({ answer: null, point_id: null })
    } finally {
      process.env.WEB_ANSWER = was
      setStructuredCallerForTests(null)
    }
  })
})

describe('a question that shares one word with the deck gets no keyword guess', () => {
  it('"Can you stop sending each other?" shows no deck point as its answer', async () => {
    const { fileURLToPath } = await import('node:url')
    const { loadScript, runReplay } = await import('../src/replay/run')
    const s = loadScript(fileURLToPath(new URL('../fixtures/runs/run-a.json', import.meta.url)))
    s.lines = [{ at: 0.5, dur: 2, text: 'Can you stop sending the pilot to each other?', speaker: 'other' }, ...s.lines.map(l => ({ ...l, at: l.at + 4 }))]
    s.end_at += 4
    const r = await runReplay(s)
    const first = r.session.questions[0]
    expect(first.text).toContain('stop sending')
    expect(first.kw_strong).toBe(false)
    expect(r.session.cueHistory.some(c => c.target.question_id === first.id && c.target.from_point_id)).toBe(false)
  })
})
