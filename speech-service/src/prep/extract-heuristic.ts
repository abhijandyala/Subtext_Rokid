// Deterministic extraction. Always available (no network), and the fallback
// whenever the model extractor is off, slow or returns unsupported claims.
import type { SourceUpsert } from '../contract'
import { extractQuantities, formatQuantity, impliedKeywords, keywords, STOP, titleCase } from '../text/normalize'
import type { RawDetail, RawPoint } from './model'

const PREP = new Set('within at in for by of to with from after before per on into over under across via'.split(' '))
const QUALIFIERS: Array<[RegExp, RawDetail['qualifier']]> = [
  [/\b(projected|projection|forecast|expected|expect|next year|by 20\d\d|will)\b/i, 'projected'],
  [/\b(target|goal|aim|plan to|aiming)\b/i, 'target'],
]

/** `from`: the heading was written as "Heading: text" (colon) or is the unit's first line (line). */
export function splitHeading(text: string): { title?: string; body: string; from?: 'colon' | 'line' } {
  const m = /^\s*([A-Z][^:\n.]{1,48}):\s*([\s\S]+)$/.exec(text)
  if (m && m[1].split(/\s+/).length <= 6) return { title: m[1].trim(), body: m[2].trim(), from: 'colon' }
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean)
  if (lines.length > 1 && lines[0].length <= 48 && !/[.!?]$/.test(lines[0])) return { title: lines[0], body: lines.slice(1).join('\n'), from: 'line' }
  return { body: text.trim() }
}

/** A unit headed like this is for the speaker, not the audience: no points from it. */
const NOT_FOR_SAYING = /^(notes?|to ?do|reminder|stage( directions?)?)$/i
const URL_ONLY = /^(https?:\/\/\S+|www\.\S+|[\w-]+(\.[\w-]+)+(\/\S*)?)$/i
const NUMBERS_ONLY = /^[\d\s.,:;%$€£+\-–—·×/()#]*$/
/** One money or percent figure alone on a line ("$30", "30%") is a stat tile's value, not an axis. */
const loneFigure = (line: string) => /[%$€£]/.test(line) && (line.match(/\d+(?:[.,]\d+)*/g) ?? []).length === 1
/** A line that is only a URL, or only numbers (a footer, a chart axis): nothing to say. */
const junk = (line: string) => URL_ONLY.test(line.trim()) || (NUMBERS_ONLY.test(line.trim()) && !loneFigure(line))
/** Most points one slide makes; a busy slide's sentences are merged into this many. */
const MAX_PER_SLIDE = 3

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+|;\s*|\s+[•·▪-]\s+|^\s*[•·▪-]\s+/m)
    .map(s => s.replace(/^[\s•·▪-]+/, '').trim())
    .filter(s => s.length > 1)
}

const BREAK = new Set([...PREP, 'during', 'when', 'while', 'because', 'and', 'that', 'which', 'so', 'but', 'if'])
const LABEL_TRIM = new Set(['the', 'a', 'an', 'our', 'we', 'my', 'their', 'its', 'is', 'are', 'was', 'were', 'have', 'has', 'now', 'also', 'this', 'these', 'it', 'there'])
const NUMBER_WORD = /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|hundred|thousand|million)$/

