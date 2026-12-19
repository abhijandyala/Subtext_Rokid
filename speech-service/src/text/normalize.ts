// Text normalization shared by prep and live matching.
// Everything here is deterministic: exact values, units and negation are
// decided in code, never by a model (PRD p.22).

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, dozen: 12,
}
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, million: 1e6, billion: 1e9 }

const isNumWord = (w: string) => w in UNITS || w in TENS || w in SCALES

/** "forty-eight hours" → "48 hours", "two days" → "2 days", "one hundred and five" → "105". */
export function wordsToDigits(text: string): string {
  const s = text.replace(
    /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-(one|two|three|four|five|six|seven|eight|nine)\b/gi,
    '$1 $2',
  )
  const tokens = s.split(/(\s+)/)
  const out: string[] = []
  let i = 0
  while (i < tokens.length) {
    const m = /^([A-Za-z]+)([^A-Za-z]*)$/.exec(tokens[i])
    if (!m || !isNumWord(m[1].toLowerCase()) || m[1].toLowerCase() in SCALES) {
      out.push(tokens[i])
      i += 1
      continue
    }
    let total = 0
    let current = 0
    let tail = ''
    let j = i
    let last = i
    while (j < tokens.length) {
      const t = tokens[j]
      if (/^\s+$/.test(t)) {
        j += 1
        continue
      }
      const mm = /^([A-Za-z]+)([^A-Za-z]*)$/.exec(t)
      if (!mm) break
      const w = mm[1].toLowerCase()
      if (w === 'and' && current > 0) {
        // "one hundred and five": only if a number word follows
        const next = tokens.slice(j + 1).find(x => !/^\s+$/.test(x))
        const nm = next ? /^([A-Za-z]+)/.exec(next) : null
        if (nm && isNumWord(nm[1].toLowerCase())) {
          j += 1
          continue
        }
        break
      }
      if (!isNumWord(w)) break
      if (w in UNITS) current += UNITS[w]
      else if (w in TENS) current += TENS[w]
      else if (w === 'hundred') current = (current || 1) * 100
      else {
        total += (current || 1) * SCALES[w]
        current = 0
      }
      tail = mm[2]
      last = j
      j += 1
      if (tail) break
    }
    out.push(String(total + current) + tail)
    i = last + 1
  }
  return out.join('')
}

// ---------------------------------------------------------------------------
// Quantities
// ---------------------------------------------------------------------------

export type QuantityKind = 'money' | 'duration' | 'percent' | 'count' | 'number' | 'time'

export interface Quantity {
  kind: QuantityKind
  /** money: dollars · duration: hours · percent: percent · count/number: as written ·
   *  time: time of day in hours on a 24-hour clock (8 pm = 20, 8:30 am = 8.5) */
  value: number
  /** Rate period: month, year, week, day, hour, seat, user */
  per?: string
  /** For counts: singular stem of the noun ("customer") */
  noun?: string
  /** Original unit word for durations, to display as written ("hours"); "am" or "pm" for a time */
  unit?: string
  bound?: 'up_to' | 'over' | 'about'
  negated: boolean
  raw: string
  index: number
}

const DURATION_HOURS: Record<string, number> = {
  second: 1 / 3600, sec: 1 / 3600, minute: 1 / 60, min: 1 / 60, hour: 1, hr: 1,
  day: 24, week: 168, month: 730, year: 8760, yr: 8760,
}
const SCALE_SUFFIX: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 }
const PERIOD: Record<string, string> = {
  month: 'month', mo: 'month', year: 'year', yr: 'year', week: 'week', day: 'day', hour: 'hour',
  seat: 'seat', user: 'user', monthly: 'month', annually: 'year', yearly: 'year', weekly: 'week', daily: 'day',
}

const num = (s: string) => Number(s.replace(/,/g, ''))

function readPer(after: string): string | undefined {
  const m =
    /^\s*(?:\/|per\b|a\b|an\b|each\b|every\b)\s*(month|mo|year|yr|week|day|hour|seat|user)s?\b/i.exec(after) ??
    /^\s*(monthly|annually|yearly|weekly|daily)\b/i.exec(after)
  return m ? PERIOD[m[1].toLowerCase()] : undefined
}

