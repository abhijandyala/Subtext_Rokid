// npm run replay -- fixtures/runs/run-a.json [--trace traces/run-a.jsonl] [--semantic] [--quiet-partials]
// Prints timestamp, event, cue text and supporting source as the run plays.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { aiEnabled, describeProvider } from '../src/ai/provider'
import { modelSemanticMatcher } from '../src/live/semantic'
import { loadScript, runReplay, toScenarioJsonl } from '../src/replay/run'

const args = process.argv.slice(2)
const flag = (n: string) => args.includes(`--${n}`)
const opt = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined)
const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--trace')
if (!files.length) {
  console.error('usage: npm run replay -- <script.json> [--trace out.jsonl] [--semantic] [--partials]')
  process.exit(1)
}
const semantic = flag('semantic') && aiEnabled() ? modelSemanticMatcher(l => console.log(l)) : null
if (flag('semantic') && !semantic) console.error('(--semantic ignored: no AI key; set OPENAI_API_KEY)')
if (semantic) console.log(`(live matching: ${describeProvider()})`)

for (const file of files) {
  const script = loadScript(file)
  console.log(`\n=== ${script.name} ===\n${script.description ?? ''}\n`)
  const result = await runReplay(script, {
    semantic,
    print: line => {
      if (!flag('partials') && line.includes('partial ')) return
      console.log(line)
    },
  })
  const r = result.review.review
  console.log('\n--- review ---')
  for (const [k, items] of Object.entries({ strengths: r.strengths, answered: r.answered_questions, open: r.open_questions, missed: r.missed_points, teammate: r.teammate_missed ?? [] }))
    for (const it of items) console.log(`${k.padEnd(9)} ${it.text}`)
  for (const p of r.pacing) console.log(`pacing    ${p.title}: ${p.actual_s} s${p.planned_s !== undefined ? ` (planned ${p.planned_s} s)` : ''}${p.status ? ` · ${p.status}` : ''}`)
  const trace = opt('trace')
  if (trace) {
    mkdirSync(dirname(trace), { recursive: true })
    writeFileSync(trace, toScenarioJsonl(result, `Real speech-service output for ${script.name} (replay, scripted transcript). ${script.description ?? ''}`))
    console.log(`\ntrace written to ${trace}`)
  }
}
