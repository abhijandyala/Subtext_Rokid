// The simulator's exact glyph spacing, for rehearse mode's lens. LVGL v8 moves the pen a whole number of
// pixels per glyph: round((advance + kerning with the next letter) / 16). So "AA" steps 12 px and "AN" 13.
// Strings that contain every ordered pair of the common characters are drawn on the simulator; each glyph is
// found by matching its captured bitmap, and the step from one glyph to the next is that pair's width.
// Writes `step` (unkerned step), `kern` (pair corrections) and `space` into src/lens/g2-font.json.
//   npx evenhub-simulator 'http://localhost:5173/probe.html?probe=ws://localhost:8811' --automation-port 9898
//   npm run lens:pair-table
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import glyphData from '../../src/lens/glyphs.json'
import type { TextSlotSpec } from '../../src/bridge/types'
import { connectProbe } from './probe-server'
import { decodePng, type Image } from './png'

const FONT = fileURLToPath(new URL('../../src/lens/g2-font.json', import.meta.url))
const font = JSON.parse(readFileSync(FONT, 'utf8'))
const atlas = decodePng(new Uint8Array(readFileSync(fileURLToPath(new URL('../../src/lens/g2-font.png', import.meta.url)))))
const approx = glyphData.advances as Record<string, number>
const cellOf = new Map<string, number>([...(font.chars as string)].map((c, i) => [c, i]))

/** The glyph's lit pixels, relative to its pen position. */
const masks = new Map<string, Array<[number, number]>>()
for (const [c, i] of cellOf) {
  const pts: Array<[number, number]> = []
  const cx = (i % font.cols) * font.cellW
  const cy = Math.floor(i / font.cols) * font.cellH
  for (let y = 0; y < font.cellH; y++) for (let x = 0; x < font.cellW; x++) if (atlas.data[((cy + y) * atlas.width + cx + x) * 4 + 3]) pts.push([x - font.originX, y])
  masks.set(c, pts)
}
const litAt = (img: Image, x: number, y: number) => x >= 0 && x < img.width && y >= 0 && y < img.height && img.data[(y * img.width + x) * 4 + 3] > 0

/** Pen x of every glyph in a drawn line (null for spaces), found by matching bitmaps near the expected spot. */
function locate(img: Image, top: number, text: string, x0: number): Array<number | null> {
  const out: Array<number | null> = []
  let pen = x0
  let lastX = x0
  let since = 0 // spaces since the last glyph
  for (const c of text) {
    const m = masks.get(c)
    if (!m || !m.length) {
      out.push(null)
      pen += approx[c] ?? 7
      since++
      continue
    }
    let best = { score: -Infinity, x: pen }
    const center = Math.round(pen)
    for (let x = center - 3; x <= center + 3; x++) {
      let hit = 0
      let miss = 0
      for (const [dx, dy] of m) litAt(img, x + dx, top + dy) ? hit++ : miss++
      const score = hit - 3 * miss - Math.abs(x - center) * 0.01
      if (score > best.score) best = { score, x }
    }
    out.push(best.x)
    lastX = best.x
    since = 0
    pen = best.x + (approx[c] ?? 10)
  }
  void lastX, since
  return out
}

// Every ordered pair over the common characters, '|' included (it doesn't kern: it gives the unkerned step).
const K = [...new Set([...(glyphData as { pairsCharset: string }).pairsCharset, ...'()?!&+@#*;=–—…‘’“”€£°×→|', ...'ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÑÒÓÔÕÖØÙÚÛÜÝßàáâãäåæçèéêëìíîïñòóôõöøùúûüýÿ'])].filter(c => c === ' ' || cellOf.has(c))
const seq: string[] = []
{
  // Hierholzer on the complete digraph with loops: a sequence containing each ordered pair once.
  const next = new Map(K.map(c => [c, [...K]]))
  const stack = [K[0]]
  while (stack.length) {
    const v = stack[stack.length - 1]
    const out = next.get(v)!
    if (out.length) stack.push(out.pop()!)
    else seq.push(stack.pop()!)
  }
  seq.reverse()
}
// Lines of ≤ 520 px, overlapping by one character so no pair is lost at a break.
const lines: string[] = []
for (let i = 0; i < seq.length - 1; ) {
  let w = 0
  let j = i
  while (j < seq.length && w + (approx[seq[j]] ?? 10) < 520) w += approx[seq[j++]] ?? 10
  lines.push(seq.slice(i, j).join(''))
  i = j - 1
}