function readBound(before: string): Quantity['bound'] {
  const b = before.toLowerCase().slice(-24)
  if (/(up to|at most|no more than|max(imum)?( of)?)\s*\$?$/.test(b)) return 'up_to'
  if (/(over|more than|at least|above)\s*\$?$/.test(b)) return 'over'
  if (/(about|around|roughly|approximately|almost|nearly|~)\s*\$?$/.test(b)) return 'about'
  return undefined
}

const NEGATION = /\b(not|never|no|none|nobody|neither|nor)\b|n't\b/i

/** Negation inside the same clause, before the quantity ("It did not take 48 hours"). */
function readNegated(text: string, index: number): boolean {
  const before = text.slice(0, index)
  const cut = Math.max(before.lastIndexOf('.'), before.lastIndexOf(';'), before.lastIndexOf(','), before.lastIndexOf('!'), before.lastIndexOf('?'), before.toLowerCase().lastIndexOf(' but '))
  const clause = before.slice(cut + 1)
  // "no more than" is a bound, not a negation
  return NEGATION.test(clause.replace(/\bno more than\b|\bno less than\b/gi, ''))
}

/** A number right after one of these words names a place in the talk or its material, not a quantity. */
const REFERENCE_BEFORE = /(?:\b(?:slides?|pages?|steps?|parts?|chapters?|sections?|lines?|items?|questions?|options?|rows?|tables?|figures?|versions?|phases?|stages?|levels?|number|no\.)|#)\s*$/i

export function extractQuantities(input: string): Quantity[] {
  const text = wordsToDigits(input)
  const taken: Array<[number, number]> = []
  const free = (a: number, b: number) => taken.every(([x, y]) => b <= x || a >= y)
  const out: Quantity[] = []
  const push = (q: Omit<Quantity, 'negated' | 'bound'>, end: number) => {
    taken.push([q.index, end])
    out.push({ ...q, bound: readBound(text.slice(0, q.index)), negated: readNegated(text, q.index) })
  }

  // Money: $30, $1.2M, 30 dollars, 30k USD
  const moneyRes = [
    /(?:\$|\busd\s?)\s?(\d[\d,]*(?:\.\d+)?)\s*(k|mm|m|bn|b|million|thousand|billion)?\b/gi,
    /(\d[\d,]*(?:\.\d+)?)\s*(k|mm|m|bn|b|million|thousand|billion)?\s*(?:dollars?|bucks|usd)\b/gi,
  ]
  for (const re of moneyRes) {
    for (const m of text.matchAll(re)) {
      const start = m.index!
      const end = start + m[0].length
      if (!free(start, end)) continue
      const scale = m[2] ? SCALE_SUFFIX[m[2].toLowerCase()] : 1
      const per = readPer(text.slice(end))
      push({ kind: 'money', value: num(m[1]) * scale, per, raw: m[0].trim(), index: start }, end)
    }
  }
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|percent\b|per cent\b)/gi)) {
    const start = m.index!
    const end = start + m[0].length
    if (!free(start, end)) continue
    push({ kind: 'percent', value: num(m[1]), raw: m[0].trim(), index: start }, end)
  }
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|yrs?)\b/gi)) {
    const start = m.index!
    const end = start + m[0].length
    if (!free(start, end)) continue
    const unit = m[2].toLowerCase().replace(/s$/, '')
    push({ kind: 'duration', value: num(m[1]) * DURATION_HOURS[unit], unit: m[2].toLowerCase(), raw: m[0].trim(), index: start }, end)
  }
  // A time of day: "8 pm", "5:30 p.m.". Its own kind, so a bare "8" is never called wrong against "8 pm",
  // and 8 am and 8 pm differ (24-hour value). Before counts, which once read "8 pm" as eight "pms".
  for (const m of text.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?![a-z])/gi)) {
    const start = m.index!
    const end = start + m[0].length
    const h = Number(m[1])
    if (!free(start, end) || h < 1 || h > 12) continue
    const pm = m[3].toLowerCase() === 'p'
    const hour = (h % 12) + (pm ? 12 : 0) + (m[2] ? Number(m[2]) / 60 : 0)
    push({ kind: 'time', value: hour, unit: pm ? 'pm' : 'am', raw: m[0].trim(), index: start }, end)
  }
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)(k\b|\s+(?:thousand|million|billion|bn)\b)?(?:\s+([A-Za-z][A-Za-z-]+))?(?:\s+([A-Za-z][A-Za-z-]+))?(?:\s+([A-Za-z][A-Za-z-]+))?/gi)) {
    const start = m.index!
    const numEnd = start + m[1].length
    if (!free(start, numEnd)) continue
    if (/[\d$]/.test(text[start - 1] ?? '')) continue
    // "slide two", "page 3", "step 4": a reference, not an amount ("slide two" once covered "two introductions").
    if (REFERENCE_BEFORE.test(text.slice(Math.max(0, start - 16), start))) continue
    // "19 million students", "30k users": the scale multiplies, and the noun comes after it. A "k" must
    // touch the number ("5 K-12 schools" is five schools).
    const scaleWord = m[2]?.trim()
    const scale = scaleWord ? SCALE_SUFFIX[scaleWord.toLowerCase()] : 1
    const afterScale = numEnd + (m[2]?.length ?? 0)
    const per = readPer(text.slice(afterScale))
    // The noun: the first known countable noun within three words ("30 paying customers", "19 million US
    // college students"); otherwise the second word, or the first (as before).
    const words: string[] = []
    for (const w of [m[3], m[4], m[5]]) {
      if (!w) break
      const lw = w.toLowerCase()
      if (STOP.has(lw) || lw === 'per') break
      words.push(w)
    }
    const stems = words.map(stem)
    const at = stems.findIndex(x => COUNTABLE.has(x))
    const pick = at >= 0 ? at : Math.min(words.length, 2) - 1
    const noun = pick >= 0 ? stems[pick] : undefined
    const kind: QuantityKind = noun && !per ? 'count' : 'number'
    // As written: the number and the two words after it ("30 per year"), or three when the noun is the third.
    const k = scaleWord?.toLowerCase() === 'k'
    const raw = [m[1] + (k ? scaleWord : ''), k ? '' : scaleWord, ...[m[3], m[4], m[5]].slice(0, Math.max(2, pick + 1))].filter(Boolean).join(' ')
    push({ kind, value: num(m[1]) * scale, per, noun: kind === 'count' ? noun : undefined, raw, index: start }, numEnd)
  }
  return out.sort((a, b) => a.index - b.index)
}

