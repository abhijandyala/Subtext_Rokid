// The phone's "Sounds written" check (script-lint.ts) is the speech service's anti-AI lint
// (speech-service/src/prep/spoken.ts): the same banned list, and the same verdict on every line for the
// rules that need only the words. Loaded by path so the phone's typecheck doesn't take in the service.
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { lintAdvice, lintLine, lintScript, MAX_SPOKEN_WORDS, soundsWritten, spokenWords, WRITTEN, WRITTEN_WORDS, type LintRule } from './script-lint'

const rules = (line: string) => lintLine(line).map(h => h.rule)
/** The phone's rules with setups and slide talk counted as words, as the server lists them all as banned. */
const asServer = (line: string) => rules(line).map(r => (r === 'setup' || r === 'slide' ? 'word' : r)).sort()

interface ServerLint {
  BANNED: Array<[RegExp, string]>
  SPOKEN_MAX_WORDS: number
  lintSpoken: (line: string, point: { details: string[] }) => string[]
  lintTalk: (lines: Array<{ point_id: string; line: string; point: { details: string[] } }>) => Map<string, string[]>
}
let server: ServerLint
beforeAll(async () => {
  const path = fileURLToPath(new URL('../../../speech-service/src/prep/spoken.ts', import.meta.url))
  server = (await import(/* @vite-ignore */ path)) as ServerLint
})

