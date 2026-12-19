// The spoken line (Dec 19): one sentence per point the speaker would say, for the steady next line and
// the phone's Script screen. Lint, the outline sentence, caching, and the whole path with a fake model:
// no request leaves the machine.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setStructuredCallerForTests, type StructuredCaller } from '../src/ai/provider'
import { CONTRACT_VERSION, DEFAULT_SETTINGS, validateMessage, type AdhvikToAbhi, type CorrectionConfirmed, type NextLine, type SourceUpsert } from '../src/contract'
import { LiveSession } from '../src/live/session'
import { sessionSettings } from '../src/live/settings'
import { ScriptedTranscriber } from '../src/live/transcriber'
import { extractSourceModel } from '../src/prep/extract-model'
import { allPoints, type Point } from '../src/prep/model'
import {
  BANNED,
  cachedSpokenWriter,
  lintSpoken,
  lintTalk,
  modelSpokenWriter,
  outlineLine,
  pointLine,
  SPOKEN_SYSTEM,
  type SpokenPoint,
  type SpokenWriter,
} from '../src/prep/spoken'
import { TalkStore, toPrepResult, type PrepMessage } from '../src/prep/talk-store'

const load = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as { messages: PrepMessage[] }
const demo = load('../fixtures/demo-talk.json')
const release = load('../fixtures/decks/release-check.json')

const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'speech-spoken-'))
  dirs.push(d)
  return d
}
// Every test starts with a model that refuses: a test that forgets its fake can never reach a real
// provider, even with a key in the environment.
const refuse: StructuredCaller = (async () => {
  throw new Error('a real model call was attempted in a test')
}) as StructuredCaller
beforeEach(() => setStructuredCallerForTests(refuse))
afterEach(() => {
  setStructuredCallerForTests(null)
  dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true }))
})

// ---------------------------------------------------------------------------

