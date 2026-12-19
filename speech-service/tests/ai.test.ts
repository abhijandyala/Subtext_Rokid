// AI layer with a fake provider: no request leaves the machine.
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type { SourceUpsert } from '../src/contract'
import { aiProvider, setStructuredCallerForTests, type StructuredCaller } from '../src/ai/provider'
import { extractSourceModel } from '../src/prep/extract-model'
import { modelSemanticMatcher } from '../src/live/semantic'
import { TalkStore, type PrepMessage } from '../src/prep/talk-store'
import { allPoints, usableDetails } from '../src/prep/model'
import { loadScript, runReplay } from '../src/replay/run'
import { fileURLToPath } from 'node:url'

const fixture = JSON.parse(readFileSync(new URL('../fixtures/demo-talk.json', import.meta.url), 'utf8')) as { messages: PrepMessage[] }
const deck = fixture.messages[1] as SourceUpsert

const fake = (output: unknown, calls: Array<{ name: string; purpose: string }> = []): StructuredCaller =>
  (async req => {
    calls.push({ name: req.name, purpose: req.purpose })
    return { output, ms: 1, provider: 'openai', model: 'fake' }
  }) as StructuredCaller

afterEach(() => setStructuredCallerForTests(null))

describe('provider selection', () => {
  const keep = { ...process.env }
  afterEach(() => {
    process.env = { ...keep }
  })
  it('prefers OpenAI when its key is set, honours AI_PROVIDER, and is off with no keys', () => {
    process.env = { ...keep, OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'y', AI_PROVIDER: '' }
    expect(aiProvider()).toBe('openai')
    process.env.AI_PROVIDER = 'anthropic'
    expect(aiProvider()).toBe('anthropic')
    process.env = { ...keep, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', AI_PROVIDER: '' }
    expect(aiProvider()).toBe('off')
  })
})

describe('model extraction is checked against the source', () => {
  it('keeps supported claims, drops invented ones, and displays the source value', async () => {
    const calls: Array<{ name: string; purpose: string }> = []
    setStructuredCallerForTests(
      fake(
        {
          points: [
            {
              unit_ref: 'slide 3', section_title: 'Customer proof', label: 'First paying customer', summary: 'First customer in 48 hours at $30/month.',
              excerpt: 'First customer within 48 hours at $30 per month.', priority: '3', keywords: ['revenue'],
              details: [
                { text: 'two days', excerpt: 'within 48 hours', subject: 'time to first customer', qualifier: 'actual' },
                { text: '$30/month', excerpt: '$30 per month', subject: 'price', qualifier: 'actual' },
                { text: '$50/month', excerpt: '$30 per month', subject: 'price', qualifier: 'actual' },
              ],
            },
            { unit_ref: 'slide 3', section_title: null, label: 'Invented', summary: 'x', excerpt: 'We have 500 customers.', priority: '3', keywords: [], details: [] },
            { unit_ref: 'slide 9', section_title: null, label: 'Ghost slide', summary: 'x', excerpt: 'anything', priority: '1', keywords: [], details: [] },
          ],
        },
        calls,
      ),
    )
    const points = (await extractSourceModel(deck))!
    expect(calls).toEqual([{ name: 'outline', purpose: 'prep' }])
    expect(points.map(p => p.label)).toEqual(['First paying customer'])
    // "two days" is accepted because the excerpt says 48 hours, but the lens shows the source's own wording
    expect(points[0].details.map(d => d.text)).toEqual(['48 hours', '$30/month'])
  })

  it('a failed call keeps the heuristic outline', async () => {
    setStructuredCallerForTests((async () => ({ output: null, ms: 1, provider: 'openai', model: 'fake', error: 'timeout' })) as StructuredCaller)
    const store = new TalkStore('talk-demo', { extractor: src => extractSourceModel(src) })
    for (const m of fixture.messages) store.apply(m)
    await store.settled()
    expect(allPoints(store.prepared).find(p => p.label === 'First customer')).toBeDefined()
  })

  it('a model result replaces the heuristic one only for the current revision', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    setStructuredCallerForTests((async req => {
      await gate
      const units = JSON.parse(req.user).units as Array<{ ref: string; text: string }>
      const u = units.find(x => x.ref === 'slide 3')
      return { output: u ? { points: [{ unit_ref: 'slide 3', section_title: 'Customer proof', label: 'From model', summary: 's', excerpt: u.text.split(': ')[1], priority: '3', keywords: [], details: [] }] } : { points: [] }, ms: 1, provider: 'openai', model: 'fake' }
    }) as StructuredCaller)
    const store = new TalkStore('talk-demo', { extractor: src => extractSourceModel(src) })
    store.apply(fixture.messages[0])
    store.apply(deck)
    store.apply({ ...deck, msg_id: 'r2', revision: 2, units: deck.units.map(u => (u.ref === 'slide 3' ? { ...u, text: 'Customer proof: First customer within 72 hours at $30 per month.' } : u)) })
    release()
    await store.settled()
    const labels = allPoints(store.prepared).map(p => p.label)
    expect(labels).toContain('From model')
    const fromModel = allPoints(store.prepared).find(p => p.label === 'From model')!
    expect(fromModel.sources[0].revision).toBe(2) // the revision-1 result was discarded
  })
})

