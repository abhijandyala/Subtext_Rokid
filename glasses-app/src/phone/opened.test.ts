import { describe, expect, it } from 'vitest'
import { lastOpened, OPENED_KEY, openedHere, openedLabel, readOpened, recordOpened, sortByOpened } from './opened'

class Mem {
  m = new Map<string, string>()
  getItem(k: string) {
    return this.m.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.m.set(k, v)
  }
}

// Local times, so "today" and "yesterday" are calendar days wherever the tests run.
const now = new Date(2026, 11, 16, 9, 30)
const at = (y: number, mo: number, d: number, hr = 12) => new Date(y, mo, d, hr).getTime()

describe('openedLabel', () => {
  it('today, including just after midnight and a clock slightly ahead', () => {
    expect(openedLabel(at(2026, 11, 16, 0), now)).toBe('Opened today')
    expect(openedLabel(at(2026, 11, 16, 9), now)).toBe('Opened today')
    expect(openedLabel(now.getTime() + 60_000, now)).toBe('Opened today')
  })
  it('yesterday by calendar day, not by 24 hours', () => {
    expect(openedLabel(at(2026, 11, 15, 23), now)).toBe('Opened yesterday')
    expect(openedLabel(at(2026, 11, 15, 0), now)).toBe('Opened yesterday')
    expect(openedLabel(at(2026, 11, 14, 23), new Date(2026, 11, 16, 0, 5))).toBe('Opened Dec 14')
  })
  it('a date this year, with the year only when it is another year', () => {
    expect(openedLabel(at(2026, 11, 14), now)).toBe('Opened Dec 14')
    expect(openedLabel(at(2026, 0, 3), now)).toBe('Opened Jan 3')
    expect(openedLabel(at(2025, 11, 31), now)).toBe('Opened Dec 31, 2025')
    expect(openedLabel(at(2025, 11, 31), new Date(2026, 0, 1, 8))).toBe('Opened yesterday')
  })
  it('a pitch never opened here says when it was added', () => {
    expect(openedLabel(at(2026, 11, 16, 9), now, 'Added')).toBe('Added today')
    expect(openedLabel(at(2026, 11, 15), now, 'Added')).toBe('Added yesterday')
    expect(openedLabel(at(2026, 11, 2), now, 'Added')).toBe('Added Dec 2')
  })
  it('no time at all', () => {
    expect(openedLabel(0, now)).toBe('Not opened yet')
  })
})

describe('last opened, per phone', () => {
  const talks = [
    { talk_id: 'a', created_at: new Date(at(2026, 11, 10)).toISOString() },
    { talk_id: 'b', created_at: new Date(at(2026, 11, 15)).toISOString() },
    { talk_id: 'c', created_at: new Date(at(2026, 11, 1)).toISOString() },
    { talk_id: 'd', created_at: 'not a date' },
  ]
  it('falls back to created_at, then 0', () => {
    expect(lastOpened(talks[0], {})).toBe(at(2026, 11, 10))
    expect(lastOpened(talks[0], { a: new Date(at(2026, 11, 16)).toISOString() })).toBe(at(2026, 11, 16))
    expect(lastOpened(talks[3], {})).toBe(0)
  })
  it('knows whether this phone opened it', () => {
    expect(openedHere(talks[0], {})).toBe(false)
    expect(openedHere(talks[0], { a: 'junk' })).toBe(false)
    expect(openedHere(talks[0], { a: new Date(at(2026, 11, 16)).toISOString() })).toBe(true)
  })
  it('sorts newest opened first; never opened use created_at; unknown last; input untouched', () => {
    const map = { c: new Date(at(2026, 11, 16)).toISOString() }
    expect(sortByOpened(talks, map).map(t => t.talk_id)).toEqual(['c', 'b', 'a', 'd'])
    expect(talks.map(t => t.talk_id)).toEqual(['a', 'b', 'c', 'd'])
  })
  it('ties keep their order', () => {
    const same = new Date(at(2026, 11, 12)).toISOString()
    expect(sortByOpened([{ talk_id: 'x', created_at: same }, { talk_id: 'y', created_at: same }], {}).map(t => t.talk_id)).toEqual(['x', 'y'])
  })
  it('records and reads back through storage', () => {
    const s = new Mem()
    recordOpened('a', new Date(at(2026, 11, 14)), s)
    recordOpened('b', new Date(at(2026, 11, 15)), s)
    recordOpened('a', now, s)
    expect(readOpened(s)).toEqual({ a: now.toISOString(), b: new Date(at(2026, 11, 15)).toISOString() })
    expect(sortByOpened(talks, readOpened(s)).map(t => t.talk_id)).toEqual(['a', 'b', 'c', 'd'])
  })
  it('ignores junk in storage', () => {
    const s = new Mem()
    s.setItem(OPENED_KEY, '{oops')
    expect(readOpened(s)).toEqual({})
    s.setItem(OPENED_KEY, JSON.stringify(['a']))
    expect(readOpened(s)).toEqual({})
    s.setItem(OPENED_KEY, JSON.stringify({ a: 5, b: 'nope', c: '2026-12-01T10:00:00.000Z' }))
    expect(readOpened(s)).toEqual({ c: '2026-12-01T10:00:00.000Z' })
    expect(readOpened(null)).toEqual({})
  })
  it('keeps only the most recent entries', () => {
    const s = new Mem()
    for (let i = 0; i < 70; i++) recordOpened(`t${i}`, new Date(at(2026, 10, 1) + i * 60_000), s)
    const map = readOpened(s)
    expect(Object.keys(map)).toHaveLength(60)
    expect(map.t69).toBeDefined()
    expect(map.t0).toBeUndefined()
  })
})