describe('lint', () => {
  const clean = (line: string, details: string[] = []) => lintSpoken(line, { details })

  it('passes a plain spoken sentence', () => {
    expect(clean('We’ve got 13 paying customers this month.', ['13 customers'])).toEqual([])
    expect(clean('Domino tests every change before it ships.')).toEqual([])
  })

  it('catches every banned word and phrase', () => {
    const cases: Array<[string, string]> = [
      ['We leverage our data to help teams.', 'leverage'],
      ['Deploys stay seamless for the whole team.', 'seamless'],
      ['We built a robust checker for every change.', 'robust'],
      ['We delve into every change before release.', 'delve'],
      ['This will unlock faster releases for you.', 'unlock'],
      ['We empower teams to ship on Fridays.', 'empower'],
      ['We revolutionize how teams test changes.', 'revolutionize'],
      ['It is a cutting-edge way to test changes.', 'cutting-edge'],
      ['Honestly it is a game-changer for our teams.', 'game-changer'],
      ['We harness the logs to find the break.', 'harness'],
      ['It will elevate every release you make.', 'elevate'],
      ['We streamline the review for every team.', 'streamline'],
      ['There is real synergy between the two teams.', 'synergy'],
      ['In today’s world every team ships daily.', 'in today’s'],
      ['It’s not just a test runner for teams.', 'it’s not just'],
      ['It not only tests changes but also explains them.', 'not only … but'],
      ['At the end of the day we ship safer code.', 'at the end of the day'],
      ['We transform the way teams ship software.', 'transform the way'],
      ['Our growth is a testament to the product.', 'a testament'],
      ['We help you navigate the release process.', 'navigate the'],
      ['Software is an ever-evolving thing for teams.', 'ever-evolving'],
      ['The testing landscape keeps changing every year.', 'landscape'],
      ['Every release is a journey for the team.', 'journey'],
      ['Let me dive into how the checker works.', 'dive into'],
      ['Let’s explore how the checker works today.', 'let’s explore'],
      ['Imagine a world where nothing breaks in production.', 'imagine a world'],
    ]
    for (const [line, name] of cases) expect(clean(line), line).toContain(`uses “${name}”`)
    // Every listed pattern is exercised by at least one case above or below.
    expect(BANNED.length).toBeGreaterThanOrEqual(cases.length)
    expect(clean('We’re thrilled to show you our amazing product.').some(p => p.startsWith('sounds like hype'))).toBe(true)
    const more: Array<[string, string]> = [
      ['We built an innovative way to test changes.', 'innovative'],
      ['Testing every change is crucial for our users.', 'crucial'],
      ['We run a comprehensive check on every change.', 'comprehensive'],
      ['We unleash the logs on every single change.', 'unleash'],
      ['We embarked on this after our own outage.', 'embark'],
      ['We showcase every break before it ships.', 'showcase'],
    ]
    for (const [l, name] of more) expect(clean(l), l).toContain(`uses “${name}”`)
    expect(clean('It’s worth noting that every change gets tested.').some(p => p.startsWith('sounds like filler'))).toBe(true)
    for (const l of ['Here’s the thing, releases break all the time.', 'The result? Fewer broken releases every week.', 'That’s where Tripwire comes in for your team.', 'Picture this, a release that never breaks.'])
      expect(clean(l).some(p => p.startsWith('uses a setup')), l).toBe(true)
    expect(clean('This slide shows how a change gets tested.').some(p => p.startsWith('describes the slide')), 'slide').toBe(true)
    // Plain speech that only looks close is fine.
    for (const l of ['Here’s what a customer sees when they order.', 'Picture the last release that broke on you.', 'We picture this working in every dorm.'])
      expect(clean(l), l).toEqual([])
  })

  it('catches dashes, semicolons, colons and exclamation marks, but not a hyphenated word or a time', () => {
    expect(clean('We test every change — before it ships.')).toContain('uses a dash')
    expect(clean('We test every change – before it ships.')).toContain('uses a dash')
    expect(clean('We test every change - before it ships.')).toContain('uses a dash')
    expect(clean('We test every change; nothing ships blind.')).toContain('uses a semicolon')
    expect(clean('Our promise: we test every change.')).toContain('uses a colon')
    expect(clean('We test every change before it ships!')).toContain('uses an exclamation mark')
    expect(clean('We sell five-minute meal kits for dorm lockers.')).toEqual([])
    expect(clean('Lockers are stocked by 5:30 pm every day.')).toEqual([])
  })

  it('catches a line too long to say in one breath, or too short to be a sentence', () => {
    const seventeen = 'We check every single change against every system it touches before any of it ships out today.'
    expect(seventeen.split(' ')).toHaveLength(17)
    expect(clean(seventeen).some(p => p.startsWith('is 17 words'))).toBe(true)
    const long = 'Our checker replays each configuration change against thirty days of production traffic logs.'
    expect(long.length).toBeGreaterThan(90)
    expect(clean(long).some(p => /characters/.test(p))).toBe(true)
    expect(clean('Two routine changes.')).toContain('is only 3 words')
    expect(clean('We test every change. Nothing ships blind.')).toContain('is more than one sentence')
  })

  it('keeps the slide’s figures, written any way, and adds none of its own', () => {
    expect(clean('Our first customer came in fast at $30 a month.', ['48 hours', '$30/month'])).toEqual(['leaves out “48 hours”'])
    expect(clean('We got our first customer in two days at $30 a month.', ['48 hours', '$30/month'])).toEqual([])
    expect(clean('We’re asking for two introductions to clinic networks.', ['2 introductions'])).toEqual([])
    const p = lintSpoken('We have 40 paying customers this month already.', { details: [], source: 'The company has 13 paying customers this month.' })
    expect(p).toContain('adds “40 paying customers”, which isn’t on the slide')
  })

  it('catches a line that reads the slide title back, and the same opener line after line', () => {
    expect(lintSpoken('Test a change against everything it touches.', { title: 'Test a change against everything it touches.', details: [] })).toContain('reads the slide title back')
    const talk = lintTalk([
      { point_id: 'a', line: 'So, speakers lose their place all the time.', point: { details: [] } },
      { point_id: 'b', line: 'Our glasses show the next line as you go.', point: { details: [] } },
      { point_id: 'c', line: 'So, we tested it with three clinics last month.', point: { details: [] } },
    ])
    expect(talk.get('a')).toEqual([])
    expect(talk.get('b')).toEqual([])
    expect(talk.get('c')).toContain('starts with “So” again')
  })

  it('flags three lines in a row with the same first two words, but not the same start spread out', () => {
    const at = (lines: string[]) => lintTalk(lines.map((line, i) => ({ point_id: String(i), line, point: { details: [] } })))
    const row = at(['We have a checker for every change.', 'We have a replay of real traffic.', 'We have a flag before anything ships.'])
    expect(row.get('2')!.some(p => p.startsWith('starts with “we have”'))).toBe(true)
    const spread = at(['We have a checker for every change.', 'We have a replay of real traffic.', 'It flags a break before anything ships.', 'We have two design partners lined up.'])
    for (const v of spread.values()) expect(v).toEqual([])
  })

  it('the prompt has 6 to 10 bad/good pairs, and every good example passes the lint', () => {
    const good = [...SPOKEN_SYSTEM.matchAll(/^Good: (.+)$/gm)].map(m => m[1])
    const bad = [...SPOKEN_SYSTEM.matchAll(/^Bad: (.+)$/gm)].map(m => m[1])
    expect(good.length).toBe(bad.length)
    expect(good.length).toBeGreaterThanOrEqual(6)
    expect(good.length).toBeLessThanOrEqual(10)
    for (const g of good) expect(clean(g), g).toEqual([])
    // Most bad examples are caught by the lint alone (the rest are voice: "The company has …").
    expect(bad.filter(b => clean(b).length > 0).length).toBeGreaterThanOrEqual(6)
  })
})