const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 0.01)

/** Same amount, same unit family, no conflicting rate. A bare number never
 *  satisfies a duration ("forty-eight" alone omits the unit). */
export function quantitiesEquivalent(spoken: Quantity, fact: Quantity): boolean {
  if (!kindsComparable(spoken, fact)) return false
  if (spoken.per && fact.per && spoken.per !== fact.per) return false
  // Years are exact: 2024 isn't "about" 2025 (Dec 19).
  const yearish = (v: number) => Number.isInteger(v) && v >= 1900 && v <= 2100
  if (yearish(spoken.value) && yearish(fact.value)) return spoken.value === fact.value
  return close(spoken.value, fact.value)
}

export function kindsComparable(a: Quantity, b: Quantity): boolean {
  if (a.kind === b.kind) {
    if (a.kind === 'count' && a.noun && b.noun && a.noun !== b.noun) return false
    return true
  }
  const loose = (k: QuantityKind) => k === 'money' || k === 'count' || k === 'number'
  if (a.kind === 'number' && loose(b.kind)) return true
  if (b.kind === 'number' && loose(a.kind)) return true
  return false
}

/** Same measure, different value or rate: "48 days" vs "48 hours", "$30/year" vs "$30/month". */
export function quantitiesContradict(spoken: Quantity, fact: Quantity): boolean {
  if (!kindsComparable(spoken, fact)) return false
  if (spoken.kind === 'number' && fact.kind !== 'number' && !spoken.per) return false // too vague to call
  return !quantitiesEquivalent(spoken, fact)
}

const fmtNum = (v: number) => {
  if (v >= 1e9 && v % 1e8 === 0) return `${v / 1e9}B`
  if (v >= 1e6 && v % 1e5 === 0) return `${v / 1e6}M`
  if (v >= 1e4 && v % 1e3 === 0) return `${v / 1e3}k`
  return Number.isInteger(v) ? v.toLocaleString('en-US') : String(Math.round(v * 100) / 100)
}

