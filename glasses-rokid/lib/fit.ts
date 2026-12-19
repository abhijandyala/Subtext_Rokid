// Fit one line of lens text into the Rokid lens width without changing what it says.
//
// Ported from the Even G2 app, glasses-app/src/lens/fit.ts (fitLine and its
// rules). What changed for Rokid:
//   - widths come from Rokid's fonts (measured in aix preview, see below), not
//     the G2 bitmap font, and the line is 456 px (480 − 2 × 12 px padding);
//   - the ellipsis is "…" (Rokid draws it; G2's font couldn't, so G2 used "...");
//   - no G2 glyph sanitising: only whitespace is tidied.
// CSS `text-overflow: ellipsis` on the page stays as a safety net in case the
// device fonts are wider than the preview's.
//
// Rules (PRD p.11/p.14, unchanged from G2): never cut a number, unit, currency,
// negation or a qualifier next to a number ("up to 30", "paid", "recurring").
// Steps, least lossy first:
//   1. abbreviate units and common words   ("per month" → "/month")
//   2. drop filler words                   ("the", "very", "just")
//   3. teammate notes: excerpt at a word boundary + "…", unless that cuts a protected word
//   4. drop unprotected words, from the segment with the most of them, from the end
//   5. cues, labels, status: drop whole unprotected segments (e.g. the topic before " · ")
//   6. last resort: protected words only, then a hard cut (flagged)

// ---- fonts and widths -------------------------------------------------------

/** Text width per line: the 480 px lens minus the page's 12 px side padding. */
export const LINE_WIDTH = 456

export interface LensFont {
  family: 'monospace' | 'sans-serif'
  px: number
  weight: 400 | 600 | 700
}

/** `line`: the steady next line (Dec 19), a readable sans-serif over up to two rows. */
/** `hero`: the big status outside a pitch and just after Start ("Ready", "Listening"). */
export type FontSet = Record<'cue' | 'label' | 'mate' | 'status' | 'statusBold' | 'line' | 'hero', LensFont>

/** The fonts the cue page uses at the normal text size (docs/rokid/aiui-notes.md, Q3 Fonts and
 *  sizes). lib/lens-settings.ts has the larger sizes. */
export const FONTS: FontSet = {
  cue: { family: 'monospace', px: 24, weight: 700 },
  label: { family: 'sans-serif', px: 13, weight: 600 },
  mate: { family: 'sans-serif', px: 15, weight: 400 },
  status: { family: 'sans-serif', px: 13, weight: 400 },
  statusBold: { family: 'sans-serif', px: 13, weight: 600 },
  line: { family: 'sans-serif', px: 22, weight: 600 },
  hero: { family: 'sans-serif', px: 44, weight: 700 },
}

// Advance widths in thousandths of an em for ASCII 32–126, measured in
// aix preview (Ink runtime 0.21.1) with canvas measureText on December 4, 2026.
// The preview's sans-serif has Helvetica/Arial metrics and no kerning (the sum
// of advances matched whole-string widths to 0.05 px).
const SANS_400 = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584]
const SANS_600 = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584]
/** Common characters outside ASCII (same measurement). */
const SANS_EXTRA: Record<string, number> = { '·': 278, '…': 1000, '‘': 222, '’': 222, '“': 333, '”': 333, '–': 556, '—': 1000, '€': 744, '£': 556 }
/** Every monospace glyph: 14.45 px at 24 px in the preview. */
const MONO_EM = 0.602
/** Anything unknown (CJK, emoji) is assumed a full em wide: errs wide, never narrow. */
const UNKNOWN_EM = 1

function advanceEm(ch: string, font: LensFont): number {
  const code = ch.charCodeAt(0)
  if (font.family === 'monospace') return code < 0x2e80 ? MONO_EM : UNKNOWN_EM
  if (code >= 32 && code <= 126) return (font.weight >= 600 ? SANS_600 : SANS_400)[code - 32] / 1000
  const extra = SANS_EXTRA[ch]
  return extra !== undefined ? extra / 1000 : UNKNOWN_EM
}

