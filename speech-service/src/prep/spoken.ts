// The spoken line: for each point, one sentence the speaker would actually say, for the steady next
// line on the lens (cues.next_line 'always') and the phone's Script screen.
//
// Which sentence wins (pointLine): the speaker's own edit ('yours') → their uploaded script ('script')
// → a line the model wrote from the slides at prep time ('written') → a sentence built from the outline
// with no model ('outline'). Never "Title · label".
//
// The model writes every line of a talk in one call (chunked for a long talk), at prep time, after
// extraction. Each line must pass a plain-words lint (lintSpoken / lintTalk); the ones that fail are
// asked for once more with their problems listed; any still failing fall back to the outline sentence.
// Lines are cached per point by everything that shapes them, so an unchanged point never costs a
// second call and an edited slide only regenerates its own points.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { callStructured } from '../ai/provider'
import type { SourceRef } from '../contract'
import { scriptLine, SCRIPT_LINE_MAX } from '../live/line'
import { extractQuantities, formatQuantity, oneLine, type Quantity } from '../text/normalize'
import { isFurniture, usableDetails, type Point, type Prepared, type Section } from './model'

/** Bump when the prompt or the lint changes: every cached line is written again. */
export const SPOKEN_PROMPT_VERSION = 'spoken-v4'
export const SPOKEN_MAX_WORDS = 16
export const SPOKEN_MIN_WORDS = 4
export const SPOKEN_MAX_CHARS = SCRIPT_LINE_MAX
/** Most points written in one model call; a longer talk is split into runs of this many. */
export const SPOKEN_CHUNK = 40

export type LineSource = 'yours' | 'script' | 'written' | 'outline'

// ---------------------------------------------------------------------------
// Which line the lens shows for a point
// ---------------------------------------------------------------------------

/** The wearer's own part of the talk (no presenters set, or theirs). */
export function isWearerSection(prepared: Prepared, s: Section): boolean {
  return !s.presenter_id || !prepared.wearer_presenter_id || s.presenter_id === prepared.wearer_presenter_id
}

/** Slide furniture (an event name, a website) is never a line: the steady line passes it. */
export function lineSkips(prepared: Prepared, s: Section, p: Point): boolean {
  return isFurniture(p, s.order === prepared.sections.length - 1)
}

/** A source that is the speaker's own script: a text or Word upload, or PowerPoint speaker notes. */
export function isScriptSource(prepared: Prepared, src: SourceRef): boolean {
  const fmt = prepared.source_formats[src.source_id]
  return fmt === 'text' || fmt === 'docx' || /^speaker notes/i.test(src.ref)
}

export function scriptSourceOf(prepared: Prepared, p: Point): SourceRef | undefined {
  return p.sources.find(src => isScriptSource(prepared, src) && src.excerpt?.trim())
}

/** The line for a point, exactly as the lens shows it (the session's lineFor and the phone's Script screen). */
export function pointLine(prepared: Prepared, p: Point): { text: string; source: LineSource; script?: SourceRef } {
  if (p.wording?.trim()) {
    // What it learned's Fix edits the point as "label · sentence" (assemble splits it): say the sentence.
    const said = p.wording.includes(' · ') && p.summary.trim() ? p.summary : p.wording
    return { text: oneLine(fitLine(said)), source: 'yours' }
  }
  const script = scriptSourceOf(prepared, p)
  if (script) return { text: oneLine(scriptLine(script.excerpt!)), source: 'script', script }
  if (p.spoken?.trim()) return { text: oneLine(fitLine(p.spoken)), source: 'written' }
  return { text: outlineLine(p), source: 'outline' }
}

/** Cut at a word to at most `max` characters (with "…"), keeping every sentence (unlike scriptLine). */
export function fitLine(text: string, max = SPOKEN_MAX_CHARS): string {
  const t = oneLine(text)
  if (t.length <= max) return t
  const kept: string[] = []
  for (const w of t.split(' ')) {
    if ([...kept, w].join(' ').length > max - 1) break
    kept.push(w)
  }
  if (kept.length === 0) return `${t.split(' ')[0]}…`
  return `${kept.join(' ').replace(/[,;:–—-]+$/, '')}…`
}