const BOUND_TEXT: Record<NonNullable<Quantity['bound']>, string> = { up_to: 'up to ', over: 'over ', about: '~' }

/** Short lens text that keeps the number, unit, rate and bound. */
export function formatQuantity(q: Quantity): string {
  const b = q.bound ? BOUND_TEXT[q.bound] : ''
  const per = q.per ? `/${q.per}` : ''
  switch (q.kind) {
    case 'money':
      return `${b}$${fmtNum(q.value)}${per}`
    case 'percent':
      return `${b}${fmtNum(q.value)}%`
    case 'duration': {
      const unitHours = DURATION_HOURS[(q.unit ?? 'hour').replace(/s$/, '')] ?? 1
      const n = q.value / unitHours
      const unit = q.unit ?? 'hours'
      return `${b}${fmtNum(n)} ${n === 1 ? unit.replace(/s$/, '') : unit.endsWith('s') ? unit : `${unit}s`}`
    }
    case 'count':
      return `${b}${fmtNum(q.value)} ${q.value === 1 ? q.noun : plural(q.noun ?? '')}`.trim()
    case 'time': {
      const h = Math.floor(q.value) % 12 || 12
      const min = Math.round((q.value % 1) * 60)
      return `${b}${h}${min ? `:${String(min).padStart(2, '0')}` : ''} ${q.unit ?? (q.value >= 12 ? 'pm' : 'am')}`
    }
    default:
      return `${b}${fmtNum(q.value)}${per}`
  }
}

const plural = (w: string) => (/(s|x|ch|sh)$/.test(w) ? `${w}es` : /[^aeiou]y$/.test(w) ? `${w.slice(0, -1)}ies` : `${w}s`)

// ---------------------------------------------------------------------------
// Keywords
// ---------------------------------------------------------------------------

export const STOP = new Set(
  `a about above after again against all also am an and any anyone anything are aren't around as at be because been before
being below between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down during each
few for from further get got had hadn't has hasn't have haven't having he her here hers herself him himself his how i if in
into is isn't it it's its itself just let's like me more most much must my myself no nor not now of off on once only or other
our ours ourselves out over own really right same she should so some such than that that's the their theirs them themselves
then there these they this those through to too under until up very was wasn't we we're well were weren't what what's when
where which while who whom why will with within won't would you your yours yourself um uh okay ok yeah yes so actually
basically thing things going gonna want lot kind sort maybe pretty quite every per one two three four five six seven eight nine ten
second seconds minute minutes hour hours day days week weeks month months year years today time
mention say tell remember bring forget talk point make sure also next`.split(/\s+/),
)

const SYN: Record<string, string> = {
  client: 'customer', user: 'customer', buyer: 'customer', subscriber: 'customer',
  paying: 'pay', paid: 'pay', pays: 'pay', payer: 'pay', payment: 'pay',
  charge: 'price', charged: 'price', pricing: 'price', priced: 'price', cost: 'price', fee: 'price', subscription: 'price',
  sales: 'revenue', income: 'revenue', arr: 'revenue', mrr: 'revenue', earning: 'revenue',
  signed: 'sign', signup: 'sign', onboard: 'sign', onboarded: 'sign',
  intro: 'introduction', introduce: 'introduction', intros: 'introduction',
  works: 'work', working: 'work', workflow: 'work',
  problems: 'problem', issue: 'problem', pain: 'problem',
  funding: 'raise', raising: 'raise', investment: 'raise',
}

const COUNTABLE = new Set(['customer', 'clinic', 'school', 'team', 'school', 'store', 'partner', 'employee', 'student', 'download', 'install', 'pilot', 'hospital', 'company', 'deal', 'order', 'member'])

const undouble = (w: string) => (/([bdgmnprt])\1$/.test(w) ? w.slice(0, -1) : w)