describe('live matching can only add coverage for known IDs', () => {
  it('applies a paraphrase match and ignores unknown IDs', async () => {
    const calls: Array<{ name: string; purpose: string }> = []
    setStructuredCallerForTests(
      (async req => {
        calls.push({ name: req.name, purpose: req.purpose })
        const body = JSON.parse(req.user) as { utterance: { text: string }; points: Array<{ point_id: string; label: string }> }
        const glasses = body.points.find(p => p.label === 'Glasses listen')!
        const hit = body.utterance.text.startsWith('Basically')
        return { output: { covered_point_ids: hit ? [glasses.point_id, 'pt-made-up'] : [], covered_detail_ids: hit ? ['nope-d0'] : [], question_point_ids: [] }, ms: 1, provider: 'openai', model: 'fake' }
      }) as StructuredCaller,
    )
    const script = loadScript(fileURLToPath(new URL('../fixtures/runs/breath-and-mic.json', import.meta.url)))
    script.lines = [{ at: 0.5, dur: 2.5, text: 'Basically it hears you and nudges you when you stall.' }]
    script.gaps = []
    script.end_at = 6
    const r = await runReplay(script, { semantic: modelSemanticMatcher() })
    const hits = [...r.session.pointHits.entries()]
    expect(calls.every(c => c.name === 'coverage' && c.purpose === 'live')).toBe(true)
    expect(hits.map(([id, h]) => [id.includes('slide-2'), h.via])).toEqual([[true, 'semantic']])
    expect(r.session.detailHits.size).toBe(0)
  })
})

describe('demo deck sanity', () => {
  it('heuristic outline still has usable details without any provider', () => {
    const store = new TalkStore('talk-demo')
    for (const m of fixture.messages) store.apply(m)
    expect(usableDetails(allPoints(store.prepared).find(p => p.label === 'First customer')!).length).toBe(2)
  })
})

describe('figure wording from the model (Dec 19)', () => {
  it('keeps the slide’s own wording when its numbers match, not the parser’s guess', async () => {
    const { figureText } = await import('../src/prep/spoken')
    const { extractQuantities } = await import('../src/text/normalize')
    const q = (t: string) => extractQuantities(t)[0]
    expect(figureText({ text: '2,025 doubls', quantity: q('November 2025 doubled') })).toBe('2025')
    expect(figureText({ text: '8.5M pcses', quantity: q('8.5 million Windows PCs') })).toBe('8.5 million')
    expect(figureText({ text: '~3 hours', quantity: q('about three hours') })).toMatch(/^about 3 hours$/)
    expect(figureText({ text: '$30/month', quantity: q('$30 per month') })).toBe('$30/month')
  })
})
