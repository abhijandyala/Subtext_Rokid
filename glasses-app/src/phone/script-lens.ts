// The steady next line as the Rokid lens draws it, for the phone's Script screen: the same rows, broken at
// the same words, cut with "…" at the same place. A copy of glasses-rokid lib/fit.ts wrapRows (and the
// font widths it measures with), since the phone can't import the glasses' package. script-lens.test.ts
// checks the two agree; change them together.
import type { LensSettings } from '../contract/settings'

/** Text width per lens row: the 480 px lens minus 12 px padding each side (glasses-rokid LINE_WIDTH). */
export const LINE_WIDTH = 456
/** Room for rounding and fonts slightly wider than the preview's (glasses-rokid SAFETY_PX). */
const SAFETY_PX = 4
const ELLIPSIS = '…'

/** The steady line's font size in px at each lens text size (glasses-rokid TEXT_SIZES[size].line, 600 weight). */
export const LINE_PX: Record<LensSettings['text_size'], number> = { normal: 22, large: 25, xl: 28 }

// Advance widths in thousandths of an em for ASCII 32–126, sans-serif 600 (Helvetica/Arial metrics), as
// measured in aix preview on December 4, 2026 (glasses-rokid lib/fit.ts SANS_600).
const SANS_600 = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584]
const SANS_EXTRA: Record<string, number> = { '·': 278, '…': 1000, '‘': 222, '’': 222, '“': 333, '”': 333, '–': 556, '—': 1000, '€': 744, '£': 556 }

/** Small words a row shouldn't end on (glasses-rokid ROW_END_WEAK). */
const ROW_END_WEAK = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'that', 'our', 'we', 'is', 'are', 'it', 'as', 'so', 'than', 'then', 'when', 'about', 'your', 'their', 'this', 'into'])

function advanceEm(ch: string): number {
  const code = ch.charCodeAt(0)
  if (code >= 32 && code <= 126) return SANS_600[code - 32] / 1000
  const extra = SANS_EXTRA[ch]
  return extra !== undefined ? extra / 1000 : 1
}

/** Width of `text` in px in the steady line's font at `px`. */
export function measureLine(text: string, px: number): number {
  let em = 0
  for (const ch of text) em += advanceEm(ch)
  return em * px
}

const tidy = (t: string) => t.replace(/\s+/g, ' ').trim()

/** The steady line over at most `rows` rows, as the lens breaks it (glasses-rokid wrapRows). */
export function wrapRows(input: string, px: number = LINE_PX.normal, rows = 2, width = LINE_WIDTH): string[] {
  const limit = width - SAFETY_PX
  const size = (t: string) => measureLine(t, px)
  const words = tidy(input).split(' ').filter(Boolean)
  const out: string[] = []
  let i = 0
  while (i < words.length && out.length < rows) {
    let row = words[i]
    i++
    if (size(row) > limit) {
      while (row.length > 1 && size(row + ELLIPSIS) > limit) row = row.slice(0, -1)
      out.push(row + ELLIPSIS)
      return out
    }
    while (i < words.length && size(`${row} ${words[i]}`) <= limit) row = `${row} ${words[i++]}`
    out.push(row)
  }
  if (i < words.length && out.length) {
    const weak = (w: string) => ROW_END_WEAK.has(w.toLowerCase().replace(/[^a-z']/g, ''))
    let used = 0
    for (let r = 0; r < out.length - 1; r++) {
      const ws = out[r].split(' ')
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
  return out.length === 2 ? (balanceTwo(words, limit, size) ?? out) : out
}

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
    if (wb > wa) score += (wb - wa) * 0.5
    if (!best || score < best.score) best = { rows: [a, b], score }
  }
  return best ? best.rows : null
}

/** The rows the lens shows for this line at this text size, and whether the end was cut off. */
export function lensRows(line: string, size: LensSettings['text_size'] = 'normal'): { rows: string[]; cut: boolean } {
  const text = tidy(line)
  const rows = wrapRows(text, LINE_PX[size])
  return { rows, cut: rows.join(' ') !== text }
}