/** Width of `text` in px in the given font. */
export function measure(text: string, font: LensFont): number {
  let em = 0
  for (const ch of text) em += advanceEm(ch, font)
  return em * font.px
}

/** How many characters of `ch` fit on one line (for docs and tests). */
export function charsPerLine(font: LensFont, ch = '0', width = LINE_WIDTH): number {
  return Math.floor(width / measure(ch, font))
}

// ---- fitting ----------------------------------------------------------------

/** script (Dec 19): the wearer's own script sentence on the steady next line: cut at a word, never reworded. */
export type FitKind = 'label' | 'cue' | 'note' | 'status' | 'script'

export interface FitOptions {
  /** Text that must stay intact at the start (e.g. "Adhvik · "). */
  keepPrefix?: string
  /** Width in px; defaults to the full lens line. */
  width?: number
}

export interface FitResult {
  text: string
  width: number
  /** True when the text already fit. */
  fitted: boolean
  /** What was done to make it fit, in order (for logs and tests). */
  steps: string[]
  /** True if even protected words had to be cut (should never happen in practice). */
  lostProtected: boolean
}

/** Room for rounding and for fonts slightly wider than the preview's. */
export const SAFETY_PX = 4
const SEP = ' · '
export const ELLIPSIS = '…'

const NEGATIONS = new Set([
  'not', 'no', 'never', 'none', 'nothing', 'nobody', 'nowhere', 'neither', 'nor', 'without', 'zero',
  'cannot', 'cant', "can't", "won't", "don't", "didn't", "doesn't", "isn't", "aren't", "wasn't", "weren't",
  "hasn't", "haven't", "hadn't", "shouldn't", "couldn't", "wouldn't", "mustn't", 'unpaid', 'non',
])
/** Words that bound or qualify a number: dropping them changes the claim. */
const QUALIFIERS = new Set([
  'up', 'to', 'over', 'under', 'about', 'around', 'approx', 'approximately', 'nearly', 'almost', 'least',
  'most', 'only', 'max', 'min', 'maximum', 'minimum', 'more', 'less', 'fewer', 'than', 'per', 'each',
  'paid', 'paying', 'projected', 'forecast', 'estimated', 'expected', 'target', 'planned', 'recurring',
  'monthly', 'yearly', 'annual', 'annually', 'weekly', 'daily', 'gross', 'net', 'first', 'last', 'left',
])
/** Change what a figure means (paid vs free, projected vs actual). */
const STRONG_QUALIFIERS = new Set(['paid', 'paying', 'unpaid', 'projected', 'forecast', 'estimated', 'expected', 'target', 'recurring', 'gross', 'net'])
const FILLERS = new Set(['the', 'a', 'an', 'very', 'really', 'just', 'actually', 'basically', 'quite', 'so', 'that', 'some'])
/** Ordered: each is tried only while the text is still too long. */
const ABBREVIATIONS: Array<[RegExp, string]> = [
  [/ per month\b/gi, '/month'],
  [/ per year\b/gi, '/year'],
  [/ per week\b/gi, '/week'],
  [/ per day\b/gi, '/day'],
  [/ per hour\b/gi, '/hr'],
  [/ ?\bpercent\b/gi, '%'],
  [/(\d) thousand\b/gi, '$1k'],
  [/(\d) million\b/gi, '$1M'],
  [/(\d) billion\b/gi, '$1B'],
  [/\bminutes?\b/gi, 'min'],
  [/\bseconds?\b/gi, 'sec'],
  [/\bapproximately\b/gi, '~'],
  [/\bcustomers\b/gi, 'cust.'],
  [/\bcustomer\b/gi, 'cust.'],
  [/\brevenue\b/gi, 'rev.'],
  [/\band\b/gi, '&'],
  [/\bSPEAKER NOTES\b/g, 'NOTES'],
  [/\bPARAGRAPH\b/g, 'PARA'],
  [/\bhours\b/gi, 'hrs'],
  // No "month → mo": it would rewrite values like "$30/month".
]
const DANGLING = new Set([
  'after', 'before', 'in', 'of', 'to', 'for', 'with', 'from', 'and', '&', 'or', 'but', 'the', 'a', 'an', 'at',
  'on', 'by', 'than', 'is', 'are', 'was', 'this', 'that', 'these', 'those', 'our', 'its', 'their', 'your', 'my',
])

