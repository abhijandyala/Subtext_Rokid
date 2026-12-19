// S1: what the phone shows is backed by the real service: applied_corrections ("In use"),
// corrections to one point (Fix, Don't use), and point IDs that stay put.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { validateMessage, type CorrectionConfirmed } from '../src/contract'
import { allPoints, usableDetails, type RawPoint } from '../src/prep/model'
import { cachedExtractor, TalkStore, toPrepResult, type PrepMessage } from '../src/prep/talk-store'
import { loadScript, runReplay } from '../src/replay/run'

const fixture = JSON.parse(readFileSync(new URL('../fixtures/demo-talk.json', import.meta.url), 'utf8')) as { messages: PrepMessage[] }
const deck = fixture.messages.find(m => m.type === 'source_upsert' && m.source_id === 'deck') as Extract<PrepMessage, { type: 'source_upsert' }>
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })))
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'speech-s1-'))
  dirs.push(d)
  return d
}

function demo(opts: ConstructorParameters<typeof TalkStore>[1] = {}) {
  const store = new TalkStore('talk-demo', opts)
  for (const m of fixture.messages) store.apply(m)
  return store
}
let n = 0
const fix = (body: Partial<CorrectionConfirmed>): CorrectionConfirmed => ({
  v: 0,
  type: 'correction_confirmed',
  msg_id: `m-${++n}`,
  talk_id: 'talk-demo',
  correction_id: `k-${n}`,
  resolution: 'exclude',
  author: { presenter_id: 'p-abhi', via: 'phone' },
  confirmed_wall: `2026-11-28T10:00:${String(n).padStart(2, '0')}Z`,
  ...body,
})
const pointNamed = (store: TalkStore, label: string) => allPoints(store.prepared).find(p => p.label === label)!
const ids = (store: TalkStore) => Object.fromEntries(allPoints(store.prepared).map(p => [p.label, p.point_id]))

describe('applied_corrections (the phone\'s "In use")', () => {
  it('lists the latest decision per conflict and per point, and nothing it could not apply', () => {
    const store = demo()
    const conflict = store.prepared.conflicts[0].conflict_id
    const first = fix({ conflict_id: conflict, resolution: 'use_option', option_index: 0 })
    const second = fix({ conflict_id: conflict, resolution: 'use_option', option_index: 1 })
    const drop = fix({ point_id: pointNamed(store, 'Running a pilot').point_id })
    const nowhere = fix({ point_id: 'pt-deck-slide-99-0' })
    for (const c of [first, second, drop, nowhere]) store.apply(c)
    const result = toPrepResult(store.prepared)
    expect(result.applied_corrections?.sort()).toEqual([second.correction_id, drop.correction_id].sort())
    expect(validateMessage(result).ok).toBe(true)
  })
})

describe('a decided conflict', () => {
  it("rewords the losing sentence, so the outline never shows the number the speaker overruled", () => {
    const shown = (store: TalkStore) => toPrepResult(store.prepared).sections.flatMap(s => s.points.map(p => p.summary)).join(' | ')
    const store = demo()
    const conflict = store.prepared.conflicts[0]
    expect(shown(store)).toMatch(/\b13\b/)
    store.apply(fix({ conflict_id: conflict.conflict_id, resolution: 'use_option', option_index: conflict.options.findIndex(o => o.value.startsWith('30')) }))
    expect(shown(store)).not.toMatch(/\b13\b/)
    expect(shown(store)).toMatch(/\b30\b/)
    store.apply(fix({ conflict_id: conflict.conflict_id, resolution: 'custom_value', value: '31' }))
    expect(shown(store)).toMatch(/\b31\b/)
    expect(shown(store)).not.toMatch(/\b(13|30)\b.*paying|paying.*\b(13|30)\b/)
    store.apply(fix({ conflict_id: conflict.conflict_id, resolution: 'exclude' }))
    expect(shown(store)).toContain('[not used]')
    // The source excerpts still quote the material as written.
    expect(JSON.stringify(toPrepResult(store.prepared).sections)).toMatch(/"excerpt":"[^"]*13/)
  })
})

describe('corrections to one point', () => {
  it("Don't use drops the point; a later Fix brings it back in the speaker's words", () => {
    const store = demo()
    const id = pointNamed(store, 'First customer').point_id
    store.apply(fix({ point_id: id }))
    expect(allPoints(store.prepared).some(p => p.point_id === id)).toBe(false)
    expect(JSON.stringify(toPrepResult(store.prepared))).not.toContain('48 hours')

    store.apply(fix({ point_id: id, resolution: 'custom_value', value: 'First customer · signed within 2 days at $30 per month' }))
    const p = allPoints(store.prepared).find(x => x.point_id === id)!
    const shown = toPrepResult(store.prepared).sections.flatMap(s => s.points).find(x => x.point_id === id)!
    expect(shown.summary).toBe('First customer · signed within 2 days at $30 per month')
    expect(shown.sources[0]).toMatchObject({ source_id: 'deck', ref: 'slide 3' }) // keeps its source reference
    expect(usableDetails(p).map(d => d.source.source_id)).toEqual(['correction', 'correction'])
    expect(usableDetails(p).map(d => d.text)).toEqual(expect.arrayContaining(['$30/month']))
    expect(p.wording).toBeDefined()
  })

  it('a section whose only point is dropped disappears', () => {
    const store = demo()
    const before = store.prepared.sections.length
    store.apply(fix({ point_id: pointNamed(store, 'Running a pilot').point_id }))
    expect(store.prepared.sections.length).toBe(before - 1)
  })
})