/** Up to 4 words, preferring the words before the first value ("First customer"). */
export function makeLabel(sentence: string, fallback?: string): string {
  const words = sentence.replace(/[.!?:]+$/, '').split(/\s+/).map(w => w.replace(/[,;:.]$/, ''))
  const bare = (w: string) => w.toLowerCase().replace(/[^a-z$0-9']/g, '')
  const isValue = (w: string) => /^[$\d]/.test(bare(w)) || NUMBER_WORD.test(bare(w))
  const run = (from: number) => {
    const out: string[] = []
    for (let i = from; i < words.length; i++) {
      const lw = bare(words[i])
      if (isValue(words[i]) || (BREAK.has(lw) && out.length > 0)) break
      out.push(words[i])
    }
    while (out.length && LABEL_TRIM.has(bare(out[0]))) out.shift()
    const four = out.slice(0, 4)
    while (four.length && (LABEL_TRIM.has(bare(four[four.length - 1])) || STOP.has(bare(four[four.length - 1])))) four.pop()
    return four
  }
  let label = run(0)
  if (label.length === 0) {
    // "We now have 30 paying customers" → the words after the value
    const v = words.findIndex(isValue)
    if (v >= 0) label = run(v + 1).slice(0, 3)
  }
  const text = label.join(' ') || fallback || words.slice(0, 3).join(' ')
  return titleCase(text)
}

export function qualifierOf(sentence: string): RawDetail['qualifier'] {
  for (const [re, q] of QUALIFIERS) if (re.test(sentence)) return q
  return 'actual'
}

export function extractSourceHeuristic(source: SourceUpsert): RawPoint[] {
  const out: RawPoint[] = []
  for (const unit of source.units) {
    if (!unit.readable || !unit.text.trim()) continue
    if (unit.text.trim().startsWith('[')) continue // [stage direction]
    const head = splitHeading(unit.text)
    if (head.title && NOT_FOR_SAYING.test(head.title)) continue
    let { title, body } = head
    // A slide's first line is its title only when it reads like one (2–6 words), not a stat or a name.
    if (unit.kind === 'slide' && title && head.from === 'line') {
      const n = title.split(/\s+/).length
      if (n < 2 || n > 6) {
        title = undefined
        body = unit.text.trim()
      }
    }
    const slideNo = /(\d+)\s*$/.exec(unit.ref)?.[1]
    const sectionTitle = title ?? (unit.kind === 'slide' && slideNo ? `Slide ${slideNo}` : undefined)
    const lines = body.split('\n').filter(l => !junk(l)).join('\n')
    const sentences = splitSentences(lines).filter(x => !junk(x))
    const points: RawPoint[] = []
    for (const sentence of sentences.length ? sentences : lines.trim() ? [lines.trim()] : []) {
      const quantities = extractQuantities(sentence).filter(q => !q.negated)
      const kw = keywords(sentence)
      const titleKw = title ? keywords(title) : []
      if (kw.length === 0 && quantities.length === 0) continue
      const label = makeLabel(sentence, title)
      const subject = [...titleKw, ...kw].slice(0, 4).join(' ')
      const details: RawDetail[] = quantities.map(q => ({
        text: formatQuantity(q),
        quantity: q,
        subject,
        qualifier: qualifierOf(sentence),
        excerpt: sentence,
      }))
      points.push({
        source_id: source.source_id,
        revision: source.revision,
        unit_ref: unit.ref,
        unit_kind: unit.kind,
        section_title: sectionTitle,
        label,
        summary: sentence.replace(/\s+/g, ' ').slice(0, 160),
        excerpt: sentence,
        details,
        keywords: [...new Set([...titleKw, ...kw, ...quantities.flatMap(impliedKeywords)])],
        priority: quantities.length > 0 ? 3 : 2,
      })
    }
    out.push(...(unit.kind === 'slide' ? mergeInto(points, MAX_PER_SLIDE) : points))
  }
  return out
}

/** Consecutive points merged into at most `max`: the first one's label, the sentences joined. */
function mergeInto(points: RawPoint[], max: number): RawPoint[] {
  if (points.length <= max) return points
  const out: RawPoint[] = []
  for (let g = 0; g < max; g++) {
    const part = points.slice(Math.floor((g * points.length) / max), Math.floor(((g + 1) * points.length) / max))
    const [first] = part
    const text = part.map(p => p.excerpt.replace(/\s+/g, ' ').trim()).join(' ')
    out.push({
      ...first,
      summary: text.length <= 240 ? text : `${text.slice(0, 240).replace(/\s+\S*$/, '')}…`,
      excerpt: text,
      details: part.flatMap(p => p.details),
      keywords: [...new Set(part.flatMap(p => p.keywords))],
      priority: Math.max(...part.map(p => p.priority)),
    })
  }
  return out
}