interface Word {
  text: string
  protected: boolean
}
type Segment = Word[]

const bare = (w: string) => w.toLowerCase().replace(/^[^a-z0-9$£¥€%~]+|[^a-z0-9%']+$/g, '')
const hasDigit = (w: string) => /\d/.test(w)
const hasCurrency = (w: string) => /[$£¥¢€]|EUR|USD|GBP|INR/.test(w)
const isDangling = (w: Word) => !w.protected && (DANGLING.has(bare(w.text)) || DANGLING.has(w.text))

function parse(text: string): Segment[] {
  return text.split(SEP).map(seg => {
    const raw = seg.split(' ').filter(Boolean)
    const words: Word[] = raw.map(t => ({ text: t, protected: false }))
    raw.forEach((t, i) => {
      const b = bare(t)
      if (hasDigit(t) || hasCurrency(t) || NEGATIONS.has(b) || b.endsWith("n't") || t.includes('%') || t === '~') {
        words[i].protected = true
        // The word after a number is its unit or noun ("48 hours", "13 customers").
        // Rokid change: not a connective ("up from 4 in the quarter" may lose "in"),
        // which G2's wider line rarely needed but Rokid's 31-character cue does.
        if (hasDigit(t) && words[i + 1] && !DANGLING.has(bare(raw[i + 1]))) words[i + 1].protected = true
        // Bounds and qualifiers right before a number ("up to 30", "paid 13").
        for (let k = i - 1; k >= Math.max(0, i - 2) && QUALIFIERS.has(bare(raw[k])); k--) words[k].protected = true
      }
    })
    // "paid", "projected", "recurring" matter only when the segment states a figure.
    if (raw.some(t => hasDigit(t) || hasCurrency(t))) {
      raw.forEach((t, i) => {
        if (STRONG_QUALIFIERS.has(bare(t))) words[i].protected = true
      })
    }
    return words
  })
}

const render = (segs: Segment[]) =>
  segs
    .map(s => s.map(w => w.text).join(' '))
    .filter(Boolean)
    .join(SEP)

/** After words were cut from the end, don't leave "…quarter after". */
function trimDangling(segs: Segment[]) {
  for (const seg of segs) {
    while (seg.length > 1 && isDangling(seg[seg.length - 1])) seg.pop()
    const last = seg[seg.length - 1]
    if (last && !last.protected) last.text = last.text.replace(/[,;:]+$/, '')
  }
}

/** Tidy whitespace: a lens line is one line. */
export function tidy(input: string): string {
  return input.replace(/\s+/g, ' ').trim()
}

export function fitLine(input: string, kind: FitKind, font: LensFont, opts: FitOptions = {}): FitResult {
  const clean = tidy(input)
  const limit = (opts.width ?? LINE_WIDTH) - SAFETY_PX
  const steps: string[] = []
  const size = (t: string) => measure(t, font)
  const done = (text: string, lostProtected = false): FitResult => ({ text, width: size(text), fitted: steps.length === 0, steps, lostProtected })

  if (size(clean) <= limit) return done(clean)

  // The wearer's own script sentence: their words in their order, cut at a word with "…". No
  // abbreviations or dropped words, which would reword it.
  if (kind === 'script') {
    const excerpt = excerptAtWord(clean, limit, size)
    if (excerpt) {
      steps.push('excerpt')
      return done(excerpt)
    }
  }

  // A kept prefix ("Adhvik · ") is not shortened, unless it alone would take
  // more than 40 % of the line (a very long sender name): then it is cut.
  let prefix = opts.keepPrefix ? tidy(opts.keepPrefix) + ' ' : ''
  let body = prefix && clean.startsWith(prefix.trimEnd()) ? clean.slice(prefix.trimEnd().length).trimStart() : clean
  if (prefix && size(prefix) > limit * 0.4) {
    const sep = prefix.trimEnd().endsWith('·') ? SEP : ' '
    let name = prefix.trimEnd().replace(/ ·$/, '')
    while (name.length > 1 && size(name + '.' + sep) > limit * 0.4) name = name.slice(0, -1)
    prefix = name + '.' + sep
    steps.push('shorten-prefix')
  }
  const room = limit - size(prefix)
  const fits = (t: string) => size(t) <= room

  // 1. abbreviations
  for (const [re, rep] of ABBREVIATIONS) {
    if (fits(body)) break
    const next = body.replace(re, rep)
    if (next !== body) {
      body = next
      steps.push(`abbreviate:${rep}`)
    }
  }
  if (fits(body)) return done(prefix + body)

  const segs = parse(body)

  // 2. filler words (never the only word of a segment)
  for (const seg of segs) {
    for (let i = seg.length - 1; i >= 0 && !fits(render(segs)); i--) {
      if (seg.length > 1 && !seg[i].protected && FILLERS.has(bare(seg[i].text))) {
        seg.splice(i, 1)
        steps.push('drop-filler')
      }
    }
  }
  if (fits(render(segs))) return done(prefix + render(segs))

  // 3. teammate notes: a plain excerpt reads best, if it keeps every protected word.
  if (kind === 'note') {
    const excerpt = excerptAtWord(render(segs), room, size)
    if (excerpt) {
      const kept = excerpt.slice(0, -ELLIPSIS.length)
      const lost = segs.flat().filter(w => w.protected && !kept.includes(w.text))
      if (lost.length === 0) {
        steps.push('excerpt')
        return done(prefix + excerpt)
      }
      steps.push('excerpt-would-cut-protected')
    }
  }

  // 4. drop unprotected words from the end of the segment with the most of them
  const unprotectedCount = (s: Segment) => s.filter(w => !w.protected).length
  const ellipsize = kind === 'note'
  for (;;) {
    if (!ellipsize && steps.includes('drop-word')) trimDangling(segs)
    const candidate = ellipsize ? render(segs) + ELLIPSIS : render(segs)
    if (fits(candidate)) return done(prefix + candidate)
    const seg = [...segs].filter(s => s.length > 1 && unprotectedCount(s) > 0).sort((a, b) => unprotectedCount(b) - unprotectedCount(a))[0]
    if (!seg) break
    const i = seg.map(w => w.protected).lastIndexOf(false)
    seg.splice(i, 1)
    steps.push('drop-word')
  }

  // 5. drop whole segments that hold nothing protected (cues, labels, status)
  while (segs.length > 1 && !fits(render(segs))) {
    const i = segs.findIndex(s => s.every(w => !w.protected))
    if (i < 0) break
    segs.splice(i, 1)
    steps.push('drop-segment')
  }
  if (fits(render(segs))) return done(prefix + render(segs))

  // 6. last resort: protected words only, then whole protected words as far as
  //    they go (never "48 ho…"), then a hard cut. Flagged as lossy.
  const onlyProtected = segs.map(s => s.filter(w => w.protected)).filter(s => s.length)
  if (onlyProtected.length && fits(render(onlyProtected))) {
    steps.push('protected-only')
    return done(prefix + render(onlyProtected))
  }
  steps.push('protected-partial')
  const kept: string[] = []
  for (const t of onlyProtected.flat().map(w => w.text)) {
    if (!fits([...kept, t].join(' ') + ELLIPSIS)) break
    kept.push(t)
  }
  if (kept.length) return done(prefix + kept.join(' ') + ELLIPSIS, true)
  steps.push('hard-cut')
  let cut = render(segs)
  while (cut.length > 1 && !fits(cut + ELLIPSIS)) cut = cut.slice(0, -1)
  return done(prefix + cut.trimEnd() + ELLIPSIS, true)
}

/** The steady next line over at most `rows` rows: whole words, the wearer's words in their
 *  order. Words that don't fit end the last row with "…", cut at a word. Never reworded. */
export function wrapRows(input: string, font: LensFont, rows = 2, width = LINE_WIDTH): string[] {
  const limit = width - SAFETY_PX
  const size = (t: string) => measure(t, font)
  const words = tidy(input).split(' ').filter(Boolean)
  const out: string[] = []
  let i = 0
  while (i < words.length && out.length < rows) {
    let row = words[i]
    i++
    // A single word wider than the line: cut it, it is all we can do.
    if (size(row) > limit) {
      while (row.length > 1 && size(row + ELLIPSIS) > limit) row = row.slice(0, -1)
      out.push(row + ELLIPSIS)
      return out
    }
    while (i < words.length && size(`${row} ${words[i]}`) <= limit) row = `${row} ${words[i++]}`
    out.push(row)
  }
  if (i < words.length && out.length) {
    // More words than rows. Earlier rows don't end on a small word (it moves down), and the last
    // row ends with "…" after a real word: "… pricing…", never "… pricing on…".
    const weak = (w: string) => ROW_END_WEAK.has(w.toLowerCase().replace(/[^a-z']/g, ''))
    // Reflow: a word moved down from one row starts the next, so no word is lost between rows.
    let used = 0
    for (let r = 0; r < out.length - 1; r++) {
      const ws = [words[used]]
      while (used + ws.length < words.length && size([...ws, words[used + ws.length]].join(' ')) <= limit) ws.push(words[used + ws.length])
      while (ws.length > 2 && weak(ws[ws.length - 1])) ws.pop()
      out[r] = ws.join(' ')
      used += ws.length
    }
    const rest = words.slice(used)
    let cut: string | null = null
    for (let n = rest.length - 1; n >= 1 && cut === null; n--) {
      const ws = rest.slice(0, n)
      while (ws.length > 1 && weak(ws[ws.length - 1])) ws.pop()
      const candidate = ws.join(' ').replace(/[ ·,;:]+$/, '') + ELLIPSIS
      if (size(candidate) <= limit) cut = candidate
    }
    out[out.length - 1] = cut ?? out[out.length - 1]
    return out
  }
  return out.length === 2 ? balanceTwo(words, limit, size) ?? out : out
}

/** Small words a row shouldn't end on: "… place when a / question …" reads as broken. */
const ROW_END_WEAK = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'that', 'our', 'we', 'is', 'are', 'it', 'as', 'so', 'than', 'then', 'when', 'about', 'your', 'their', 'this', 'into'])

/** Two rows that both fit, as even as can be, never with a row ending on a small word or one word left
 *  alone below. Null if no break fits. */
function balanceTwo(words: string[], limit: number, size: (t: string) => number): string[] | null {
  let best: { rows: string[]; score: number } | null = null
  for (let k = 1; k < words.length; k++) {
    const a = words.slice(0, k).join(' ')
    const b = words.slice(k).join(' ')
    const wa = size(a)
    const wb = size(b)
    if (wa > limit || wb > limit) continue
    const end = words[k - 1].toLowerCase().replace(/[^a-z']/g, '')
    let score = Math.abs(wa - wb)
    if (ROW_END_WEAK.has(end)) score += limit
    if (words.length - k === 1) score += limit
    // The first row a little longer reads better than the second.
    if (wb > wa) score += (wb - wa) * 0.5
    if (!best || score < best.score) best = { rows: [a, b], score }
  }
  return best ? best.rows : null
}

/** Longest word-boundary prefix of `text` that fits with "…" appended. */
function excerptAtWord(text: string, room: number, size: (t: string) => number): string | null {
  const words = text.split(' ')
  for (let n = words.length - 1; n >= 1; n--) {
    const candidate = words.slice(0, n).join(' ').replace(/[ ·,;:]+$/, '') + ELLIPSIS
    if (size(candidate) <= room) return candidate
  }
  return null
}