describe('stable point IDs', () => {
  it('survive another source changing, a new revision, a re-extraction in another order, and a restart', async () => {
    const dir = tmp()
    const store = demo({ stateDir: dir })
    const before = ids(store)
    const fixPilot = fix({ point_id: before['Running a pilot'], resolution: 'custom_value', value: 'Pilot with two clinics in March' })
    store.apply(fixPilot)

    // Another source changes: the deck's IDs don't move.
    const script = fixture.messages.find(m => m.type === 'source_upsert' && m.source_id === 'script') as typeof deck
    store.apply({ ...script, msg_id: 's2', revision: 2, units: [...script.units, { ref: 'para 3', kind: 'paragraph', text: 'Our churn is low.', readable: true }] })
    // A new deck revision with a different slide 1.
    store.apply({ ...deck, msg_id: 'd2', revision: 2, units: deck.units.map(u => (u.ref === 'slide 1' ? { ...u, text: 'Problem: Speakers lose their place when someone asks a question.' } : u)) })
    const after = ids(store)
    for (const label of ['First customer', 'Customer proof', 'The ask'].filter(l => before[l])) expect(after[label]).toBe(before[label])
    expect(toPrepResult(store.prepared).applied_corrections).toContain(fixPilot.correction_id)

    // The model re-extracts slide 3 with its points in a different order: each keeps its ID.
    const slide3 = allPoints(store.prepared).filter(p => p.sources[0].ref === 'slide 3' && p.sources[0].source_id === 'deck')
    const reordered = new TalkStore('talk-demo', {
      stateDir: dir,
      extractor: async src => {
        const heuristic = (await import('../src/prep/extract-heuristic')).extractSourceHeuristic(src)
        return src.source_id === 'deck' ? [...heuristic].reverse() : null
      },
    })
    for (const m of fixture.messages) reordered.apply(m) // a restart: revision 1 again, from saved IDs
    await reordered.settled()
    for (const p of slide3) expect(allPoints(reordered.prepared).find(x => x.label === p.label)?.point_id).toBe(p.point_id)
  })

  it('the extraction cache gives a restart the same outline without calling the model again', async () => {
    const dir = tmp()
    let calls = 0
    const model = async (): Promise<RawPoint[]> => {
      calls++
      return [{ source_id: 'x', revision: 9, unit_ref: 'slide 3', unit_kind: 'slide', label: 'First customer', summary: 'Within 48 hours.', excerpt: 'First customer within 48 hours', details: [], keywords: ['customer'], priority: 3 }]
    }
    const run = async () => {
      const s = new TalkStore('talk-demo', { stateDir: dir, extractor: cachedExtractor(join(dir, 'x'), 'k', model) })
      for (const m of fixture.messages) s.apply(m)
      await s.settled()
      return s
    }
    const a = await run()
    const b = await run()
    expect(calls).toBe(2) // once per source; the second run is all cache
    expect(ids(b)).toEqual(ids(a))
    expect(allPoints(b.prepared).find(p => p.label === 'First customer')!.sources[0]).toMatchObject({ source_id: 'deck', revision: 1 })
  })
})

describe('live: cues never use an excluded or reworded point', () => {
  const runA = () => loadScript(fileURLToPath(new URL('../fixtures/runs/run-a.json', import.meta.url)))
  const firstCustomer = pointNamed(demo(), 'First customer').point_id

  it('a point excluded before Start is never shown', async () => {
    const script = runA()
    script.prep = [...(script.prep ?? []), fix({ point_id: firstCustomer })]
    const r = await runReplay(script)
    expect(r.session.cueHistory.some(c => c.target.point_id === firstCustomer || c.target.from_point_id === firstCustomer)).toBe(false)
    expect(r.session.cueHistory.some(c => c.text.includes('48 hours'))).toBe(false)
  })

  it('excluding the point behind the cue on the lens clears it as stale; rewording replaces it', async () => {
    const base = await runReplay(runA())
    const from = (c: { target: { point_id?: string; from_point_id?: string } }) => c.target.point_id === firstCustomer || c.target.from_point_id === firstCustomer
    const cue = base.session.cueHistory.find(c => from(c) && c.shown_pause)!
    expect(cue).toBeDefined()
    const shownAt = cue.shown_ms! / 1000 // Dec 19: an answer shows at once, in a pause of its own

    const dropped = runA()
    dropped.events = [...(dropped.events ?? []), { at: shownAt + 0.3, prep: fix({ point_id: firstCustomer }) }]
    const r = await runReplay(dropped)
    const hit = r.session.cueHistory.filter(from)
    expect(hit.length).toBe(1)
    expect(hit[0].cleared?.reason).toBe('stale')
    expect(r.out.some(o => o.msg.type === 'cue_clear' && o.msg.reason === 'stale')).toBe(true)

    const reworded = runA()
    reworded.events = [...(reworded.events ?? []), { at: shownAt + 0.3, prep: fix({ point_id: firstCustomer, resolution: 'custom_value', value: 'First customer · paid within 2 days' }) }]
    const r2 = await runReplay(reworded)
    const old = r2.session.cueHistory.find(from)!
    expect(old.cleared?.reason).toBe('stale')
    const after = r2.session.cueHistory.filter(c => from(c) && c !== old)
    expect(after.length).toBeGreaterThan(0) // the answer comes back, in the speaker's words
    expect(after.every(c => !c.text.includes('48 hours'))).toBe(true)
    expect(after[0].text).toContain('2 days') // the value from the speaker's wording (Dec 19: their sentence)
  })
})
