// The phone's copy of the lens's line wrapping (script-lens.ts) must break and cut exactly like the glasses
// (glasses-rokid lib/fit.ts wrapRows), at every text size.
import { describe, expect, it } from 'vitest'
import { wrapRows as glassesWrap } from '../../../glasses-rokid/lib/fit.ts'
import { TEXT_SIZES } from '../../../glasses-rokid/lib/lens-settings.ts'
import { LINE_PX, lensRows, wrapRows } from './script-lens'

const LINES = [
  'Most of us lose three hours a week just running errands.',
  'So we put a small store right on campus, and students deliver in 20 minutes.',
  '4,100 students signed up in ten weeks, and 41% came back within a week.',
  'Every order makes us $4.10 after we pay the courier, and we break even at 2,000 orders a week, which is close.',
  'Hi, I’m Maya, and this is Campus Crate.',
  'Supercalifragilisticexpialidocious-antidisestablishmentarianism-floccinaucinihilipilification',
  'Short.',
  'We’re raising $500K to open three more campuses by next fall.',
]

describe('wrapRows (phone copy)', () => {
  for (const size of ['normal', 'large', 'xl'] as const) {
    it(`matches the glasses at ${size}`, () => {
      expect(LINE_PX[size]).toBe(TEXT_SIZES[size].line.px)
      for (const line of LINES) expect(wrapRows(line, LINE_PX[size]), line).toEqual(glassesWrap(line, TEXT_SIZES[size].line, 2))
    })
  }
})

describe('lensRows', () => {
  it('says when the lens cuts the end off', () => {
    expect(lensRows('Short.')).toEqual({ rows: ['Short.'], cut: false })
    const long = lensRows(LINES[3])
    expect(long.rows).toHaveLength(2)
    expect(long.cut).toBe(true)
    expect(long.rows[1].endsWith('…')).toBe(true)
  })
  it('keeps a two-row line whole', () => {
    const r = lensRows(LINES[1])
    expect(r.cut).toBe(false)
    expect(r.rows.join(' ')).toBe(LINES[1])
  })
  it('cuts sooner at a larger text size', () => {
    const line = '4,100 students signed up in ten weeks, and 41% of them came back within a week.'
    expect(lensRows(line, 'normal').cut).toBe(false)
    expect(lensRows(line, 'xl').cut).toBe(true)
  })
})
