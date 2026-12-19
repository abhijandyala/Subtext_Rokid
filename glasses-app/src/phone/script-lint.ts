// The "Sounds written" check on the Script screen (script-screen.ts): what makes a line sound written or
// machine-made rather than said. It is the speech service's anti-AI lint for written lines
// (speech-service/src/prep/spoken.ts lintSpoken and lintTalk), the rules that need nothing but the words:
// the same banned words, phrases, setups and slide talk (WRITTEN, a copy of its BANNED, kept equal by
// script-lint.test.ts), dashes, semicolons, colons, exclamation marks, ellipses, lists, more than one
// sentence, more than 16 words, and the same opener again and again. Not here: figures kept or added and a slide title read back
// (they need the slide), and the server's own floor of 4 words and its full stop (a speaker's short line
// is fine). The speaker can always keep their line; this only says why it may not sound like them.

/** Words and phrases that make a line sound machine-written or like marketing copy. A copy of the speech
 *  service's BANNED (spoken.ts): the test fails if the two differ. */
export const WRITTEN: Array<[RegExp, string]> = [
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

/** The banned names, for the list a person reads ("leverage", "seamless", …). */
export const WRITTEN_WORDS = WRITTEN.map(([, name]) => name).filter((n, i, all) => all.indexOf(n) === i)

/** More words than this is hard to say in one breath off a lens (speech-service SPOKEN_MAX_WORDS). */
export const MAX_SPOKEN_WORDS = 16

export type LintRule = 'word' | 'setup' | 'slide' | 'dash' | 'semicolon' | 'colon' | 'exclaim' | 'ellipsis' | 'list' | 'long' | 'sentences' | 'opener'
export interface LintHit {
  rule: LintRule
  /** Short, for the chip: "long dash", "19 words", "“leverage”". */
  reason: string
}

/** Words as the server counts them: whatever stands between spaces. */
export function spokenWords(line: string): number {
  return line.trim().split(/\s+/).filter(Boolean).length
}

/** The words a listener would hear as the tell: what matched, or the rule's name when that runs long or
 *  spans a sentence ("not only … but"). */
const quoted = (matched: string, name: string) => `“${matched.length <= 24 && !name.includes('…') ? matched.toLowerCase() : name}”`

/** Every reason one line sounds written, in a fixed order (words, punctuation, shape). Empty: it reads as said. */
export function lintLine(line: string): LintHit[] {
  const t = line.replace(/\s+/g, ' ').trim()
  if (!t) return []
  const hits: LintHit[] = []
  for (const [re, name] of WRITTEN) {
    const m = re.exec(t)
    if (m) hits.push({ rule: name === 'setup' || name === 'filler' ? 'setup' : name === 'slide talk' ? 'slide' : 'word', reason: quoted(m[0].replace(/[\s,.:!?—–]+$/, ''), name) })
  }
  // Any long or en dash, or a hyphen with spaces round it ("--" too, as a phone keyboard types it).
  if (/[—–]/.test(t) || /\s-\s/.test(t) || /--/.test(t)) hits.push({ rule: 'dash', reason: 'long dash' })
  if (t.includes(';')) hits.push({ rule: 'semicolon', reason: 'semicolon' })
  // A colon that isn't a time or a ratio ("9:30", "3:1").
  if (/:(?!\d)/.test(t)) hits.push({ rule: 'colon', reason: 'colon' })
  if (t.includes('!')) hits.push({ rule: 'exclaim', reason: 'exclamation mark' })
  if (/…|\.\.\./.test(t)) hits.push({ rule: 'ellipsis', reason: 'trails off' })
  if (/^\s*(?:[-•*]|\d+[.)])\s/.test(t) || (t.match(/,/g) ?? []).length >= 4) hits.push({ rule: 'list', reason: 'reads like a list' })
  const n = spokenWords(t)
  if (n > MAX_SPOKEN_WORDS) hits.push({ rule: 'long', reason: `${n} words` })
  if (/[.?!]["”’)]?\s+["“‘(]?[A-Z]/.test(t)) hits.push({ rule: 'sentences', reason: 'two sentences' })
  return hits
}

/** Openers a talk shouldn't lean on line after line (speech-service lintTalk). */
const OPENER = /^(so|now|today|next|okay|ok|alright|well|first|finally)\b/i
const normWords = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Every line of a talk in order: each line's own reasons, plus the same opener again and again (the second
 *  "So," and after), and a third line in a row starting with the same two words. `judged` false: the line
 *  counts for the openers but isn't flagged (the speaker's own script). */
export function lintScript(lines: Array<{ text: string; judged: boolean }>): LintHit[][] {
  const openers = new Set<string>()
  let prevStart = ''
  let run = 0
  return lines.map(({ text, judged }) => {
    const hits = judged ? lintLine(text) : []
    const opener = OPENER.exec(text.trim())?.[1].toLowerCase()
    if (opener) {
      if (judged && openers.has(opener)) hits.push({ rule: 'opener', reason: `“${opener[0].toUpperCase()}${opener.slice(1)}” again` })
      openers.add(opener)
    }
    const two = normWords(text).split(' ').slice(0, 2).join(' ')
    run = two && two === prevStart ? run + 1 : 1
    prevStart = two
    if (judged && run >= 3) hits.push({ rule: 'opener', reason: 'starts like the lines before' })
    return hits
  })
}

/** The chip's words, or null when the line reads as said: "long dash", "“leverage” · 19 words". */
export function soundsWritten(line: string): string | null {
  const hits = lintLine(line)
  return hits.length ? hits.map(x => x.reason).join(' · ') : null
}

/** One plain sentence on how to fix what the check found (shown under the chip while editing). */
export function lintAdvice(hits: LintHit[]): string | null {
  if (!hits.length) return null
  switch (hits[0].rule) {
    case 'word':
      return 'Try the word you’d use talking to a friend.'
    case 'setup':
      return 'Skip the build-up and say the point itself.'
    case 'slide':
      return 'Say what it means, not what the slide shows.'
    case 'dash':
    case 'semicolon':
    case 'colon':
      return 'Say it as one plain sentence, with a comma if it needs a pause.'
    case 'exclaim':
      return 'Say it calmly and end with a full stop.'
    case 'ellipsis':
      return 'Finish the thought and end with a full stop.'
    case 'list':
      return 'Say the one thing that matters most here.'
    case 'long':
      return `Keep it to ${MAX_SPOKEN_WORDS} words or fewer, so it fits one breath.`
    case 'sentences':
      return 'Keep it to one sentence, the next thing you’ll say.'
    case 'opener':
      return 'Start it a different way from the lines before.'
  }
}
