// Review metrics (docs/rokid/phone-app-plan.md section 5, #6): words a minute per section and fillers a
// minute, against the pace target in the talk's settings. Pure, from the review speech-service sends.
// Pacing has only each section's length, not where it starts, so sections are laid end to end in talk
// order from your first word; a line counts for the section its middle falls in.
import type { SubtextSettings } from '../contract/settings'
import type { SessionReview } from './api'

export const FILLER_SOUNDS = ['um', 'uh', 'er', 'ah', 'hmm'] as const
export const FILLER_WORDS = ['like', 'so', 'you know', 'i mean', 'basically', 'actually']
/** Spellings a transcriber uses for each sound ("umm", "uhh", "erm", "hm"). */
const SOUND_RE: Record<(typeof FILLER_SOUNDS)[number], RegExp> = { um: /^u+m+$/, uh: /^u+h+$/, er: /^(e+r+|e+r+m+)$/, ah: /^a+h+$/, hmm: /^h+m+$/ }

export type Verdict = 'slow' | 'ok' | 'fast'
export interface SectionPace { title: string; seconds: number; words: number; wpm: number | null; verdict: Verdict | null }
export interface Count { word: string; n: number }
export interface Fillers { total: number; perMin: number; counts: Count[] }
export interface Metrics {
  words: number
  minutes: number
  wpm: number | null
  verdict: Verdict | null
  target: { min: number; max: number }
  sections: SectionPace[]
  sounds: Fillers
  fillerWords: Fillers
}

/** A section shorter than this gets no pace: a few words make a wild number. */
const MIN_SECTION_S = 10

const wordsIn = (text: string) => text.toLowerCase().match(/[a-z0-9]+(?:['’][a-z]+)?/g) ?? []
const round1 = (x: number) => Math.round(x * 10) / 10
export const verdict = (wpm: number | null, s: SubtextSettings): Verdict | null => (wpm === null ? null : wpm < s.review.pace_min_wpm ? 'slow' : wpm > s.review.pace_max_wpm ? 'fast' : 'ok')

function countPhrase(words: string[], phrase: string): number {
  const p = phrase.split(/\s+/).filter(Boolean)
  if (!p.length) return 0
  let n = 0
  for (let i = 0; i + p.length <= words.length; i++) if (p.every((w, j) => words[i + j] === w)) n++
  return n
}

/** Metrics for your own lines (not someone else's question), or null when nothing of yours was transcribed. */
export function reviewMetrics(r: SessionReview, s: SubtextSettings): Metrics | null {
  const lines = r.transcript.filter(l => l.speaker !== 'other' && l.text.trim()).sort((a, b) => a.start_ms - b.start_ms)
  if (!lines.length) return null
  const tokens = lines.map(l => wordsIn(l.text))
  const words = tokens.reduce((n, t) => n + t.length, 0)
  const first = lines[0].start_ms
  const spanMs = Math.max(...lines.map(l => l.end_ms)) - first
  const minutes = spanMs / 60_000
  const wpm = spanMs >= MIN_SECTION_S * 1000 ? Math.round(words / minutes) : null

  let at = first
  const sections: SectionPace[] = []
  for (const p of r.review.pacing) {
    if (p.actual_s <= 0) continue
    const from = at
    const to = at + p.actual_s * 1000
    at = to
    const w = lines.reduce((n, l, i) => {
      const mid = (l.start_ms + l.end_ms) / 2
      return mid >= from && mid < to ? n + tokens[i].length : n
    }, 0)
    const secWpm = p.actual_s >= MIN_SECTION_S ? Math.round(w / (p.actual_s / 60)) : null
    sections.push({ title: p.title, seconds: p.actual_s, words: w, wpm: secWpm, verdict: verdict(secWpm, s) })
  }

  const all = tokens.flat()
  const perMin = (n: number) => (minutes > 0 ? round1(n / minutes) : 0)
  const sound = FILLER_SOUNDS.map(word => ({ word, n: all.filter(t => SOUND_RE[word].test(t)).length }))
  const extra = s.review.fillers.filter(f => !FILLER_WORDS.includes(f) && !(FILLER_SOUNDS as readonly string[]).includes(f))
  const said = [...FILLER_WORDS, ...extra].map(word => ({ word, n: countPhrase(all, word) }))
  const pack = (cs: Count[]): Fillers => {
    const total = cs.reduce((n, c) => n + c.n, 0)
    return { total, perMin: perMin(total), counts: cs.filter(c => c.n > 0).sort((a, b) => b.n - a.n) }
  }
  return {
    words,
    minutes: round1(minutes),
    wpm,
    verdict: verdict(wpm, s),
    target: { min: s.review.pace_min_wpm, max: s.review.pace_max_wpm },
    sections,
    sounds: pack(sound),
    fillerWords: pack(said),
  }
}