/** The server's problems as the phone's rules (the ones the phone checks; the rest are left out). */
function serverRules(line: string): LintRule[] {
  const out: LintRule[] = []
  for (const p of server.lintSpoken(line, { details: [] })) {
    if (/^uses “|^sounds like |^uses a setup|^describes the slide/.test(p) && !/^uses (a dash|a semicolon|a colon|an exclamation)/.test(p)) out.push('word')
    else if (p === 'uses a dash') out.push('dash')
    else if (p === 'uses a semicolon') out.push('semicolon')
    else if (p === 'uses a colon') out.push('colon')
    else if (p === 'uses an exclamation mark') out.push('exclaim')
    else if (p === 'trails off with an ellipsis') out.push('ellipsis')
    else if (p === 'reads like a list') out.push('list')
    else if (/^is \d+ words \(at most/.test(p)) out.push('long')
    else if (p === 'is more than one sentence') out.push('sentences')
  }
  return out.sort()
}

/** Lines a model or a speaker might write, good and bad. */
const CORPUS = [
  'Most of us lose three hours a week just running errands.',
  'We’re doing 1,200 orders a week right now.',
  'It’s $1.99 a delivery, and there’s no minimum.',
  'Doors open at 9:30 and we close at midnight.',
  'Our ratio is 3:1 couriers to stores.',
  'Domino leverages a robust testing framework to ensure seamless deployments.',
  'In today’s fast-paced world, speakers often struggle to maintain their place.',
  'Unlock unparalleled insight — 5 systems, 25 rules, one view!',
  'Campus Crate isn’t just a delivery app; it’s a game-changer for students.',
  'Let’s dive into how the platform elevates the customer journey.',
  'Revenue: up 38% month over month, a testament to strong demand.',
  'Two routine changes. Cloudflare outage.',
  'We grew from 2019–2021 without a single hire.',
  'We built it - and it works.',
  'And then we waited…',
  'Speed, price, reach, trust, and support all matter here.',
  '1. Faster checkout for every student.',
  'We are thrilled to announce our next-level, state-of-the-art, best-in-class app.',
  'Not only is it fast but it’s cheap too.',
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen',
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen',
  'We utilize a holistic, meticulous approach to foster synergy.',
  'The elevator in our dorm is broken.',
  'We stream live lectures to every dorm.',
  'Gamechangers aside, we just deliver groceries.',
  'Say goodbye to cold dinners after the dining halls close.',
  'Here’s the thing, nobody on campus cooks after ten.',
  'The result? Orders doubled in a month.',
  'This slide shows our growth since August.',
  'We’re innovative, and it’s worth noting we showcase comprehensive data.',
  'That’s where Campus Crate comes in with dinner after ten.',
]

describe('the same lint as the speech service', () => {
  it('bans exactly the server’s words and phrases', () => {
    expect(WRITTEN.map(([re, name]) => [re.source, re.flags, name])).toEqual(server.BANNED.map(([re, name]) => [re.source, re.flags, name]))
    expect(MAX_SPOKEN_WORDS).toBe(server.SPOKEN_MAX_WORDS)
  })
  it('gives the server’s verdict on every line, rule for rule', () => {
    for (const line of CORPUS) expect(asServer(line), line).toEqual(serverRules(line))
  })
  it('flags the same lines across a talk for openers', () => {
    const talk = ['So, we started in a dorm.', 'So, it grew fast.', 'We have 4 campuses.', 'We have 9 couriers.', 'We have 2 vans.', 'Our team is three people.', 'We have one ask.']
    const theirs = server.lintTalk(talk.map((line, i) => ({ point_id: String(i), line, point: { details: [] } })))
    const ours = lintScript(talk.map(text => ({ text, judged: true })))
    talk.forEach((_, i) => expect(ours[i].some(x => x.rule === 'opener'), talk[i]).toBe(theirs.get(String(i))!.some(p => /^starts with/.test(p))))
  })
})

describe('lintLine', () => {
  it('passes lines that sound said', () => {
    for (const line of ['Most of us lose three hours a week just running errands.', 'We’re doing 1,200 orders a week right now.', 'It’s $1.99 a delivery, and there’s no minimum.', 'We open at 9:30.', 'Our ratio is 3:1 couriers to stores.'])
      expect(lintLine(line), line).toEqual([])
  })
  it('flags any long or en dash, a spaced hyphen, and -- as typed', () => {
    expect(rules('We built it — and it works.')).toEqual(['dash'])
    expect(rules('We built it -- and it works.')).toEqual(['dash'])
    expect(rules('We built it – and it works.')).toEqual(['dash'])
    expect(rules('We built it - and it works.')).toEqual(['dash'])
    expect(rules('We grew from 2019–2021.')).toEqual(['dash'])
    expect(rules('A 20-minute ride.')).toEqual([])
  })
  it('flags semicolons and colons, but not times or ratios', () => {
    expect(rules('It’s fast; it’s cheap.')).toEqual(['semicolon'])
    expect(rules('Our goal: dinner after ten.')).toEqual(['colon'])
    expect(rules('We open at 9:30.')).toEqual([])
  })
  it('flags exclamation marks, trailing off, lists and two sentences', () => {
    expect(rules('We did it!')).toEqual(['exclaim'])
    expect(rules('And then we waited…')).toEqual(['ellipsis'])
    expect(rules('Speed, price, reach, trust, and support.')).toEqual(['list'])
    expect(rules('Two routine changes. Cloudflare outage.')).toEqual(['sentences'])
  })
  it(`flags more than ${MAX_SPOKEN_WORDS} words`, () => {
    const sixteen = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen'
    expect(rules(sixteen)).toEqual([])
    expect(lintLine(`${sixteen} seventeen`)).toEqual([{ rule: 'long', reason: '17 words' }])
    expect(spokenWords('It costs $4.10, a 20-minute ride')).toBe(6)
  })
  it('flags the listed words with their usual endings, showing what was said', () => {
    for (const w of ['leverage', 'seamless', 'robust', 'delve', 'unlock', 'empower', 'harness', 'elevate', 'streamline']) expect(rules(`We ${w} it.`), w).toEqual(['word'])
    expect(WRITTEN_WORDS).toContain('journey')
    expect(soundsWritten('We’re leveraging student couriers.')).toBe('“leveraging”')
    expect(soundsWritten('A game changer for dorms.')).toBe('“game changer”')
    expect(soundsWritten('We revolutionised lunch.')).toBe('“revolutionised”')
    expect(soundsWritten('It’s not just a delivery app.')).toBe('“it’s not just”')
    expect(soundsWritten('Not only is it fast but it’s cheap too.')).toBe('“not only … but”')
    expect(lintLine('Here’s the thing, nobody cooks.')).toEqual([{ rule: 'setup', reason: '“here’s the thing”' }])
    expect(lintLine('This slide shows our growth.')).toEqual([{ rule: 'slide', reason: '“this slide shows”' }])
  })
  it('matches whole words: longer words do not count', () => {
    expect(lintLine('The elevator in our dorm is broken.')).toEqual([])
    expect(lintLine('We stream live lectures.')).toEqual([])
  })
  it('lists every reason, words first', () => {
    expect(soundsWritten('We leverage AI; it’s seamless — truly.')).toBe('“leverage” · “seamless” · long dash · semicolon')
  })
  it('says nothing for an empty line', () => {
    expect(lintLine('   ')).toEqual([])
    expect(soundsWritten('')).toBeNull()
  })
})

describe('lintScript', () => {
  it('flags an opener used again, and a third line in a row starting the same way', () => {
    const hits = lintScript(['So, we started in a dorm.', 'So, it grew fast.', 'We have 4 campuses.', 'We have 9 couriers.', 'We have 2 vans.', 'Our team is three.', 'We have one ask.'].map(text => ({ text, judged: true })))
    expect(hits.map(h => h.map(x => x.reason))).toEqual([[], ['“So” again'], [], [], ['starts like the lines before'], [], []])
  })
  it('counts the speaker’s script for openers but never flags it', () => {
    const hits = lintScript([
      { text: 'So, here’s our story.', judged: false },
      { text: 'So, here’s our story; again.', judged: false },
      { text: 'So, it grew fast.', judged: true },
    ])
    expect(hits.map(h => h.map(x => x.rule))).toEqual([[], [], ['opener']])
  })
})

describe('lintAdvice', () => {
  it('gives one plain sentence for every rule, with no dash or colon in it', () => {
    expect(lintAdvice([])).toBeNull()
    const all: LintRule[] = ['word', 'setup', 'slide', 'dash', 'semicolon', 'colon', 'exclaim', 'ellipsis', 'list', 'long', 'sentences', 'opener']
    for (const rule of all) {
      const advice = lintAdvice([{ rule, reason: '' }])
      expect(advice, rule).toMatch(/^[A-Z][^—–:;!]*\.$/)
    }
  })
})
