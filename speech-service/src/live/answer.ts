// Fast answers (Dec 19): when someone asks a question, a short spoken answer written by the model from
// the talk's own materials only. The keyword answer (session.ts answerCue) shows at once; this one
// replaces it in place when it arrives within the budget. Code checks every number against the
// materials: a figure the materials don't have means no answer, never a guess on the lens.
import { z } from 'zod'
import { callStructured, warmProvider } from '../ai/provider'
import type { SpeakerLabel } from '../contract'
import { oneLine, wordsToDigits } from '../text/normalize'

/** One point of the talk as the model sees it. */
export interface AnswerMaterial {
  point_id: string
  section: string
  label: string
  summary: string
  /** Figures that are in force (approved or corrected), as the lens writes them. */
  details: string[]
  /** The sentence the speaker says for it (their edit, script sentence, written or outline line). */
  line: string
  /** Where it comes from and the verbatim excerpts (deck text, script sentences, speaker notes). */
  sources: Array<{ ref: string; excerpt?: string }>
}

export interface AnswerInput {
  question: string
  /** The last couple of utterances before the question, oldest first. */
  context: Array<{ speaker: SpeakerLabel; text: string }>
  materials: AnswerMaterial[]
}

export interface AnswerResult {
  /** The spoken answer, or null when the materials don't answer it. */
  answer: string | null
  /** The point the answer comes from (its first source names the ANSWER label). */
  point_id: string | null
}

export type Answerer = (input: AnswerInput) => Promise<AnswerResult | null>

/** The model's time budget; a later answer is dropped (the lens keeps what it has). */
export const ANSWER_BUDGET_MS = 6000
export const ANSWER_MAX_WORDS = 16
/** Answer calls per session at most (cost guard). */
export const ANSWER_MAX_CALLS = 20

const Schema = z.object({
  answer: z.string().nullable(),
  point_id: z.string().nullable(),
})

export const ANSWER_SYSTEM = `Someone in the room just asked the speaker a question during a live talk. The speaker reads your answer on smart glasses and says it out loud.
Write the answer they can say right now:
- At most ${ANSWER_MAX_WORDS} words, one plain spoken sentence, in the speaker's voice ("we", "our").
- Use ONLY the talk's materials given (points, their figures, lines and source excerpts). Nothing from outside them.
- Copy every number exactly as the materials write it. Never work out, round, convert or combine numbers.
- Where a point lists figures in "details", those are the ones in force: use them over an excerpt that differs.
- If the materials don't answer the question, return answer null. Never guess.
- point_id: the point the answer comes from (an ID from the list), or null.
- No em dashes, no lists, no quotes around the answer.`

/** The model answerer: one structured call with purpose 'live'. */
export function modelAnswerer(log: (l: string) => void = () => {}): Answerer {
  warmProvider()
  return async input => {
    const res = await callStructured({
      schema: Schema,
      system: ANSWER_SYSTEM,
      user: JSON.stringify({
        question: input.question,
        context: input.context.map(c => `${c.speaker}: ${c.text}`),
        points: input.materials,
      }),
      name: 'answer',
      effort: 'low',
      purpose: 'live',
      timeoutMs: ANSWER_BUDGET_MS,
      maxTokens: 1000,
    })
    if (!res.output) {
      log(`[answer] ${res.provider}/${res.model}: no result (${res.error}, ${res.ms} ms)`)
      return null
    }
    log(`[answer] ${res.provider}/${res.model}: ${res.ms} ms`)
    return res.output
  }
}

/** Every number in a text, normalized ("1,200" → "1200", "30.00" → "30", "forty-eight" → "48"). */
export function numbersIn(text: string): string[] {
  const out: string[] = []
  for (const m of wordsToDigits(text).matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const n = Number(m[0].replace(/,/g, ''))
    if (Number.isFinite(n)) out.push(String(n))
  }
  return out
}

/** The text an answer's numbers are checked against: what the points say (labels, summaries,
 *  figures, lines, source excerpts), never their IDs or refs ("pt-deck-slide-3-0", "slide 3"), so an
 *  invented "3 clinics" can't pass on a slide number. */
export function materialsText(materials: AnswerMaterial[]): string {
  return materials
    .flatMap(m => [m.section, m.label, m.summary, ...m.details, m.line, ...m.sources.map(s => s.excerpt ?? '')])
    .filter(Boolean)
    .join('\n')
}

export type AnswerCheck = { ok: true; text: string } | { ok: false; why: string }

/**
 * Whether a model answer can go on the lens. `materials` is all the text the model was given;
 * `retired` are numbers only found in figures that are no longer in force (a conflict's losing
 * value, an excluded figure). Every number in the answer must be in the materials and not retired.
 */
export function checkAnswer(raw: string | null | undefined, materials: string, retired: Iterable<string> = []): AnswerCheck {
  let text = oneLine(raw ?? '')
    .replace(/^["“'‘]+|["”'’]+$/g, '')
    .replace(/\s*[—–]\s*/g, ', ')
    .trim()
  if (!text) return { ok: false, why: 'no answer' }
  const words = text.split(' ')
  if (words.length > ANSWER_MAX_WORDS * 1.5) return { ok: false, why: `too long (${words.length} words)` }
  if (words.length > ANSWER_MAX_WORDS) text = `${words.slice(0, ANSWER_MAX_WORDS).join(' ').replace(/[,;:.]+$/, '')}…`
  const known = new Set(numbersIn(materials))
  const old = new Set(retired)
  // "one of our clinics": a spelled "one" is a word, not a figure.
  const digits = new Set((raw ?? '').match(/\d[\d,]*(?:\.\d+)?/g)?.map(x => String(Number(x.replace(/,/g, '')))) ?? [])
  for (const n of numbersIn(text)) {
    if (n === '1' && !digits.has('1')) continue
    if (!known.has(n)) return { ok: false, why: `${n} is not in the materials` }
    if (old.has(n)) return { ok: false, why: `${n} is a figure no longer in force` }
  }
  return { ok: true, text }
}