describe('the outline sentence (no model)', () => {
  const line = (label: string, summary: string) => outlineLine({ label, summary })

  it('turns the user’s real kinds of points into sentences, never “Title · label”', () => {
    expect(line('Core promise', 'Test a change against everything it touches.')).toBe('Test a change against everything it touches.')
    expect(line('Core promise', 'Core promise: test a change against everything it touches')).toBe('Test a change against everything it touches.')
    expect(line('Cloudflare outage', 'Two routine changes.')).toBe('Two routine changes.')
    expect(line('Cloudflare outage', '')).toBe('Cloudflare outage.')
    expect(line('Systems in one view', '5 25 Systems in one view')).toBe('Systems in one view, 5 and 25.')
    expect(line('Clinics that churn', '30%')).toBe('Clinics that churn, 30%.')
    expect(line('Paying customers', 'The company has 13 paying customers this month.')).toBe('We have 13 paying customers this month.')
    expect(line('School intros', 'The ask is for two introductions to schools that run debate clubs.')).toBe('We’re asking for two introductions to schools that run debate clubs.')
    expect(line('Lost place', 'YOU KNOW THE MATERIAL.')).toBe('You know the material.')
    expect(line('Problem', 'Problem · Speakers lose their place -')).toBe('Speakers lose their place.')
  })

  it('fits the lens: at most 90 characters, ending at a clause break as a sentence when it can', () => {
    const l = line('Long', 'A very long summary that goes on and on about how the glasses listen during the talk and show a short reminder after one second of silence')
    expect(l).toBe('A very long summary that goes on and on about how the glasses listen during the talk.')
    expect(l.length).toBeLessThanOrEqual(90)
    // No break that leaves a sentence: cut at a word with "…".
    const run = line('Long', 'Supercalifragilistic extraordinarily overlong unbroken wordy phrasing continues indefinitely onward forever more endlessly')
    expect(run.length).toBeLessThanOrEqual(90)
    expect(run.endsWith('…')).toBe(true)
  })

  it('every point of the fixture decks gets a sentence without the old “ · ” join', () => {
    for (const fx of [demo, release]) {
      const store = new TalkStore('t')
      for (const m of fx.messages) store.apply(m)
      for (const s of toPrepResult(store.prepared).sections)
        for (const p of s.points) if (p.line) {
          expect(p.line).not.toContain(' · ')
          expect(['outline', 'script']).toContain(p.line_source)
        }
    }
  })
})

// ---------------------------------------------------------------------------

const sp = (id: string, summary: string, figures: string[] = []): SpokenPoint => ({ point_id: id, section: 'Traction', label: id, summary, figures, excerpt: summary })

