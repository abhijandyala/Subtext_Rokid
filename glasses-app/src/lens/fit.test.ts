import { describe, expect, it } from 'vitest'
import { SAFETY_PX, fitLine } from './fit'
import { measureText } from './text'

const W = 552 // a lens slot

describe('fitLine', () => {
  it('leaves text that fits untouched', () => {
    const r = fitLine('First customer · 48 hours', W, 'cue')
    expect(r).toMatchObject({ text: 'First customer · 48 hours', fitted: true, steps: [] })
  })

  it('keeps the negation and the number: "It did not take 48 hours" (PRD p.14)', () => {
    const r = fitLine('It did not take 48 hours to sign our very first paying customer after the launch', 300, 'cue')
    expect(r.width).toBeLessThanOrEqual(300 - SAFETY_PX)
    expect(r.text).toMatch(/\bnot\b/)
    expect(r.text).toMatch(/48 (hours|hrs)/)
    expect(r.lostProtected).toBe(false)
  })

  it('keeps a bound: "up to 30" (PRD p.22)', () => {
    const r = fitLine('Pilot capacity this quarter · up to 30 clinics across the whole northern region', 280, 'cue')
    expect(r.text).toMatch(/up to 30 clinics/)
  })

  it('keeps qualifiers like "paid" and "recurring"', () => {
    const r = fitLine('Our very first paid customer signed a recurring contract worth 30 dollars a month', 330, 'cue')
    expect(r.text).toMatch(/\bpaid\b/)
    expect(r.text).toMatch(/\brecurring\b/)
    expect(r.text).toMatch(/\b30 dollars\b/)
  })

  it('abbreviates before dropping words: "$30 per month" → "$30/month"', () => {
    const r = fitLine('Recurring revenue from the first customer is $30 per month', 380, 'cue')
    expect(r.text).toContain('$30/month')
    expect(r.steps[0]).toBe('abbreviate:/month')
  })

  it('shortens the topic before the value in a "topic · value" cue', () => {
    const r = fitLine('Paying customers this month · 13, up from 4 in the previous quarter after the pilot', W, 'cue')
    expect(r.text).toContain('13, up from 4')
    expect(r.text).toMatch(/^Paying/)
    expect(r.width).toBeLessThanOrEqual(W - SAFETY_PX)
  })

  it('does not leave a dangling connective after cutting words', () => {
    const r = fitLine('Paying customers this month · 13, up from 4 in the previous quarter after the pilot', W, 'cue')
    expect(r.text).not.toMatch(/\b(after|in|of|to|the|and)$/)
    expect(r.text).toContain('13, up from 4')
    for (const t of [
      'The ask · two introductions to hospital procurement leads and a follow-up meeting next week',
      'Pilot capacity this quarter · up to 30 clinics across the whole northern region and two hospitals',
    ]) {
      const out = fitLine(t, W, 'cue').text
      for (const seg of out.split(' · ')) expect(seg, out).not.toMatch(/(\s&|\b(this|and|to|of|the))$/)
    }
  })

  it('drops an unprotected topic segment entirely when only the value fits', () => {
    const r = fitLine('Monthly recurring revenue from the enterprise pilot · $30/month', 140, 'cue')
    expect(r.text).toContain('$30/month')
    expect(r.width).toBeLessThanOrEqual(140 - SAFETY_PX)
  })

  it('teammate notes keep the sender and become an excerpt with "..."', () => {
    const r = fitLine(
      'Alexandria · Please remember to thank the organisers and the two judges from the morning panel',
      W,
      'note',
      { keepPrefix: 'Alexandria · ' },
    )
    expect(r.text.startsWith('Alexandria · Please remember')).toBe(true)
    expect(r.text.endsWith('...')).toBe(true)
    expect(r.width).toBeLessThanOrEqual(W - SAFETY_PX)
  })

  it('a note excerpt never cuts off a late negation; it drops other words instead', () => {
    const r = fitLine(
      'Adhvik · Talk about pricing and the clinic rollout first but please do not mention the Riverside pilot yet',
      420,
      'note',
      { keepPrefix: 'Adhvik · ' },
    )
    expect(r.text.startsWith('Adhvik · ')).toBe(true)
    expect(r.text).toMatch(/\bnot\b/)
    expect(r.steps).toContain('excerpt-would-cut-protected')
  })

  it('shortens labels and keeps the slide reference', () => {
    const r = fitLine('SCRIPT · PARAGRAPH 6 · REVISED BY THE SPEAKER ON TUESDAY AFTERNOON', 250, 'label')
    expect(r.text).toMatch(/PARA(GRAPH)? 6/)
    expect(r.width).toBeLessThanOrEqual(250 - SAFETY_PX)
  })

  it('reports characters it could not show', () => {
    expect(fitLine('Launch 🚀 · 48 hours', W, 'cue').dropped).toEqual(['🚀'])
  })
})

describe('fitLine property: always fits, never silently loses protected tokens', () => {
  // Deterministic pseudo-random generator so failures are reproducible.
  let seed = 42
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]
  const WORDS = 'customers pilot pricing clinic launch revenue signed renewed quarter market team product demo judges panel rollout contract year growth churn'.split(' ')
  const FILL = ['the', 'a', 'very', 'just', 'really', 'our', 'with', 'from', 'after', 'before', 'and']
  // "paid" only matters next to a figure, so it appears as "paid 13 customers".
  const PROTECTED = ['48 hours', '$30/month', 'not', 'never', 'up to 30', '13%', "didn't", 'paid 13 customers', '2.5M', 'zero']

  it('holds for 2,000 random sentences at random widths', () => {
    for (let n = 0; n < 2000; n++) {
      const parts: string[] = []
      const len = 4 + Math.floor(rand() * 16)
      const must: string[] = []
      for (let i = 0; i < len; i++) {
        const r = rand()
        if (r < 0.15) {
          const p = pick(PROTECTED)
          parts.push(p)
          must.push(...p.split(' ').filter(t => /\d|^not$|never|didn't|paid|zero|%|\$/.test(t)))
        } else parts.push(r < 0.5 ? pick(FILL) : pick(WORDS))
      }
      const text = rand() < 0.4 ? `${pick(WORDS)} ${pick(WORDS)} · ${parts.join(' ')}` : parts.join(' ')
      const width = 140 + Math.floor(rand() * 420)
      const kind = pick(['cue', 'note', 'status'] as const)
      const r = fitLine(text, width, kind)
      expect(measureText(r.text), `${text} @${width}`).toBeLessThanOrEqual(width - SAFETY_PX)
      if (!r.lostProtected) {
        for (const token of must) expect(r.text, `${text} @${width} → ${r.text}`).toContain(token)
      }
    }
    // 2,000 fits take about a second alone, and past the default 5 s on a busy machine.
  }, 30_000)
})
