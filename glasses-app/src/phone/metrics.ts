// Review metrics (docs/rokid/phone-app-plan.md section 5, #6): words a minute overall and per section, and
// fillers a minute, against the pace target in the talk's settings. Pure, from the review speech-service sends.
// Time is speaking time (the summed length of your lines), so pauses and Q&A don't slow you down. A section
// is paced from its own window (pacing start_ms/end_ms); a line counts for the section its middle falls in.
// Old reviews have no windows, so they get no per-section pace.
import type { SubtextSettings } from '../contract/settings'
import type { SessionReview } from './api'

export const FILLER_SOUNDS = ['um', 'uh', 'er', 'ah', 'hmm'] as const
export const FILLER_WORDS = ['like', 'so', 'you know', 'i mean', 'basically', 'actually']
/** Spellings a transcriber uses for each sound ("umm", "uhh", "erm", "hm"). */
const SOUND_RE: Record<(typeof FILLER_SOUNDS)[number], RegExp> = { um: /^u+m+$/, uh: /^u+h+$/, er: /^(e+r+|e+r+m+)$/, ah: /^a+h+$/, hmm: /^h+m+$/ }

export type Verdict = 'slow' | 'ok' | 'fast'
export interface SectionPace { section_id: string; title: string; seconds: number; words: number; wpm: number | null; verdict: Verdict | null }
export interface Count { word: string; n: number }
/** perMin is null under 10 s of speech: a few words make a wild rate. */
export interface Fillers { total: number; perMin: number | null; counts: Count[] }
export interface Metrics {
  words: number
  /** Speaking minutes: the summed length of your lines. */
  minutes: number
  wpm: number | null
  verdict: Verdict | null
  target: { min: number; max: number }
  sections: SectionPace[]
  sounds: Fillers
  fillerWords: Fillers
}

/** Under this much speech (overall, or in a section) there's no pace or rate: a few words make a wild number. */
const MIN_MS = 10_000

/** Words in any script ("café naïve" is 2), keeping "don’t" whole. */
export const wordsIn = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+(?:['’]\p{L}+)?/gu) ?? []
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu
const OTHER = /[\p{L}\p{N}]/gu
/** Chinese or Japanese text has no spaces, so words can't be counted: no pace for it. */
const mostlyCjk = (text: string) => {
  const cjk = text.match(CJK)?.length ?? 0
  return cjk > (text.match(OTHER)?.length ?? 0) - cjk
}
const round1 = (x: number) => Math.round(x * 10) / 10
export const verdict = (wpm: number | null, s: SubtextSettings): Verdict | null => (wpm === null ? null : wpm < s.review.pace_min_wpm ? 'slow' : wpm > s.review.pace_max_wpm ? 'fast' : 'ok')

/** A phrase's count in one sentence. "so" opening a sentence ("So, how does it work?") is how people start
 *  one, not a filler: it isn't counted. */
function countPhrase(words: string[], phrase: string): number {
  const p = phrase.split(/\s+/).filter(Boolean)
  if (!p.length) return 0
  let n = 0
  for (let i = 0; i + p.length <= words.length; i++) {
    if (i === 0 && phrase === 'so') continue
    if (p.every((w, j) => words[i + j] === w)) n++
  }
  return n
}

/** Metrics for your own lines (not someone else's question), or null when nothing of yours was transcribed. */
export function reviewMetrics(r: SessionReview, s: SubtextSettings): Metrics | null {
  const lines = r.transcript.filter(l => l.speaker !== 'other' && l.text.trim()).sort((a, b) => a.start_ms - b.start_ms)
  if (!lines.length) return null
  const tokens = lines.map(l => wordsIn(l.text))
  const words = tokens.reduce((n, t) => n + t.length, 0)
  const speakingMs = lines.reduce((n, l) => n + Math.max(0, l.end_ms - l.start_ms), 0)
  const minutes = speakingMs / 60_000
  const cjk = mostlyCjk(lines.map(l => l.text).join(' '))
  const wpm = cjk || !words || speakingMs < MIN_MS ? null : Math.round(words / minutes)

  const sections: SectionPace[] = []
  for (const p of r.review.pacing) {
    if (p.start_ms === undefined || p.end_ms === undefined || p.end_ms <= p.start_ms || (p.status ?? 'spoken') !== 'spoken') continue
    const from = p.start_ms
    const to = p.end_ms
    const w = lines.reduce((n, l, i) => {
      const mid = (l.start_ms + l.end_ms) / 2
      return mid >= from && mid < to ? n + tokens[i].length : n
    }, 0)
    const seconds = round1((to - from) / 1000)
    const secWpm = !cjk && to - from >= MIN_MS ? Math.round(w / ((to - from) / 60_000)) : null
    sections.push({ section_id: p.section_id, title: p.title, seconds, words: w, wpm: secWpm, verdict: verdict(secWpm, s) })
  }

  // Fillers per sentence, so a sentence-opening "so" can be told apart.
  const sentences = lines.flatMap(l => l.text.split(/[.!?]+\s+/).map(wordsIn)).filter(x => x.length)
  const all = tokens.flat()
  const perMin = (n: number) => (speakingMs < MIN_MS ? null : round1(n / minutes))
  const sound = FILLER_SOUNDS.map(word => ({ word, n: all.filter(t => SOUND_RE[word].test(t)).length }))
  const extra = s.review.fillers.filter(f => !FILLER_WORDS.includes(f) && !(FILLER_SOUNDS as readonly string[]).includes(f))
  const said = [...FILLER_WORDS, ...extra].map(word => ({ word, n: sentences.reduce((n, sw) => n + countPhrase(sw, word), 0) }))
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