const BANDS = [0, 72, 144, 216]
const X0 = 8
const probe = await connectProbe({ port: 8811, simUrl: 'http://127.0.0.1:9898', timeoutMs: 60_000 })
const slots: TextSlotSpec[] = BANDS.map((y, i) => ({ name: `b${i}`, x: X0, y, width: 576 - X0, height: 40, padding: 0, capture: i === 3, initialText: ' ' }))
await probe.page(slots)
const steps = new Map<string, number[]>() // pair → measured steps
const gaps: Array<{ a: string; b: string; d: number }> = [] // a, spaces, b
for (let i = 0; i < lines.length; i += 4) {
  const chunk = lines.slice(i, i + 4)
  await probe.set(Object.fromEntries(BANDS.map((_, b) => [`b${b}`, chunk[b] ?? ' '])))
  const img = await probe.screenshot(160)
  chunk.forEach((line, b) => {
    const xs = locate(img, BANDS[b], line, X0)
    const cs = [...line]
    for (let k = 0; k + 1 < cs.length; k++) {
      if (xs[k] !== null && xs[k + 1] !== null) steps.set(cs[k] + cs[k + 1], [...(steps.get(cs[k] + cs[k + 1]) ?? []), xs[k + 1]! - xs[k]!])
      if (xs[k] !== null && cs[k + 1] === ' ' && k + 2 < cs.length && xs[k + 2] !== null) gaps.push({ a: cs[k], b: cs[k + 2], d: xs[k + 2]! - xs[k]! })
    }
  })
  process.stdout.write(`\r[pairs] ${Math.min(lines.length, i + 4)}/${lines.length} lines`)
}
// Around spaces. A line that starts with a space puts the next glyph exactly one space step (to that glyph)
// after the pen start: W(␠, b). Then "a␠|" gives W(a, ␠) = x(|) − x(a) − W(␠, |).
const glyphChars = K.filter(c => c !== ' ')
const spaceTo: Record<string, number> = {}
for (let i = 0; i < glyphChars.length; i += 4) {
  const chunk = glyphChars.slice(i, i + 4)
  await probe.set(Object.fromEntries(BANDS.map((_, b) => [`b${b}`, chunk[b] ? ` ${chunk[b]}` : ' '])))
  const img = await probe.screenshot(160)
  chunk.forEach((c, b) => (spaceTo[c] = locate(img, BANDS[b], ` ${c}`, X0)[1]! - X0))
  process.stdout.write(`\r[pairs] space before: ${Math.min(glyphChars.length, i + 4)}/${glyphChars.length}`)
}
const toSpace: Record<string, number> = {}
const perLine = 20
const groups: string[][] = []
for (let i = 0; i < glyphChars.length; i += perLine) groups.push(glyphChars.slice(i, i + perLine))
for (let i = 0; i < groups.length; i += 4) {
  const chunk = groups.slice(i, i + 4)
  const texts = chunk.map(g => g.map(c => `${c} |`).join(''))
  await probe.set(Object.fromEntries(BANDS.map((_, b) => [`b${b}`, texts[b] ?? ' '])))
  const img = await probe.screenshot(160)
  chunk.forEach((g, b) => {
    const xs = locate(img, BANDS[b], texts[b], X0)
    g.forEach((c, k) => (toSpace[c] = xs[k * 3 + 2]! - xs[k * 3]! - spaceTo['|']))
  })
}
await probe.close()

const mode = (v: number[]) => [...v.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<number, number>())].sort((a, b) => b[1] - a[1])[0][0]
const step: Record<string, number> = {}
for (const c of K) if (c !== ' ' && c !== '|') step[c] = steps.get(c + '|') ? mode(steps.get(c + '|')!) : approx[c]
step['|'] = steps.get('||') ? mode(steps.get('||')!) : approx['|']
const kern: Record<string, number> = {}
for (const [p, v] of steps) {
  const k = mode(v) - step[p[0]]
  if (k) kern[p] = k
}
// Most space steps are the same: keep that one, and list the exceptions.
const space = mode(Object.values(spaceTo))
const spaceBefore: Record<string, number> = Object.fromEntries(Object.entries(spaceTo).filter(([, v]) => v !== space))
const beforeSpace: Record<string, number> = Object.fromEntries(Object.entries(toSpace).filter(([c, v]) => v !== step[c]))
void (Object.keys(beforeSpace).length + Object.keys(spaceBefore).length)
// Check: every "a␠b" seen in the pair lines must be predicted by these tables.
const gapMiss = gaps.filter(g => (beforeSpace[g.a] ?? step[g.a]) + (spaceBefore[g.b] ?? space) !== g.d).length
console.log(`\n[pairs] check: ${gaps.length - gapMiss} of ${gaps.length} "a b" gaps predicted exactly`)
font.step = step
font.kern = kern
font.space = space
font.beforeSpace = beforeSpace
font.spaceBefore = spaceBefore
font.pairsNote = `step = unkerned whole-pixel step (measured before "|"); kern = correction for that pair; ${steps.size} pairs measured`
delete font.advances
delete font.advancesNote
writeFileSync(FONT, JSON.stringify(font) + '\n')
console.log(`\n[pairs] ${steps.size} pairs; ${Object.keys(kern).length} kern; space ${space}; ${Object.keys(beforeSpace).length} glyphs step differently before a space, ${Object.keys(spaceBefore).length} after one`)
process.exit(0)
