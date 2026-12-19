// Script eval: runs prep and the spoken lines over several talks and prints every line the lens would
// show, with its lint result, then a summary per talk and overall.
//
//   npm run script-eval                       the fixture talks, with a FAKE model (no network, free)
//   npm run script-eval -- my-deck.json       a fixture-format file ({ messages: [talk_upsert, source_upsert…] })
//   npm run script-eval -- slides.txt         plain text: one slide per block, blocks split by a line of ---
//   npm run script-eval -- --no-model         no writer at all: the outline sentences only
//   npm run script-eval -- --real             the configured AI provider (costs money; cached in .state/script-eval)
//
// It never calls a real model without --real.
import { readFileSync, readdirSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { aiProvider, describeProvider, setStructuredCallerForTests, type StructuredCaller } from '../src/ai/provider'
import type { SourceUpsert } from '../src/contract'
import { extractSourceModel } from '../src/prep/extract-model'
import { cachedSpokenWriter, lintPointOf, lintTalk, modelSpokenWriter, outlineLine, spokenPoints, SPOKEN_PROMPT_VERSION, type SpokenWriter } from '../src/prep/spoken'
import { cachedExtractor, TalkStore, toPrepResult, type Extractor, type PrepMessage } from '../src/prep/talk-store'

const args = process.argv.slice(2)
const real = args.includes('--real')
const noModel = args.includes('--no-model')
const files = args.filter(a => !a.startsWith('--'))
const root = fileURLToPath(new URL('..', import.meta.url))

if (real && aiProvider() === 'off') {
  console.error('--real needs an AI provider key (OPENAI_API_KEY or ANTHROPIC_API_KEY). Nothing was run.')
  process.exit(1)
}

/** The fake model: no extraction (the heuristic outline stays) and the outline sentence as each "written" line. */
const fake: StructuredCaller = (async (req: { name: string; user: string }) => {
  if (req.name !== 'spoken_lines') return { output: null, ms: 0, provider: 'off', model: 'fake', error: 'fake model: heuristic outline' }
  const input = JSON.parse(req.user) as { points: Array<{ point_id: string; label: string; summary: string; write: boolean }> }
  const lines = input.points.filter(p => p.write).map(p => ({ point_id: p.point_id, line: outlineLine(p) }))
  return { output: { lines }, ms: 0, provider: 'off', model: 'fake' }
}) as StructuredCaller
if (!real) setStructuredCallerForTests(fake)

function load(file: string): PrepMessage[] {
  const text = readFileSync(file, 'utf8')
  if (extname(file) === '.json') return (JSON.parse(text) as { messages: PrepMessage[] }).messages
  const name = basename(file, extname(file))
  const talk_id = `eval-${name}`
  const slides = text.split(/^\s*---\s*$/m).map(s => s.trim()).filter(Boolean)
  const source: SourceUpsert = {
    v: 0,
    type: 'source_upsert',
    msg_id: `${talk_id}-deck`,
    talk_id,
    source_id: 'deck',
    revision: 1,
    name,
    format: 'pdf',
    units: slides.map((t, i) => ({ ref: `slide ${i + 1}`, kind: 'slide', text: t, readable: true })),
  }
  return [{ v: 0, type: 'talk_upsert', msg_id: `${talk_id}-talk`, talk_id, title: name, team: [], wearer_presenter_id: 'p-me' } as PrepMessage, source]
}

const defaults = () => [
  ...['demo-talk', 'script-talk', 'subtext-pitch'].map(n => join(root, 'fixtures', `${n}.json`)),
  ...readdirSync(join(root, 'fixtures', 'decks'))
    .filter(f => f.endsWith('.json'))
    .map(f => join(root, 'fixtures', 'decks', f)),
]

const cacheDir = join(root, '.state', 'script-eval')
const log = (l: string) => (real ? console.log(`   ${l}`) : undefined)
const extractor: Extractor | undefined = real ? cachedExtractor(join(cacheDir, 'extractions'), `extract-v2 ${describeProvider()}`, src => extractSourceModel(src, log), log) : undefined
const writer: SpokenWriter | undefined = noModel ? undefined : real ? cachedSpokenWriter(join(cacheDir, 'spoken'), `${SPOKEN_PROMPT_VERSION} ${describeProvider()}`, modelSpokenWriter(log), log) : modelSpokenWriter()

console.log(real ? `REAL model: ${describeProvider()} (cached in ${cacheDir})` : noModel ? 'No model: outline sentences only.' : 'FAKE model: each "written" line is the outline sentence, to check the plumbing. Run with --real for real lines.')

const total = { talks: 0, lines: 0, failures: 0, words: 0, bySource: {} as Record<string, number> }
for (const file of files.length ? files : defaults()) {
  const messages = load(file)
  const talkId = messages[0]?.talk_id ?? basename(file)
  const store = new TalkStore(talkId, { extractor, writer })
  for (const m of messages) store.apply(m)
  await store.settled()
  const prepared = store.prepared
  const result = toPrepResult(prepared)
  // Lint against every source of a point (a script sentence may carry a figure the slide doesn't).
  const excerpts = new Map(result.sections.flatMap(s => s.points.map(p => [p.point_id, p.sources.map(x => x.excerpt ?? '').join(' ')] as const)))
  const lintPoints = new Map(spokenPoints(prepared).map(sp => [sp.point_id, { ...lintPointOf(sp), source: `${sp.summary} ${excerpts.get(sp.point_id) ?? ''}` }]))
  const shown = result.sections.flatMap(s => s.points.filter(p => p.line).map(p => ({ s, p })))
  const problems = lintTalk(shown.map(({ p }) => ({ point_id: p.point_id, line: p.line!, point: lintPoints.get(p.point_id) ?? { details: p.details } })))

  console.log(`\n== ${prepared.title ?? talkId}  (${file.replace(root, '')})`)
  let failures = 0
  let words = 0
  const bySource: Record<string, number> = {}
  for (const s of result.sections) {
    console.log(`  ${s.title}${s.presenter_id && prepared.wearer_presenter_id && s.presenter_id !== prepared.wearer_presenter_id ? '  (a teammate’s part: not on your lens)' : ''}`)
    for (const p of s.points) {
      const ref = (p.sources[0]?.ref ?? '').padEnd(9)
      if (!p.line) {
        console.log(`    ${ref} -         (not on the lens) ${p.summary}`)
        continue
      }
      const bad = problems.get(p.point_id) ?? []
      if (bad.length) failures += 1
      words += p.line.split(/\s+/).length
      bySource[p.line_source!] = (bySource[p.line_source!] ?? 0) + 1
      console.log(`    ${ref} ${p.line_source!.padEnd(8)}  ${p.line}`)
      console.log(`              ${bad.length ? `✗ ${bad.join('; ')}` : 'ok'}`)
    }
  }
  const n = shown.length
  console.log(`  -- ${n} lines · ${failures} lint failures · ${n ? (words / n).toFixed(1) : 0} words on average · ${Object.entries(bySource).map(([k, v]) => `${k} ${v}`).join(', ')}`)
  total.talks += 1
  total.lines += n
  total.failures += failures
  total.words += words
  for (const [k, v] of Object.entries(bySource)) total.bySource[k] = (total.bySource[k] ?? 0) + v
}
console.log(
  `\n== All: ${total.talks} talks · ${total.lines} lines · ${total.failures} lint failures · ${total.lines ? (total.words / total.lines).toFixed(1) : 0} words on average · ${Object.entries(total.bySource).map(([k, v]) => `${k} ${v}`).join(', ')}`,
)