// ---------------------------------------------------------------------------
// The sentence without a model
// ---------------------------------------------------------------------------

/** Third-person outline phrasing a speaker wouldn't say about their own company. Small and safe. */
const VOICE: Array<[RegExp, string]> = [
  [/^the deck says (that )?(there (are|is) )?/i, ''],
  [/^the (company|startup|team|business) has\b/i, 'We have'],
  [/^the (company|startup|team|business) is\b/i, 'We’re'],
  [/^the (closing )?ask is for\b/i, 'We’re asking for'],
  [/^the (closing )?ask is to\b/i, 'We’re asking you to'],
  [/^the (goal|target|plan) is to\b/i, 'Our $1 is to'],
  [/^the (product|solution|app|platform) (\w+s)\b/i, 'Our $1 $2'],
]

const LABEL_PREFIX = /^([A-Z][\p{L}'’&/ -]{0,40}):\s+(?=\S)/u
const BARE_NUMBERS_LEAD = /^((?:\d[\d,.]*\s+){2,})(?=\p{L})/u

const sentenceCase = (s: string) => {
  // ALL CAPS slide text reads as shouting: lower it, then capitalise the first letter.
  const letters = s.replace(/[^\p{L}]/gu, '')
  const t = letters.length >= 4 && letters === letters.toUpperCase() ? s.toLowerCase() : s
  return t ? t[0].toUpperCase() + t.slice(1) : t
}

/**
 * A clean sentence from the outline, for when no model line exists (no AI key, the model failed, or its
 * line broke the rules twice): the summary (or label), without a "Label:" prefix or trailing junk, in
 * sentence case, with a full stop. Never "Title · label".
 */
export function outlineLine(p: Pick<Point, 'label' | 'summary'>): string {
  let t = oneLine(p.summary || p.label)
  // "Label · sentence" (an older outline join): the sentence.
  const joined = /^([^·]{1,40}?)\s+·\s+(.+)$/.exec(t)
  if (joined && joined[1].split(/\s+/).length <= 4) t = joined[2]
  t = t.replace(/\s*·\s*/g, ', ')
  for (let i = 0; i < 2 && LABEL_PREFIX.test(t); i++) t = t.replace(LABEL_PREFIX, '')
  // A stat tile read top to bottom ("5 25 Systems in one view"): the words, then the figures.
  const lead = BARE_NUMBERS_LEAD.exec(t)
  if (lead) {
    const nums = lead[1].trim().split(/\s+/)
    t = `${t.slice(lead[0].length)}, ${nums.slice(0, -1).join(', ')} and ${nums[nums.length - 1]}`
  }
  // A lone figure ("30%"): say what it measures.
  if (!/\p{L}{2,}/u.test(t) && p.label) t = `${p.label}, ${t}`
  for (const [re, to] of VOICE) t = t.replace(re, to)
  t = t.replace(/^[\s,;:–—•·-]+/, '').replace(/[\s,;:–—•·-]+$/, '').replace(/\.{3}$|…$/, '')
  t = sentenceCase(t.trim())
  if (!t) return ''
  if (!/[.?!]$/.test(t)) t = `${t}.`
  return clauseCut(t)
}

/** Where a long sentence can end and still be a sentence: before a comma or a joining word. */
const CLAUSE = /,\s|\s(?=(?:and|but|so|because|that|which|who|while|where|when|with|after|before|by|for|to)\s)/gi

/**
 * The first sentence, fitted to the lens as a sentence: a long one ends at its last clause break that
 * fits (at least 5 words and most of the line, with a full stop) instead of trailing off with "…".
 * If there's no such break, it's cut at a word with "…" like a script line.
 */
function clauseCut(text: string, max = SPOKEN_MAX_CHARS): string {
  const t = oneLine(text)
  const first = (t.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? t).trim()
  if (first.length <= max) return first
  let best = ''
  for (const m of first.matchAll(CLAUSE)) {
    const head = first.slice(0, m.index).replace(/[\s,;:–—-]+$/, '')
    if (head.length > max - 1) break
    // Only when it keeps most of the line: a short head drops too much of what the slide says.
    if (words(head).length >= 5 && head.length >= max * 0.55) best = head
  }
  return best ? `${best}.` : scriptLine(first, max)
}

// ---------------------------------------------------------------------------
// The anti-AI lint
// ---------------------------------------------------------------------------

/** Words and phrases that make a line sound machine-written or like marketing copy. */
export const BANNED: Array<[RegExp, string]> = [
  [/\bleverag(e|es|ed|ing)\b/i, 'leverage'],
  [/\bseamless(ly)?\b/i, 'seamless'],
  [/\brobust(ly|ness)?\b/i, 'robust'],
  [/\bdelv(e|es|ed|ing)\b/i, 'delve'],
  [/\bunlock(s|ed|ing)?\b/i, 'unlock'],
  [/\bempower(s|ed|ing|ment)?\b/i, 'empower'],
  [/\brevolution(ize|izes|ized|izing|ise|ises|ised|ising|ary)\b/i, 'revolutionize'],
  [/\bcutting[- ]edge\b/i, 'cutting-edge'],
  [/\bgame[- ]?chang(er|ers|ing)\b/i, 'game-changer'],
  [/\bharness(es|ed|ing)?\b/i, 'harness'],
  [/\belevat(e|es|ed|ing)\b/i, 'elevate'],
  [/\bstreamlin(e|es|ed|ing)\b/i, 'streamline'],
  [/\bsynerg(y|ies|istic)\b/i, 'synergy'],
  [/\blandscapes?\b/i, 'landscape'],
  [/\bjourneys?\b/i, 'journey'],
  [/\bever[- ]evolving\b/i, 'ever-evolving'],
  [/\bin today['’]s\b/i, 'in today’s'],
  [/\bit['’]?s not just\b|\bit is not just\b|\bisn['’]t just\b/i, 'it’s not just'],
  [/\bnot only\b[^.?!]*\bbut\b/i, 'not only … but'],
  [/\bat the end of the day\b/i, 'at the end of the day'],
  [/\btransform(s|ed|ing)? the way\b/i, 'transform the way'],
  [/\ba testament\b/i, 'a testament'],
  [/\bnavigat(e|es|ing) the\b/i, 'navigate the'],
  [/\b(dive|dives|diving) into\b|\bdeep dive\b/i, 'dive into'],
  [/\blet['’]s explore\b/i, 'let’s explore'],
  [/\bimagine a world\b/i, 'imagine a world'],
  [/\bin a world where\b/i, 'in a world where'],
  [/\btapestry\b/i, 'tapestry'],
  [/\brealm\b/i, 'realm'],
  [/\bfoster(s|ed|ing)?\b/i, 'foster'],
  [/\bmeticulous(ly)?\b/i, 'meticulous'],
  [/\bunderscor(e|es|ed|ing)\b/i, 'underscore'],
  [/\bpivotal\b/i, 'pivotal'],
  [/\bparadigm\b/i, 'paradigm'],
  [/\bholistic\b/i, 'holistic'],
  [/\bunparalleled\b/i, 'unparalleled'],
  [/\bstate[- ]of[- ]the[- ]art\b/i, 'state-of-the-art'],
  [/\b(best|world)[- ]class\b/i, 'best-in-class'],
  [/\bnext[- ]level\b/i, 'next-level'],
  [/\bsupercharg(e|es|ed|ing)\b/i, 'supercharge'],
  [/\butiliz(e|es|ed|ing)\b/i, 'utilize'],
  [/\bplethora\b/i, 'plethora'],
  [/\bmyriad\b/i, 'myriad'],
  [/\bfurthermore\b|\bmoreover\b|\badditionally\b/i, 'furthermore'],
  [/\b(groundbreaking|mind[- ]blowing|incredible|amazing|unbelievable)\b/i, 'hype'],
  [/\b(thrilled|excited) to\b/i, 'hype'],
  [/\bsay goodbye to\b|\blook no further\b/i, 'ad copy'],
  [/\binnovative\b/i, 'innovative'],
  [/\bcrucial(ly)?\b/i, 'crucial'],
  [/\bcomprehensive\b/i, 'comprehensive'],
  [/\bunleash(es|ed|ing)?\b/i, 'unleash'],
  [/\bembark(s|ed|ing)?\b/i, 'embark'],
  [/\bshowcas(e|es|ed|ing)\b/i, 'showcase'],
  [/\bit['’]s worth noting\b|\bin conclusion\b|\brest assured\b/i, 'filler'],
  // Setups and teasers a speaker reads off a card, not says: "Here's the thing", "The result?"
  [/\bhere['’]s the (thing|kicker|catch|deal|truth)\b|\bthe (result|best part|catch|kicker)\?|\bthat['’]s where\b.{1,40}\bcomes? in\b|\bpicture this\s*(?:[,.:!?—–]|$)/i, 'setup'],
  // Describing the slide instead of saying what it means.
  [/\b(this|the) slide (shows|says|is about)\b|\bhere we (see|have)\b/i, 'slide talk'],
]

export interface LintPoint {
  /** The slide or section title, so a line that only reads it back is caught. */
  title?: string
  /** Figures the line must keep ("48 hours", "$30/month"). */
  details: string[]
  /** Everything on the slide for this point, so a figure the slide never gave is caught. */
  source?: string
}

const words = (line: string) => line.trim().split(/\s+/).filter(Boolean)
const normWords = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()

/** Same figure, written any way ("two" = "2", "48 hours" = "2 days"), never money against a percent. */
function sameFigure(a: Quantity, b: Quantity): boolean {
  const unitless = (k: Quantity['kind']) => k === 'number' || k === 'count'
  if (a.kind !== b.kind && !(unitless(a.kind) && unitless(b.kind)) && !(a.kind === 'number' || b.kind === 'number')) return false
  return Math.abs(a.value - b.value) <= Math.max(1e-6, Math.abs(b.value) * 0.005)
}

/** What's wrong with one line, in plain words (empty: it's fine). */
export function lintSpoken(line: string, point: LintPoint): string[] {
  const problems: string[] = []
  const t = line.trim()
  if (!t) return ['is empty']
  for (const [re, name] of BANNED) {
    if (!re.test(t)) continue
    if (name === 'setup') problems.push(`uses a setup: “${re.exec(t)![0]}”`)
    else if (name === 'slide talk') problems.push(`describes the slide: “${re.exec(t)![0]}”`)
    else problems.push(name === 'hype' || name === 'ad copy' || name === 'filler' ? `sounds like ${name}: “${re.exec(t)![0]}”` : `uses “${name}”`)
  }
  if (/[—–]/.test(t) || /\s-\s/.test(t)) problems.push('uses a dash')
  if (t.includes(';')) problems.push('uses a semicolon')
  if (/:(?!\d)/.test(t)) problems.push('uses a colon')
  if (t.includes('!')) problems.push('uses an exclamation mark')
  if (/…|\.\.\./.test(t)) problems.push('trails off with an ellipsis')
  if (/^\s*(?:[-•*]|\d+[.)])\s/.test(t) || (t.match(/,/g) ?? []).length >= 4) problems.push('reads like a list')
  const n = words(t).length
  if (n > SPOKEN_MAX_WORDS) problems.push(`is ${n} words (at most ${SPOKEN_MAX_WORDS})`)
  if (n < SPOKEN_MIN_WORDS) problems.push(`is only ${n} words`)
  if (t.length > SPOKEN_MAX_CHARS) problems.push(`is ${t.length} characters (at most ${SPOKEN_MAX_CHARS})`)
  if (/[.?!]["”’)]?\s+["“‘(]?[A-Z]/.test(t)) problems.push('is more than one sentence')
  if (!/[.?]["”’)]?$/.test(t)) problems.push('doesn’t end like a sentence')

  const said = extractQuantities(t)
  for (const d of point.details) {
    // A bare number with nothing saying what it counts ("5", "25" off a stat tile) isn't required:
    // the line may leave out a figure it can't explain.
    if (/^\s*[\d.,]+\s*$/.test(d)) continue
    const want = extractQuantities(d)
    if (want.length && !want.every(q => said.some(s => sameFigure(s, q)))) problems.push(`leaves out “${d}”`)
  }
  if (point.source !== undefined) {
    const given = extractQuantities(`${point.source} ${point.details.join(' ')}`)
    for (const q of said) if (/\d/.test(q.raw) && !given.some(g => sameFigure(q, g))) problems.push(`adds “${q.raw.trim()}”, which isn’t on the slide`)
  }
  // Written, not said: a score as "0/10" or a month as "Nov".
  const score = /(?<![$\w])\d+\/\d+(?![\w/])/.exec(t)
  if (score) problems.push(`writes a score as “${score[0]}” (say “${score[0].replace('/', ' out of ')}”)`)
  const month = /\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?(?=\s+\d)/.exec(t)
  if (month) problems.push(`abbreviates a month: “${month[0]}”`)
  // A heading's capitals carried into the middle of a sentence ("We put Five-minute meal kits…").
  const mid = t.split(/\s+/).slice(1).find(w => /^[A-Z][a-z]+-[a-z]/.test(w) || /^(Five|Four|Three|Two|One|Six|Seven|Eight|Nine|Ten|And|Our|We|Your|With|For)\b/.test(w))
  if (mid) problems.push(`has a stray capital: “${mid.replace(/[^\p{L}\p{N}’'-]+$/u, '')}”`)
  if (point.title) {
    const title = normWords(point.title)
    if (title.split(' ').length >= 3 && normWords(t).includes(title)) problems.push('reads the slide title back')
  }
  return problems
}

/** Openers a talk shouldn't lean on line after line. */
const OPENER = /^(so|now|today|next|okay|ok|alright|well|first|finally)\b/i

/** Lint every line of a talk in order: each line's own problems, plus the same opener again and again. */
export function lintTalk(lines: Array<{ point_id: string; line: string; point: LintPoint }>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const openers = new Set<string>()
  let prevStart = ''
  let run = 0
  for (const { point_id, line, point } of lines) {
    const problems = lintSpoken(line, point)
    const opener = OPENER.exec(line.trim())?.[1].toLowerCase()
    if (opener) {
      if (openers.has(opener)) problems.push(`starts with “${opener[0].toUpperCase()}${opener.slice(1)}” again`)
      openers.add(opener)
    }
    // Three lines in a row with the same first two words ("We have … We have …") read like a list.
    const two = normWords(line).split(' ').slice(0, 2).join(' ')
    run = two && two === prevStart ? run + 1 : 1
    prevStart = two
    if (run >= 3) problems.push(`starts with “${two}” like the lines before it`)
    out.set(point_id, problems)
  }
  return out
}

// ---------------------------------------------------------------------------
// Asking the model
// ---------------------------------------------------------------------------

export interface SpokenPoint {
  point_id: string
  /** Where it's from ("slide 3"). */
  ref?: string
  section: string
  /** The slide's real title, if it has one (not "Slide 4", not a title made from a point's label). */
  slide_title?: string
  label: string
  summary: string
  /** Figures to keep, as the outline shows them. */
  figures: string[]
  /** The slide's own words for this point. */
  excerpt: string
  presenter?: string
}

export interface SpokenRequest {
  title?: string
  /** Every point the lens can show, in talk order, for flow. */
  points: SpokenPoint[]
  /** The point IDs to write. */
  write: string[]
  /** Lines already settled for other points (written or the speaker's own), for flow. */
  known: Record<string, string>
}

/** point_id → the line (passed the lint), or null (tried; no good line, use the outline sentence).
 *  null overall: the call failed; nothing should be remembered. */
export type SpokenWriter = (req: SpokenRequest) => Promise<Record<string, string | null> | null>

export const lintPointOf = (p: SpokenPoint): LintPoint => ({ title: p.slide_title, details: p.figures, source: `${p.summary} ${p.excerpt}` })

/** A section title the speaker's material gave, not one made up from a label or a slide number. */
const realTitle = (s: Section) => (/^slide \d+$/i.test(s.title.trim()) || s.points.some(p => p.label.toLowerCase() === s.title.trim().toLowerCase()) ? undefined : oneLine(s.title))

/** Everything that shapes a point's line; a change to any of it writes the line again. */
export function spokenKey(title: string | undefined, p: SpokenPoint): string {
  return createHash('sha256')
    .update(JSON.stringify([SPOKEN_PROMPT_VERSION, title ?? '', p.section, p.label, p.summary, p.figures, p.excerpt]))
    .digest('hex')
    .slice(0, 32)
}

/** A figure as the slide words it, for the writer: the number as written ("8.5 million", "2025", "3.5"),
 *  with its unit only where the parser is reliable (money, percent, durations, times). The outline's
 *  display text guesses the next word as a unit ("2,025 doubls", "8.5M pcses", "3.5 lightns"). */
export function figureText(d: { text: string; quantity?: Quantity }): string {
  const q = d.quantity
  if (!q) return d.text
  if (q.kind === 'money' || q.kind === 'percent' || q.kind === 'duration' || q.kind === 'time') return formatQuantity({ ...q, negated: false }).replace(/^~/, 'about ')
  const num = /[\d][\d.,]*(?:\s*(?:million|billion|thousand|k|m|bn)\b)?/i.exec(q.raw)?.[0]
  return (q.bound === 'up_to' ? 'up to ' : q.bound === 'over' ? 'over ' : q.bound === 'about' ? 'about ' : '') + (num ?? d.text)
}
const dedupe = (xs: string[]) => [...new Set(xs)]

/** The writer's view of a talk: every point the lens can show (not furniture, not a teammate's part). */
export function spokenPoints(prepared: Prepared, team: Array<{ presenter_id: string; name: string }> = prepared.team): SpokenPoint[] {
  const name = (id?: string) => team.find(t => t.presenter_id === id)?.name
  return prepared.sections.flatMap(s =>
    !isWearerSection(prepared, s)
      ? []
      : s.points
          .filter(p => !lineSkips(prepared, s, p))
          .map(p => ({
            point_id: p.point_id,
            ref: p.sources[0]?.ref,
            section: oneLine(s.title),
            slide_title: realTitle(s),
            label: p.label,
            summary: p.summary,
            figures: dedupe(usableDetails(p).map(figureText)),
            excerpt: oneLine(p.sources[0]?.excerpt ?? ''),
            presenter: name(s.presenter_id),
          })),
  )
}

const Schema = z.object({ lines: z.array(z.object({ point_id: z.string(), line: z.string() })) })

export const SPOKEN_SYSTEM = `You write the lines a speaker sees on smart glasses during a talk. For each point, write the one sentence they will say out loud next. It works like a one-line teleprompter that follows them through the talk, so every line has to sound like that person talking to a room, not like a slide, a press release or an essay.

How people actually talk to a room:
- Speak as the presenter. Say "we" for the team or company and "I" only for the presenter's own story. Call the product by its name or "our".
- Use contractions (we're, it's, don't, that's, we've) and short, everyday words. If you wouldn't say a word to a friend across a table, don't write it.
- Put who does what up front: "We cut no-shows in half", not "A reduction in no-shows was achieved".
- One sentence, 6 to 16 words, at most 90 characters, easy to say in one breath. End with a full stop. Ask a question only if the slide asks one.
- Keep every number, unit, price, date and name as the slide gives it (the summary and excerpt show how it's worded). Every number in "figures" must appear in the line, worded the way a person says it ("8.5 million Windows PCs", "November 2025", "about three hours"). Never add a number, name, comparison or claim that isn't in the point. Plain beats impressive.
- A bare number on a slide whose meaning the slide doesn't say (a stat tile like "5 25 Systems in one view") must not be guessed at: say what the slide clearly means and leave the unclear number out.
- Say scores and dates the way people say them: "zero out of ten", "12 for 12", "30 out of 30", "November 2025" (never "0/10", "30/30" or "Nov 2025").
- Counts of one to nine things are said as words ("one cue", "two partners"), unless they're a figure with a unit ("3 hours", "$5").
- Normal sentence capitals: only the first word, names and acronyms start with a capital. Lower-case words the slide capitalized as a heading ("Five-minute meal kits" becomes "five-minute meal kits").
- Say what the slide means, the way the speaker would. Don't describe the slide ("This slide shows") and don't read its title back.
- No colons, semicolons, em dashes, en dashes or exclamation marks. No lists, no slogans, no stacked adjectives ("fast, simple and secure"), no hype.
- No setups or teasers: "Here's the thing", "The result?", "The best part?", "That's where we come in", "Picture this".
- Don't open with "So," "Now," or "Today," and don't start line after line the same way.
- Never use these words or phrases: leverage, seamless, robust, delve, unlock, empower, revolutionize, cutting-edge, game-changer, harness, elevate, streamline, synergy, landscape, journey, ever-evolving, utilize, innovative, crucial, comprehensive, "in today's", "it's not just", "not only ... but", "at the end of the day", "transform the way", "a testament", "navigate the", "dive into", "let's explore", "imagine a world".

The lines are said in order, as one continuous talk. Each line should follow the one before it naturally, the way a person moves from one thought to the next, without repeating it. Points with "write": false already have their line; use it for flow but don't return it. Return one line for every point with "write": true, with its point_id.

Examples, bad then good. Each good line says only what the bad one says:
Bad: Domino leverages a robust testing framework to ensure seamless deployments.
Good: Domino tests every change before it ships.

Bad: The company has 13 paying customers this month.
Good: We've got 13 paying customers this month.

Bad: Our solution: five-minute meal kits stored in dorm fridge lockers.
Good: We make five-minute meal kits that wait in a dorm fridge locker.

Bad: In today's fast-paced world, have you ever lost your place mid-talk?
Good: It's easy to lose your place halfway through a talk.

Bad: Unlock unparalleled insight — 5 systems, 25 rules, one view!
Good: We pull 5 systems and 25 rules into one view.

Bad: Campus Crate isn't just a meal kit; it's a game-changer for busy students.
Good: Campus Crate is a meal kit built for busy students.

Bad: The ask is for two introductions to schools that run debate clubs.
Good: We're asking for two introductions to schools with debate clubs.

Bad: Let's dive into how the platform elevates the customer journey.
Good: Let me walk you through what a customer actually sees.

Bad: Revenue: up 38% month over month, a testament to strong demand.
Good: Revenue's grown 38% month over month.

Bad: Two routine changes. Cloudflare outage.
Good: Two routine changes took Cloudflare down.`

const REDO = `Some lines broke the rules. Write each point in "redo" again, fixing every problem listed for it. Return only those points.`

/** Call the prep model for the lines; lint them; ask once more for the failures; null the rest. */
export function modelSpokenWriter(log: (l: string) => void = () => {}): SpokenWriter {
  return async req => {
    const want = new Set(req.write)
    const order = req.points.map(p => p.point_id)
    const out: Record<string, string | null> = {}
    const known = { ...req.known }
    // Runs of SPOKEN_CHUNK points to write, in talk order, each with two neighbours either side for flow.
    const ids = order.filter(id => want.has(id))
    let failed = false
    for (let i = 0; i < ids.length; i += SPOKEN_CHUNK) {
      const chunk = ids.slice(i, i + SPOKEN_CHUNK)
      const from = Math.max(0, order.indexOf(chunk[0]) - 2)
      const to = Math.min(order.length, order.indexOf(chunk[chunk.length - 1]) + 3)
      const context = req.points.slice(from, to)
      const lines = await ask(req.title, context, new Set(chunk), known, null, log)
      if (!lines) {
        failed = true
        continue
      }
      const problems = lintAll(context, { ...known, ...lines })
      const bad = chunk.filter(id => !lines[id] || (problems.get(id) ?? []).length)
      for (const id of chunk) if (lines[id] && !bad.includes(id)) known[id] = out[id] = lines[id]
      if (bad.length) {
        const redo = bad.map(id => ({ point_id: id, line: lines[id] ?? '', problems: lines[id] ? problems.get(id)! : ['missing'] }))
        log(`[spoken] ${bad.length} of ${chunk.length} lines broke the rules; asking once more`)
        const again = await ask(req.title, context, new Set(bad), known, redo, log)
        // The second call failed outright: leave these out (not null), so nothing is cached for them
        // and a restart asks again. Only a line that broke the rules twice is remembered as null.
        if (!again) continue
        const recheck = lintAll(context, { ...known, ...again })
        for (const id of bad) {
          const ok = again[id] && !(recheck.get(id) ?? []).length
          out[id] = ok ? again[id] : null
          if (ok) known[id] = again[id]
        }
      }
    }
    if (failed && Object.keys(out).length === 0) return null
    return out
  }
}

function lintAll(context: SpokenPoint[], lines: Record<string, string>): Map<string, string[]> {
  return lintTalk(context.filter(p => lines[p.point_id]).map(p => ({ point_id: p.point_id, line: lines[p.point_id], point: lintPointOf(p) })))
}

async function ask(
  title: string | undefined,
  context: SpokenPoint[],
  write: Set<string>,
  known: Record<string, string>,
  redo: Array<{ point_id: string; line: string; problems: string[] }> | null,
  log: (l: string) => void,
): Promise<Record<string, string> | null> {
  const user = JSON.stringify({
    talk_title: title ?? null,
    points: context.map(p => ({
      point_id: p.point_id,
      slide: p.ref ?? null,
      section: p.section,
      presenter: p.presenter ?? null,
      label: p.label,
      summary: p.summary,
      figures: p.figures,
      slide_text: p.excerpt.slice(0, 300),
      write: write.has(p.point_id),
      ...(known[p.point_id] && !write.has(p.point_id) ? { line: known[p.point_id] } : {}),
    })),
    ...(redo ? { redo } : {}),
  })
  const res = await callStructured({
    schema: Schema,
    name: 'spoken_lines',
    system: redo ? `${SPOKEN_SYSTEM}\n\n${REDO}` : SPOKEN_SYSTEM,
    user,
    effort: 'medium',
    purpose: 'prep',
    timeoutMs: 90_000,
  })
  if (!res.output) {
    log(`[spoken] ${res.provider}/${res.model} failed: ${res.error} (${res.ms} ms); the outline sentence stays`)
    return null
  }
  log(`[spoken] ${res.provider}/${res.model}: ${res.output.lines.length} lines in ${res.ms} ms${redo ? ' (second try)' : ''}`)
  const out: Record<string, string> = {}
  for (const l of res.output.lines) if (write.has(l.point_id) && l.line.trim()) out[l.point_id] = oneLine(l.line)
  return out
}

/**
 * Remembers lines on disk per point (by spokenKey and `key`, the provider and model), the way
 * cachedExtractor remembers extractions: a restart or an unchanged point never asks the model again.
 * A point the model couldn't write well is remembered too (as null), until the prompt version changes.
 */
export function cachedSpokenWriter(dir: string, key: string, inner: SpokenWriter, log: (l: string) => void = () => {}): SpokenWriter {
  const fileOf = (p: SpokenPoint, title?: string) => join(dir, `spoken-${createHash('sha256').update(`${key}|${spokenKey(title, p)}`).digest('hex').slice(0, 32)}.json`)
  return async req => {
    const byId = new Map(req.points.map(p => [p.point_id, p]))
    const out: Record<string, string | null> = {}
    const miss: string[] = []
    for (const id of req.write) {
      const p = byId.get(id)
      if (!p) continue
      try {
        out[id] = (JSON.parse(readFileSync(fileOf(p, req.title), 'utf8')) as { line: string | null }).line
      } catch {
        miss.push(id)
      }
    }
    if (miss.length < req.write.length) log(`[spoken] ${req.write.length - miss.length} lines from cache`)
    if (!miss.length) return out
    const known = { ...req.known }
    for (const [id, line] of Object.entries(out)) if (line) known[id] = line
    const fresh = await inner({ ...req, write: miss, known })
    if (!fresh) return Object.keys(out).length ? out : null
    try {
      mkdirSync(dir, { recursive: true })
      for (const id of miss) {
        if (!(id in fresh)) continue
        const file = fileOf(byId.get(id)!, req.title)
        writeFileSync(`${file}.tmp`, JSON.stringify({ line: fresh[id] }))
        renameSync(`${file}.tmp`, file)
      }
    } catch (err) {
      log(`[spoken] couldn't cache lines: ${String(err)}`)
    }
    return { ...out, ...fresh }
  }
}