describe('caching', () => {
  it('a second run makes no model call; changing one point asks for that point only', async () => {
    const dir = tmp()
    const asked: string[][] = []
    const inner: SpokenWriter = async req => {
      asked.push(req.write)
      return Object.fromEntries(req.write.map(id => [id, `We say point ${id} out loud here.`]))
    }
    const points = [sp('a', 'First thing.'), sp('b', 'Second thing.'), sp('c', 'Third thing.')]
    const req = { title: 'Talk', points, write: ['a', 'b', 'c'], known: {} }
    const first = await cachedSpokenWriter(dir, 'k', inner)(req)
    expect(asked).toEqual([['a', 'b', 'c']])
    const again = await cachedSpokenWriter(dir, 'k', inner)(req) // a restart
    expect(again).toEqual(first)
    expect(asked).toHaveLength(1)
    const edited = [points[0], sp('b', 'Second thing, edited.'), points[2]]
    await cachedSpokenWriter(dir, 'k', inner)({ ...req, points: edited })
    expect(asked).toEqual([['a', 'b', 'c'], ['b']])
    // Another provider or prompt version is another cache.
    await cachedSpokenWriter(dir, 'other', inner)(req)
    expect(asked).toHaveLength(3)
  })

  it('a second call that fails outright caches nothing for those points; a line bad twice is remembered', async () => {
    const dir = tmp()
    const points = [sp('a', 'First thing we do.'), sp('b', 'Second thing we do.'), sp('c', 'Third thing we do.')]
    let call = 0
    setStructuredCallerForTests((async (req: { user: string }) => {
      call++
      const input = JSON.parse(req.user) as { points: Array<{ point_id: string; write: boolean }> }
      const ids = input.points.filter(p => p.write).map(p => p.point_id)
      if (call === 2) return { output: null, ms: 1, provider: 'openai', model: 'fake', error: 'timeout' }
      // a is fine; b and c break the rules (and keep breaking them on the third call).
      return { output: { lines: ids.map(id => ({ point_id: id, line: id === 'a' ? 'We do the first thing every single day.' : 'We leverage synergy.' })) }, ms: 1, provider: 'openai', model: 'fake' }
    }) as StructuredCaller)
    const writer = () => cachedSpokenWriter(dir, 'k', modelSpokenWriter())
    const req = { points, write: ['a', 'b', 'c'], known: {} }
    expect(await writer()(req)).toEqual({ a: 'We do the first thing every single day.' })
    expect(call).toBe(2)
    // A restart: a comes from the cache; b and c were never cached, so they're asked again, and this
    // time the second try answers (still badly), so they're remembered as null.
    expect(await writer()(req)).toEqual({ a: 'We do the first thing every single day.', b: null, c: null })
    expect(call).toBe(4)
    expect(await writer()(req)).toEqual({ a: 'We do the first thing every single day.', b: null, c: null })
    expect(call).toBe(4)
  })

  it('a failed call is not cached, so a restart tries again', async () => {
    const dir = tmp()
    let calls = 0
    const failing: SpokenWriter = async () => (calls++, null)
    const points = [sp('a', 'First thing.')]
    expect(await cachedSpokenWriter(dir, 'k', failing)({ points, write: ['a'], known: {} })).toBeNull()
    await cachedSpokenWriter(dir, 'k', failing)({ points, write: ['a'], known: {} })
    expect(calls).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// The whole path with a fake model

interface Asked {
  write: string[]
  redo: boolean
  points: Array<{ point_id: string; label: string; summary: string; figures: string[]; write: boolean; line?: string }>
}

/** Extraction fails (the heuristic outline stays); spoken lines come from `lineFor`. */
function fakeModel(lineFor: (p: Asked['points'][number], redo: boolean) => string, asked: Asked[] = []): StructuredCaller {
  return (async (req: { name: string; user: string }) => {
    if (req.name !== 'spoken_lines') return { output: null, ms: 1, provider: 'openai', model: 'fake', error: 'fake' }
    const input = JSON.parse(req.user) as { points: Asked['points']; redo?: unknown[] }
    const write = input.points.filter(p => p.write)
    asked.push({ write: write.map(p => p.point_id), redo: !!input.redo, points: input.points })
    return { output: { lines: write.map(p => ({ point_id: p.point_id, line: lineFor(p, !!input.redo) })) }, ms: 1, provider: 'openai', model: 'fake' }
  }) as StructuredCaller
}

const OPENERS = ['Here’s', 'Look at', 'Think about', 'Picture', 'Remember', 'Consider']
let opener = 0
/** A clean spoken line that keeps the point's figures. */
const goodLine = (p: { figures: string[] }) => `${OPENERS[opener++ % OPENERS.length]} this part of our story${p.figures.length ? ` with ${p.figures.join(' and ')}` : ''}.`

function store(opts: { stateDir?: string; fixture?: { messages: PrepMessage[] }; writer?: SpokenWriter } = {}) {
  const s = new TalkStore('talk-demo', { extractor: src => extractSourceModel(src), writer: opts.writer ?? modelSpokenWriter(), stateDir: opts.stateDir })
  for (const m of (opts.fixture ?? demo).messages) s.apply(m)
  return s
}
const shown = (s: TalkStore, id: string) => toPrepResult(s.prepared).sections.flatMap(x => x.points).find(p => p.point_id === id)!

function session(s: TalkStore) {
  const out: AdhvikToAbhi[] = []
  const allOn = Object.fromEntries(Object.keys(DEFAULT_SETTINGS.cues.types).map(t => [t, true]))
  const tuned = sessionSettings({ cues: { wait_ms: 1000, min_gap_s: 0, next_line: 'always', types: allOn }, lens: { auto_hide_s: 0 } })!
  const live = new LiveSession({
    start: { v: CONTRACT_VERSION, type: 'session_start', msg_id: 'st', talk_id: s.talk_id, session_id: 'sess', started_wall: new Date(0).toISOString(), audio: { encoding: 's16le', sample_rate: 16000, channels: 1 }, mic_source: 'glasses' },
    store: s,
    transcriber: new ScriptedTranscriber([]),
    pause: tuned.pause,
    vad: tuned.vad,
    cues: tuned.cues,
    send: m => out.push(m),
  })
  return { live, lines: () => out.filter((m): m is NextLine => m.type === 'next_line') }
}

let n = 0
const correction = (body: Partial<CorrectionConfirmed>): CorrectionConfirmed => ({
  v: 0,
  type: 'correction_confirmed',
  msg_id: `c-${++n}`,
  talk_id: 'talk-demo',
  correction_id: `k-${n}`,
  resolution: 'custom_value',
  author: { presenter_id: 'p-abhi', via: 'phone' },
  confirmed_wall: `2026-12-18T10:00:${String(n).padStart(2, '0')}Z`,
  ...body,
})

describe('prep → lens → phone, with a fake model', () => {
  it('publishes the outline first, then the written lines; the lens and the phone show the same line', async () => {
    const asked: Asked[] = []
    setStructuredCallerForTests(fakeModel(goodLine, asked))
    const s = store()
    const versions: number[] = []
    s.onChange(p => versions.push(p.version))
    // Before the writer answers: the outline sentence.
    const problem = allPoints(s.prepared)[0].point_id
    expect(shown(s, problem).line_source).toBe('outline')
    await s.settled()
    expect(versions.length).toBeGreaterThan(0) // published again once the lines arrived
    expect(asked).toHaveLength(1) // one call for the whole talk

    const result = toPrepResult(s.prepared)
    expect(validateMessage(result).ok).toBe(true)
    const pts = result.sections.flatMap(x => x.points)
    const written = pts.filter(p => p.line_source === 'written')
    expect(written.length).toBeGreaterThan(0)
    // The deck point with a script sentence uses the speaker's script.
    const scripted = pts.find(p => p.line_source === 'script')!
    expect(scripted.line).toBe('We now have 30 paying customers this month.')
    // Script points and teammates' points aren't asked for.
    expect(asked[0].write).not.toContain(scripted.point_id)
    // A teammate's part ("The ask", Adhvik) has no line: it's never on the wearer's lens.
    const ask = result.sections.find(x => x.title === 'The ask')!
    expect(ask.points.every(p => p.line === undefined && p.line_source === undefined)).toBe(true)
    for (const p of ask.points) expect(asked[0].write).not.toContain(p.point_id)

    // The lens: the first next_line is the first point's written line, same as the phone's.
    const { live, lines } = session(s)
    await live.start()
    const first = lines()[0]
    expect(first.text).toBe(pts.find(p => p.point_id === first.point_id)!.line)
    expect(first.label).toMatch(/^NEXT · SLIDE 1$/)
    for (const p of allPoints(s.prepared)) {
      const want = pts.find(x => x.point_id === p.point_id)!
      if (want.line) expect(live.lineFor(p).text).toBe(want.line)
    }
    await live.end()
  })

  it('a line that breaks the rules is asked for once more, alone; one that fails twice falls back to the outline', async () => {
    const asked: Asked[] = []
    const s0 = new TalkStore('t0')
    for (const m of demo.messages) s0.apply(m)
    const [fixable, hopeless] = toPrepResult(s0.prepared).sections.flatMap(x => x.points).filter(p => p.line_source === 'outline').map(p => p.point_id)
    setStructuredCallerForTests(
      fakeModel((p, redo) => {
        if (p.point_id === fixable) return redo ? goodLine(p) : 'We leverage a robust platform — seamlessly!'
        if (p.point_id === hopeless) return 'In today’s landscape, it’s not just a tool.'
        return goodLine(p)
      }, asked),
    )
    const s = store()
    await s.settled()
    expect(asked.map(a => a.redo)).toEqual([false, true])
    expect(asked[1].write.sort()).toEqual([fixable, hopeless].sort())
    expect(shown(s, fixable).line_source).toBe('written')
    expect(shown(s, fixable).line).not.toMatch(/leverage/)
    expect(shown(s, hopeless).line_source).toBe('outline')
    expect(shown(s, hopeless).line).toBe(outlineLine(allPoints(s.prepared).find(p => p.point_id === hopeless)!))
  })

  it('no model at all: outline sentences, and the writer is never asked for anything', async () => {
    let calls = 0
    setStructuredCallerForTests((async () => (calls++, { output: null, ms: 1, provider: 'off', model: 'none', error: 'off' })) as StructuredCaller)
    const s = store()
    await s.settled()
    const sources = new Set(toPrepResult(s.prepared).sections.flatMap(x => x.points).map(p => p.line_source).filter(Boolean))
    expect([...sources].sort()).toEqual(['outline', 'script'])
    // Two extraction attempts (deck, script) and one writer attempt: no retry loop.
    expect(calls).toBe(3)
  })

  it('caches through the store: a restart asks nothing; a changed slide re-asks only its own points', async () => {
    const dir = tmp()
    const asked: Asked[] = []
    setStructuredCallerForTests(fakeModel(goodLine, asked))
    const cache = join(dir, 'spoken')
    const writer = () => cachedSpokenWriter(cache, 'spoken-v1 fake', modelSpokenWriter())
    const a = store({ stateDir: dir, writer: writer() })
    await a.settled()
    expect(asked).toHaveLength(1)
    const lines = toPrepResult(a.prepared).sections.flatMap(x => x.points.map(p => p.line))

    const b = store({ stateDir: dir, writer: writer() }) // a restart
    await b.settled()
    expect(asked).toHaveLength(1)
    expect(toPrepResult(b.prepared).sections.flatMap(x => x.points.map(p => p.line))).toEqual(lines)

    // A correction elsewhere rebuilds the outline but asks nothing.
    b.apply(correction({ conflict_id: b.prepared.conflicts[0].conflict_id, resolution: 'use_option', option_index: 0 }))
    await b.settled()
    const deck = demo.messages.find(m => m.type === 'source_upsert' && m.source_id === 'deck') as SourceUpsert
    b.apply({ ...deck, msg_id: 'd2', revision: 2, units: deck.units.map(u => (u.ref === 'slide 2' ? { ...u, text: 'How it works: The glasses listen and show a short reminder after a pause.' } : u)) })
    await b.settled()
    const slide2 = allPoints(b.prepared).filter(p => p.sources[0].source_id === 'deck' && p.sources[0].ref === 'slide 2').map(p => p.point_id)
    expect(asked.length).toBe(2)
    expect(asked[1].write.length).toBeGreaterThan(0)
    for (const id of asked[1].write) expect(slide2).toContain(id)
  })
})

describe('the speaker’s own line', () => {
  it('wins over the written line, shows as “yours”, keeps the NEXT cue’s label, and can be undone', async () => {
    const asked: Asked[] = []
    setStructuredCallerForTests(fakeModel(goodLine, asked))
    const s = store()
    await s.settled()
    const target = toPrepResult(s.prepared).sections.flatMap(x => x.points).find(p => p.line_source === 'written' && p.details.length)!
    const before = allPoints(s.prepared).find(p => p.point_id === target.point_id)!
    const mine = 'We signed our first customer in 48 hours at $30 a month.'

    const edit = correction({ point_id: target.point_id, value: mine })
    s.apply(edit)
    await s.settled()
    const p = allPoints(s.prepared).find(x => x.point_id === target.point_id)!
    expect(p.wording).toBe(mine)
    expect(p.label).toBe(before.label) // the NEXT cue ("Customer proof · first customer") is unchanged
    expect(shown(s, target.point_id)).toMatchObject({ line: mine, line_source: 'yours', summary: mine })
    expect(pointLine(s.prepared, p)).toMatchObject({ text: mine, source: 'yours' })
    // Its own words help matching; its figures stay usable.
    expect(p.keywords).toEqual(expect.arrayContaining(['sign']))
    expect(p.details.filter(d => d.status === 'corrected').map(d => d.text)).toEqual(expect.arrayContaining(['48 hours', '$30/month']))
    const { live } = session(s)
    expect(live.lineFor(p).text).toBe(mine)
    await live.end()

    // Undo: a later point correction with resolution use_option (no value) puts the written line back.
    const calls = asked.length
    const undo = correction({ point_id: target.point_id, resolution: 'use_option', value: undefined })
    s.apply(undo)
    await s.settled()
    const back = allPoints(s.prepared).find(x => x.point_id === target.point_id)!
    expect(back.wording).toBeUndefined()
    expect(shown(s, target.point_id)).toMatchObject({ line: target.line, line_source: 'written' })
    expect(toPrepResult(s.prepared).applied_corrections).toContain(undo.correction_id)
    expect(asked.length).toBe(calls) // remembered, not written again
  })

  it('undo as the phone can send it through notes-service: use_option with option_index 0 on a point', async () => {
    setStructuredCallerForTests(fakeModel(goodLine))
    const s = store()
    await s.settled()
    const target = toPrepResult(s.prepared).sections.flatMap(x => x.points).find(p => p.line_source === 'written')!
    s.apply(correction({ point_id: target.point_id, value: 'We keep speakers on track when questions change the order.' }))
    expect(shown(s, target.point_id).line_source).toBe('yours')
    // notes-service requires an option_index for use_option; on a point correction it means nothing.
    const undo = correction({ point_id: target.point_id, resolution: 'use_option', value: undefined, option_index: 0 })
    expect(validateMessage(undo).ok).toBe(true)
    s.apply(undo)
    await s.settled()
    expect(shown(s, target.point_id)).toMatchObject({ line: target.line, line_source: 'written', summary: target.summary })
    expect(toPrepResult(s.prepared).applied_corrections).toContain(undo.correction_id)
  })

  it('an empty custom_value also means “back to the generated line”', () => {
    const s = new TalkStore('talk-demo')
    for (const m of demo.messages) s.apply(m)
    const id = allPoints(s.prepared)[0].point_id
    s.apply(correction({ point_id: id, value: 'We keep speakers on track when questions change the order.' }))
    expect(shown(s, id).line_source).toBe('yours')
    s.apply(correction({ point_id: id, value: '' }))
    expect(shown(s, id).line_source).toBe('outline')
  })

  it('an edit from What it learned (“label · sentence”) shows only its sentence on the lens and the phone', async () => {
    const s = new TalkStore('talk-demo')
    for (const m of demo.messages) s.apply(m)
    const id = allPoints(s.prepared)[0].point_id
    s.apply(correction({ point_id: id, value: 'Lost place · Speakers lose their place when a judge asks about pricing.' }))
    expect(shown(s, id)).toMatchObject({ line: 'Speakers lose their place when a judge asks about pricing.', line_source: 'yours' })
    const { live } = session(s)
    expect(live.lineFor(allPoints(s.prepared).find(p => p.point_id === id)!).text).toBe('Speakers lose their place when a judge asks about pricing.')
    await live.end()
  })

  it('wins over the uploaded script too', () => {
    const s = new TalkStore('talk-demo')
    for (const m of demo.messages) s.apply(m)
    const scripted = toPrepResult(s.prepared).sections.flatMap(x => x.points).find(p => p.line_source === 'script')!
    s.apply(correction({ point_id: scripted.point_id, value: 'We’re at 30 paying customers this month.' }))
    expect(shown(s, scripted.point_id)).toMatchObject({ line: 'We’re at 30 paying customers this month.', line_source: 'yours' })
  })
})

describe('the steady line passes slide furniture', () => {
  it('an event name, track or website is never a line, on the lens or the phone', async () => {
    const furniture: SourceUpsert = {
      v: 0,
      type: 'source_upsert',
      msg_id: 'f-1',
      talk_id: 'talk-f',
      source_id: 'deck',
      revision: 1,
      name: 'deck.pdf',
      format: 'pdf',
      units: [
        { ref: 'slide 1', kind: 'slide', text: 'Open Agent Hackathon\n2026 · Track 1', readable: true },
        { ref: 'slide 2', kind: 'slide', text: 'Problem: Releases break in ways nobody tested.', readable: true },
        { ref: 'slide 3', kind: 'slide', text: 'The ask: Two design partners. tripwire.example.dev', readable: true },
      ],
    }
    const s = new TalkStore('talk-f')
    s.apply(furniture)
    const pts = toPrepResult(s.prepared).sections.flatMap(x => x.points)
    const event = allPoints(s.prepared).find(p => p.sources[0].ref === 'slide 1')!
    expect(event.priority).toBe(1)
    expect(pts.find(p => p.point_id === event.point_id)!.line).toBeUndefined()
    const { live, lines } = session(s)
    await live.start()
    expect(lines()[0].point_id).not.toBe(event.point_id)
    expect(lines()[0].text).toBe('Releases break in ways nobody tested.')
    await live.end()

    // The release-check fixture: its hackathon and website points have no line.
    const r = new TalkStore('talk-release')
    for (const m of release.messages) r.apply(m)
    const furn = allPoints(r.prepared).filter((p: Point) => /hackathon|track/i.test(p.label))
    expect(furn.length).toBeGreaterThan(0)
    for (const p of furn) expect(shown(r, p.point_id).line).toBeUndefined()
  })
})

describe('lint: capitals, counts and unclear numbers (spoken-v3)', () => {
  it('flags a heading capital in the middle of a line', () => {
    expect(lintSpoken('We put Five-minute meal kits in dorm fridge lockers.', { details: [] }).join(' ')).toMatch(/stray capital/)
    expect(lintSpoken('We put five-minute meal kits in dorm fridge lockers.', { details: [] })).toEqual([])
  })
  it('leaves names, acronyms and Series A alone', () => {
    expect(lintSpoken('We closed our Series A with Home Depot in March.', { details: [] })).toEqual([])
    expect(lintSpoken('Our CAC is $14, and lifetime value is $96.', { details: ['$14', '$96'] })).toEqual([])
  })
  it('does not require a bare stat-tile number the line can’t explain', () => {
    expect(lintSpoken('We check every change across all your systems in one view.', { details: ['5', '25'] })).toEqual([])
    expect(lintSpoken('We replay every change against real traffic.', { details: ['30 days'] }).join(' ')).toMatch(/leaves out/)
  })
})

describe('lint: scores and months as people say them (spoken-v4)', () => {
  it('flags 0/10 and Nov 2025, leaves $30/month and 24/7 words alone', () => {
    expect(lintSpoken('Nemotron alone went 0/10 and answered unsure every time.', { details: [] }).join(' ')).toMatch(/score/)
    expect(lintSpoken('In Nov 2025, one change broke much of the web.', { details: [] }).join(' ')).toMatch(/month/)
    expect(lintSpoken('Nemotron alone got zero out of ten every time.', { details: [] })).toEqual([])
    expect(lintSpoken('It costs $30/month for each clinic we sign.', { details: ['$30/month'] })).toEqual([])
    expect(lintSpoken('In November 2025, one change broke much of the web.', { details: [] })).toEqual([])
  })
})