export function stem(word: string): string {
  let w = word.toLowerCase().replace(/'s$/, '').replace(/[^a-z0-9]/g, '')
  if (SYN[w]) return SYN[w]
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`
  else if (w.length > 4 && /(sses|xes|ches|shes)$/.test(w)) w = w.slice(0, -2)
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1)
  else if (w.length > 5 && w.endsWith('ing')) w = undouble(w.slice(0, -3))
  else if (w.length > 4 && w.endsWith('ed')) w = undouble(w.slice(0, -2))
  return SYN[w] ?? w
}

/** Content-word stems, in order, deduplicated. */
export function keywords(text: string): string[] {
  const seen = new Set<string>()
  for (const raw of text.toLowerCase().match(/[a-z][a-z']+/g) ?? []) {
    if (STOP.has(raw) || raw.length < 3 || isNumWord(raw)) continue
    const s = stem(raw)
    if (s.length < 3 || STOP.has(s)) continue
    seen.add(s)
  }
  return [...seen]
}

/** Topic words implied by a value: a price is about paying even if the slide never says "pay". */
export function impliedKeywords(q: Quantity): string[] {
  if (q.kind === 'money') return ['pay', 'price', 'revenue']
  if (q.kind === 'count' && q.noun) return [q.noun]
  return []
}

export function overlap(a: Iterable<string>, b: Iterable<string>): number {
  const sb = new Set(b)
  let n = 0
  for (const x of new Set(a)) if (sb.has(x)) n += 1
  return n
}

export function jaccard(a: string[], b: string[]): number {
  const union = new Set([...a, ...b]).size
  return union === 0 ? 0 : overlap(a, b) / union
}

// ---------------------------------------------------------------------------
// Utterance shape
// ---------------------------------------------------------------------------

/** Sounds Deepgram writes when filler_words is on. "uh-huh" and "mm-hmm" are replies, so they stay. */
const FILLER_SOUNDS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'er', 'erm', 'hmm', 'mm', 'mhm', 'ah'])

/**
 * The words without "um" and "uh", for matching. "…customer in, um." must still end on "in"
 * (a finish cue) and "is anyone paying, uh?" must still be a question, so a filler's end
 * punctuation moves to the word before it.
 */
export function stripFillers(text: string): string {
  const out: string[] = []
  for (const tok of text.split(/\s+/)) {
    if (!tok) continue
    if (!FILLER_SOUNDS.has(tok.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, ''))) {
      out.push(tok)
      continue
    }
    const end = /[.?!…]+$/.exec(tok)?.[0]
    if (end && out.length && !/[.?!…]$/.test(out[out.length - 1])) out[out.length - 1] = out[out.length - 1].replace(/[,;:]+$/, '') + end
  }
  return out.join(' ')
}

export function isQuestion(text: string): boolean {
  return /\?\s*$/.test(text.trim())
}

/** Explicit deferral: the question stays open ("I'll come back to that"). */
export function isDeferral(text: string): boolean {
  return /\b(come back to|get (back )?to (that|it|this)|i'll cover|we'll cover|cover (that|it|this) (later|soon|shortly|in a)|hold (that|the) thought|park (that|it)|come to that|in a (minute|moment|second|bit)|later on|bear with me)\b/i.test(text)
}

/** Value-seeking question ("What was the profit margin?") vs a yes/no or open question. */
export function asksForValue(text: string): boolean {
  return /^\s*(what('s| is| was| are| were)?|how (much|many|big|fast|long|often)|which)\b/i.test(text) || /\b(figure|number|rate|margin|percent|percentage|cost|price|revenue|how much|how many)\b/i.test(text)
}

const DANGLING = new Set(
  'in at for of to about by is was were are the a an and with from within our my their than around roughly like into on after before over under per as because so'.split(' '),
)

/** A sentence that stops mid-thought ("Our first customer signed up in…"). */
export function isUnfinished(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  if (/[.!?]$/.test(t) && !/\.\.\.$|…$/.test(t)) {
    // Smart-format often adds a period at a pause; still unfinished if it ends on a dangling word
    const last = t.replace(/[.!?…]+$/, '').split(/\s+/).pop()?.toLowerCase() ?? ''
    return DANGLING.has(last)
  }
  const last = t.replace(/[…]+$/, '').split(/\s+/).pop()?.toLowerCase().replace(/[^a-z']/g, '') ?? ''
  return DANGLING.has(last) || /(\.\.\.|…)$/.test(t)
}

export function titleCase(word: string): string {
  return word ? word[0].toUpperCase() + word.slice(1) : word
}

/** One line: deck titles often carry line breaks ("WHEN YOU LOSE\nYOUR PLACE"), and the lens shows them as
 *  breaks, wasting a line. Any run of whitespace becomes one space. */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

export const slug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x'
