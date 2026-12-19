// Small text formatters the review (review.ts) and prep (prep-screens.ts) share. Kept apart from both:
// prep-screens imports notionButton from review, so review can't import from prep-screens.
// notes-service/src/notion.ts keeps its own copy of the gap reasons (GAP_REASONS): change both together.

/** "TWO ROUTINE CHANGES." → "Two routine changes." (titles written in capitals read as shouting). One short
 *  word in capitals ("Q&A", "FAQ", "AI") is an acronym, and stays. */
const ACRONYMS = new Set(['AI', 'API', 'FAQ', 'ROI', 'KPI', 'KPIS', 'MVP', 'GTM', 'CTA', 'SDK', 'UX', 'UI', 'QA', 'TAM', 'SAM', 'SOM', 'ARR', 'MRR', 'CAC', 'LTV', 'IP', 'R&D'])

export function sentenceCase(title: string) {
  const letters = title.replace(/[^A-Za-z]/g, '')
  if (!letters || letters !== letters.toUpperCase()) return title
  // A one-word acronym stays as written ("Q&A", "B2B", "FAQ", "ROI"); a one-word title doesn't ("TEAM" → "Team").
  const word = title.trim()
  if (!/\s/.test(word) && (/[A-Za-z][^A-Za-z\s]+[A-Za-z]/.test(word) || ACRONYMS.has(word.replace(/[^A-Za-z]/g, '')))) return title
  const lower = title.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim()

/** Straight quotes typed on a slide, as the page writes them: "What's next" → "What’s next", "a "b"" → "a “b”". */
export const curly = (t: string) =>
  t
    .replace(/(\p{L})'(\p{L})/gu, '$1’$2')
    .replace(/"([^"]*)"/g, '“$1”')

/** A section title as a heading: sentence case, one line, curly quotes, no trailing "." or ":" ("TWO ROUTINE CHANGES." → "Two routine changes"). */
export const titleText = (t: string) => curly(sentenceCase(oneLine(t))).replace(/\s*[.:]\s*$/, '')

/** A moment in the pitch, rounded down: "0:09", "1:05". */
export function moment(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** A length of time in a sentence: "38 s" under a minute, otherwise "1:05". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Where a source points, as people say it: "slide 3" → "Slide 3", "para 2" → "Paragraph 2". Same rules as
 *  speech-service's refText (src/review/review.ts). */
export function refLabel(src: { source_id?: string; ref: string }): string {
  if (src.source_id === 'correction') return 'Your correction'
  const ref = oneLine(src.ref)
  let m: RegExpMatchArray | null
  if ((m = ref.match(/^slide (\d+)/i))) return `Slide ${m[1]}`
  if ((m = ref.match(/^para(?:graph)? (\d+)/i))) return `Paragraph ${m[1]}`
  if ((m = ref.match(/^page (\d+)/i))) return `Page ${m[1]}`
  if ((m = ref.match(/^speaker notes (\d+)/i))) return `Your notes for slide ${m[1]}`
  return ref.charAt(0).toUpperCase() + ref.slice(1)
}

/** Why audio is missing, in plain words, by the reason code speech-service sends. */
export const GAP_REASONS: Record<string, string> = {
  mic_stalled: 'Mic stopped',
  mic_lost: 'Mic stopped',
  mic_broken: 'Mic stopped',
  network: 'Connection dropped',
  socket_closed: 'Connection dropped',
  frame_jump: 'Audio skipped',
  queue_overflow: 'Audio skipped',
  app_backgrounded: 'Phone app was in the background',
  app_restarted: 'App restarted',
}
export const gapReason = (code: string) => GAP_REASONS[code] ?? 'Audio lost'

/** A gap as one line: "No audio for 6 s · Mic stopped." or, under a second, "Audio stopped here · Connection dropped." */
export function gapText(g: { from_ms: number; to_ms: number; reason: string }): string {
  const ms = g.to_ms - g.from_ms
  return ms < 1000 ? `Audio stopped here · ${gapReason(g.reason)}.` : `No audio for ${duration(ms)} · ${gapReason(g.reason)}.`
}

/** A section as a heading: "Slide 1 · Test a change against everything it touches" for a deck, else its title. */
export function sectionHeading(p: { ref?: string; source_id?: string; title: string }): string {
  return p.ref && /^slide \d+/i.test(p.ref.trim()) ? `${refLabel({ ref: p.ref, source_id: p.source_id })} · ${titleText(p.title)}` : titleText(p.title)
}

const slideNo = (ref?: string) => {
  const m = ref?.trim().match(/^slide (\d+)/i)
  return m ? Number(m[1]) : null
}

/** The sections a pitch never reached, as a span: "Slides 2–15" when every one is a slide of the same deck, in
 *  order (slides between them with no section of their own weren't reached either), else "13 sections". */
export function unreachedRange(unreached: Array<{ ref?: string; source_id?: string }>): string {
  const n = unreached.length
  const nums = unreached.map(p => slideNo(p.ref))
  const oneDeck = new Set(unreached.map(p => p.source_id ?? '')).size <= 1
  const inOrder = nums.every((x, i) => x !== null && (i === 0 || x > nums[i - 1]!))
  if (n && oneDeck && inOrder) return n === 1 ? `Slide ${nums[0]}` : `Slides ${nums[0]}–${nums[n - 1]}`
  return `${n} section${n === 1 ? '' : 's'}`
}

/** Labels that are slide furniture, not something to say (the hackathon, the website, a QR code). Same pattern
 *  as speech-service's isFurniture; the phone applies it to old reviews, which weren't filtered. */
export const FURNITURE_LABEL = /\b(hackathon|website|url|link|track|qr|contact|event)\b/i
