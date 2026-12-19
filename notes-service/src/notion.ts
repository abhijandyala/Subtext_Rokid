// P12: "Save to Notion" (PRD p.27, the AI Assistants & Work track), only when the speaker presses it.
// The integration token stays on this service (NOTION_TOKEN); pages go under one page the speaker
// shared with the integration (NOTION_PARENT_PAGE_ID). Notion API 2026-03-11: POST /v1/pages with
// up to 100 blocks, then PATCH /v1/blocks/{id}/children for the rest; 2000 characters per text.

export const NOTION_VERSION = '2026-03-11'
export interface NotionConfig {
  token: string
  parentPageId: string
  /** Tests point this at a fake. */
  apiRoot?: string
}
type Block = Record<string, unknown>

export class NotionError extends Error {}

/** A page ID from what people paste: a Notion link (with or without ?pvs=…), a dashed UUID or the bare ID. */
export function notionPageId(input: string): string {
  const s = input.trim().split(/[?#]/)[0].replace(/-/g, '')
  return /([0-9a-f]{32})$/i.exec(s)?.[1] ?? input.trim()
}

/** Rich text, split into Notion's 2000-character pieces (at most 100 per block). */
const rich = (s: string) => {
  const out: Array<Record<string, unknown>> = []
  for (let i = 0; i < s.length && out.length < 100; i += 2000) out.push({ type: 'text', text: { content: s.slice(i, i + 2000) } })
  return out.length ? out : [{ type: 'text', text: { content: '' } }]
}
const block = (type: string, s: string): Block => ({ object: 'block', type, [type]: { rich_text: rich(s) } })
export const h2 = (s: string) => block('heading_2', s)
export const h3 = (s: string) => block('heading_3', s)
export const p = (s: string) => block('paragraph', s)
export const li = (s: string) => block('bulleted_list_item', s)

/** Create a page under the configured parent; returns its URL. Long pages are appended in batches. */
export async function createPage(cfg: NotionConfig, title: string, blocks: Block[]): Promise<{ id: string; url: string }> {
  const root = (cfg.apiRoot ?? 'https://api.notion.com').replace(/\/$/, '')
  const call = async (method: string, path: string, body: unknown) => {
    const res = await fetch(`${root}${path}`, {
      method,
      headers: { authorization: `Bearer ${cfg.token}`, 'notion-version': NOTION_VERSION, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null)
    if (!res) throw new NotionError('Notion didn’t answer. Check this laptop’s connection.')
    const json = (await res.json().catch(() => ({}))) as Record<string, any>
    if (res.status === 401) throw new NotionError('Notion refused the token. Check NOTION_TOKEN in notes-service/.env.')
    if (res.status === 404 || res.status === 403) throw new NotionError('Notion can’t see the parent page. Share it with the integration (••• → Connections), and check NOTION_PARENT_PAGE_ID.')
    if (!res.ok) throw new NotionError(`Notion said ${res.status}${json.message ? `: ${String(json.message).slice(0, 160)}` : ''}`)
    return json
  }
  const page = await call('POST', '/v1/pages', {
    parent: { type: 'page_id', page_id: cfg.parentPageId },
    properties: { title: { title: rich(title.slice(0, 2000)) } },
    children: blocks.slice(0, 100),
  })
  for (let i = 100; i < blocks.length; i += 100) await call('PATCH', `/v1/blocks/${page.id}/children`, { children: blocks.slice(i, i + 100) })
  return { id: String(page.id), url: String(page.url ?? '') }
}

// ── the review page. Wording and grouping match the phone's review screen
//    (glasses-app/src/phone/review.ts and phone/format.ts), so a pitch reads the same in both. ──

/** A local copy of the contract's ReviewItem (glasses-app/src/contract/events.ts). Old stored reviews have no `kind`. */
export interface ReviewItem {
  text: string
  at_ms?: number
  utterance_ids?: string[]
  sources?: Array<{ source_id: string; revision?: number; ref: string; excerpt?: string }>
  kind?: 'skipped' | 'figure_missing' | 'wrong' | 'answered' | 'open' | 'covered' | 'figure' | 'back_on_track'
  point_id?: string
  section_id?: string
  section_title?: string
  label?: string
  summary?: string
  touched?: boolean
  said?: string
  says?: string
  repeat?: number
  fixed_ms?: number
  asked_ms?: number
  answered_ms?: number
  question_id?: string
  presenter?: string
}
/** A local copy of the contract's pacing entry. Old stored reviews have no `status`. */
export interface PacingEntry {
  section_id: string
  title: string
  planned_s?: number
  actual_s: number
  ref?: string
  source_id?: string
  presenter?: string
  start_ms?: number
  end_ms?: number
  qa_s?: number
  status?: 'spoken' | 'skipped' | 'not_reached'
}
interface Gap { from_ms: number; to_ms: number; reason: string }
interface Line { start_ms: number; speaker: string; text: string }
export interface DebriefNote { sender_name: string; text: string; state: string; revision?: number }

/** A moment in the pitch, m:ss rounded down: "0:09", "1:05". */
export const moment = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
/** A length of time in text: "38 s" under a minute, otherwise "1:05". */
export const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s} s` : moment(s * 1000)
}
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
/** An all-caps title in sentence case; anything else as written. */
const sentenceCase = (t: string) => {
  const letters = t.replace(/[^A-Za-z]/g, '')
  if (!letters || letters !== letters.toUpperCase()) return t
  const lower = t.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}
/** A section title for reading: sentence case, no trailing period or colon. */
export const titleText = (t: string) => sentenceCase(oneLine(t)).replace(/\s*[.:]\s*$/, '')
const same = (a: string | undefined, b: string | undefined) => !!a && !!b && titleText(a).toLowerCase() === titleText(b).toLowerCase()
/** Where a source points, for people: "Slide 3", "Paragraph 2", "Your correction". */
export function refLabel(src: { source_id?: string; ref: string }): string {
  if (src.source_id === 'correction') return 'Your correction'
  const r = oneLine(src.ref)
  let m: RegExpExecArray | null
  if ((m = /^slide (\d+)/i.exec(r))) return `Slide ${m[1]}`
  if ((m = /^para(?:graph)? (\d+)/i.exec(r))) return `Paragraph ${m[1]}`
  if ((m = /^page (\d+)/i.exec(r))) return `Page ${m[1]}`
  if ((m = /^speaker notes (\d+)/i.exec(r))) return `Your notes for slide ${m[1]}`
  return r.charAt(0).toUpperCase() + r.slice(1)
}
/** "Slide 1 · Test a change" when the section is a slide, otherwise just its title. */
const sectionHeading = (title: string, ref?: string) => (ref && /^slide/i.test(ref.trim()) ? `${refLabel({ ref })} · ${titleText(title)}` : titleText(title))

/** Gap reasons in plain words. Duplicated from GAP_REASONS in glasses-app/src/phone/format.ts: keep both in step. */
const GAP_REASONS: Record<string, string> = {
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
const gapReason = (reason: string) => GAP_REASONS[reason] ?? 'Audio lost'
export const gapText = (g: Gap) => (g.to_ms - g.from_ms < 1000 ? `Audio stopped here · ${gapReason(g.reason)}.` : `No audio for ${duration(g.to_ms - g.from_ms)} · ${gapReason(g.reason)}.`)

/** Unreached sections in a few words: "Slides 2–15" when every one is a slide of the same deck, in order (a slide
 *  between them with no section of its own wasn't reached either), otherwise "13 sections". Same rule as
 *  unreachedRange in glasses-app/src/phone/format.ts. */
export function unreachedRange(entries: Array<Pick<PacingEntry, 'ref' | 'source_id'>>): string {
  const n = entries.length
  const slides = entries.map(e => Number(/^slide (\d+)/i.exec(oneLine(e.ref ?? ''))?.[1] ?? NaN))
  const oneDeck = new Set(entries.map(e => e.source_id ?? '')).size <= 1
  const inOrder = slides.every((x, i) => Number.isFinite(x) && (i === 0 || x > slides[i - 1]))
  if (n && oneDeck && inOrder) return n === 1 ? `Slide ${slides[0]}` : `Slides ${slides[0]}–${slides[n - 1]}`
  return `${n} section${n === 1 ? '' : 's'}`
}

const WHO: Record<string, string> = { wearer: 'You', other: 'Someone else', uncertain: 'Unclear' }
/** Teammates' note states, as the phone shows them. */
const NOTE_STATE: Record<string, string> = {
  received: 'not sent to glasses',
  pending: 'not sent to glasses',
  delivered: 'reached the glasses',
  shown: 'shown',
  hidden: 'shown, then hidden',
  spoken: 'said',
  withdrawn: 'taken back',
  expired: 'not shown in time',
  rejected: 'not delivered',
}
/** Old stored reviews quote with straight quotes; show them curly. */
const curly = (s: string) => s.replace(/"([^"]*)"/g, '“$1”')
const joinDot = (...parts: Array<string | null | undefined | false>) => parts.filter(Boolean).join(' · ')
const firstRef = (i: ReviewItem) => (i.sources?.[0] ? refLabel(i.sources[0]) : null)
const at = (ms: number | undefined) => (ms === undefined ? null : moment(ms))

/** One skipped point: "Label: summary", or just one of them when they repeat each other or the section title. */
function pointText(i: ReviewItem): string {
  if (!i.label) return i.text
  const main = i.summary && same(i.label, i.section_title) ? i.summary : !i.summary || same(i.summary, i.label) ? i.label : `${i.label}: ${i.summary}`
  return i.touched ? `${main} (You mentioned this but didn’t fully say it.)` : main
}
/** Skipped points grouped by section, each group under its heading. Kind-less items ("Title · Label") split on the last " · ". */
function skippedBlocks(items: ReviewItem[]): Block[] {
  const loose: string[] = []
  const groups = new Map<string, { heading: string; rows: Array<{ text: string; last: boolean }> }>()
  for (const i of items) {
    let heading: string | null = null
    let text = i.text
    if (i.kind) {
      if (i.section_title) heading = sectionHeading(i.section_title, i.sources?.[0]?.ref)
      text = pointText(i)
    } else {
      const cut = i.text.lastIndexOf(' · ')
      if (cut > 0) {
        heading = sectionHeading(i.text.slice(0, cut), i.sources?.[0]?.ref)
        text = i.text.slice(cut + 3)
      }
    }
    if (heading === null) {
      loose.push(text)
      continue
    }
    const key = i.kind && i.section_id ? `id:${i.section_id}` : `title:${heading}`
    const g = groups.get(key) ?? { heading, rows: [] }
    g.rows.push({ text, last: !!i.touched })
    groups.set(key, g)
  }
  return [
    ...loose.map(li),
    ...[...groups.values()].flatMap(g => [h3(g.heading), ...[...g.rows.filter(r => !r.last), ...g.rows.filter(r => r.last)].map(r => li(r.text))]),
  ]
}
function wrongText(i: ReviewItem): string {
  if (!i.kind || i.said === undefined || i.says === undefined) return curly(i.text)
  const src = i.sources?.[0]
  return `You said “${i.said}”. ${src ? refLabel(src) : 'Your material'} says ${i.says}.${(i.repeat ?? 1) > 1 ? ` You said it ${i.repeat} times.` : ''}${i.fixed_ms !== undefined ? ` You fixed it at ${moment(i.fixed_ms)}.` : ''}`
}
/** A left-out figure: "You left out 48 hours (First customer)." For a teammate's part: "Left out …". */
function figureText(i: ReviewItem, teammate = false): string {
  return i.kind && i.says !== undefined && i.label ? `${teammate ? 'Left' : 'You left'} out ${i.says} (${oneLine(i.label)}).` : curly(i.text)
}
/** "Back to your talk 2 s later." from a back_on_track item's text. */
function backText(b: ReviewItem): string {
  if (/^Went straight back/i.test(b.text)) return 'Went straight back to your talk.'
  const secs = /^Back to your talk (\d+) s/i.exec(b.text)?.[1]
  return secs ? `Back to your talk ${secs} s later.` : b.text
}

// ── reviews stored before kinds (before Dec 19) carry only text, in the old wording ("Picked up “…” 4 s after the
//    cue.", "You said "…" at 00:11; slide 3 says …", "Title · Label"). Read that wording back into the new fields,
//    so an old pitch reads like a new one. Text that doesn't match an old pattern is left as it is. ──

type Status = NonNullable<PacingEntry['status']>
/** Slide furniture, not something to say (the hackathon, the website, a QR code). Same pattern as FURNITURE_LABEL in
 *  glasses-app/src/phone/format.ts; old reviews weren't filtered on the server. */
const FURNITURE_LABEL = /\b(hackathon|website|url|link|track|qr|contact|event)\b/i
const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const afterLastDot = (s: string) => (s.lastIndexOf(' · ') < 0 ? s : s.slice(s.lastIndexOf(' · ') + 3))
const oldClock = (mm: string, ss: string) => (Number(mm) * 60 + Number(ss)) * 1000
const oldQuestionId = (q: string) => `old:${q}`

/** Old pacing has no status: a section with no time before the last one with time was skipped; after it, not reached. */
function statusesOf(pacing: PacingEntry[]): Map<PacingEntry, Status> {
  const old = pacing.every(e => !e.status)
  const lastSpoken = pacing.reduce((k, e, i) => (e.actual_s > 0 ? i : k), -1)
  return new Map(pacing.map((e, i): [PacingEntry, Status] => [e, e.status ?? (e.actual_s > 0 ? 'spoken' : old && i > lastSpoken ? 'not_reached' : 'skipped')]))
}

function upgradeStrength(i: ReviewItem): ReviewItem {
  if (i.kind) return i
  let m: RegExpExecArray | null
  if ((m = /^Picked up “(.+)” (?:right after|(\d+) s after) the cue\.$/.exec(i.text))) {
    const label = capFirst(titleText(afterLastDot(m[1])))
    const when = !m[2] || m[2] === '0' ? 'right' : `${m[2]} s`
    return { ...i, kind: 'covered', label, text: `Covered “${label}” ${when} after the glasses showed it.` }
  }
  if ((m = /^Said the exact figure: (.+) \((.+)\)\.$/.exec(i.text))) {
    const [, says, label] = m
    const inFigure = label.toLowerCase().split(/\s+/).every(w => says.toLowerCase().includes(w))
    return { ...i, kind: 'figure', label, says, text: inFigure ? `Gave the exact figure: ${says}.` : `Gave the exact figure for “${label}”: ${says}.` }
  }
  if ((m = /^Back to your talk (\d+) s after answering “(.+)”\.?$/.exec(i.text))) {
    const text = m[1] === '0' ? `Went straight back to your talk after answering “${m[2]}”.` : `Back to your talk ${m[1]} s after answering “${m[2]}”.`
    return { ...i, kind: 'back_on_track', question_id: oldQuestionId(m[2]), text }
  }
  return i
}
function upgradeAnswered(i: ReviewItem): ReviewItem {
  const m = i.kind ? null : /^“(.+)” · answered at (\d+):(\d\d)$/.exec(i.text)
  if (!m) return i
  const answered_ms = oldClock(m[2], m[3])
  const times = i.at_ms === undefined ? `Answered ${moment(answered_ms)}.` : `Asked ${moment(i.at_ms)}, answered ${moment(answered_ms)}.`
  return { ...i, kind: 'answered', question_id: oldQuestionId(m[1]), asked_ms: i.at_ms, answered_ms, text: `“${m[1]}” ${times}` }
}
function upgradeOpen(i: ReviewItem): ReviewItem {
  const m = i.kind ? null : /^“(.+)” · (deferred and not answered later|not answered)$/.exec(i.text)
  if (!m) return i
  return { ...i, kind: 'open', asked_ms: i.at_ms, text: `“${m[1]}” ${m[2] === 'not answered' ? 'Not answered.' : 'You said you’d come back to this, but didn’t.'}` }
}
function upgradeMissed(i: ReviewItem, sections: Map<string, PacingEntry>): ReviewItem {
  if (i.kind) return i
  let m: RegExpExecArray | null
  if ((m = /^You said "(.*)" at \d+:\d\d; (.+?) says (.+?)\.?$/.exec(i.text))) {
    const sources = i.sources?.length ? i.sources : [{ source_id: '', ref: m[2] }]
    return { ...i, kind: 'wrong', said: m[1], says: m[3], sources }
  }
  if ((m = /^(.+) · (.+) wasn['’]t said\.?$/.exec(i.text))) return { ...i, kind: 'figure_missing', label: m[1], says: m[2] }
  const cut = i.text.lastIndexOf(' · ')
  if (cut <= 0) return i
  const title = i.text.slice(0, cut)
  const sec = sections.get(oneLine(title))
  return { ...i, kind: 'skipped', section_id: sec?.section_id, section_title: title, label: i.text.slice(cut + 3) }
}
/** Old reviews listed every point after the pitch stopped as missed, and slide furniture too. Keep the ones that
 *  were really skipped: in a section that was reached, and not furniture (outside the last section, the closing ask). */
function reallySkipped(i: ReviewItem, statuses: Map<PacingEntry, Status>, pacing: PacingEntry[]): boolean {
  const sec = i.section_id ? pacing.find(e => e.section_id === i.section_id) : undefined
  if (!sec) return true
  if (statuses.get(sec) === 'not_reached') return false
  return sec === pacing.at(-1) || !FURNITURE_LABEL.test(i.label ?? '')
}

/** The session review as a page, with the phone's headings: what went well, numbers to check, skipped points,
 *  questions, time by section, teammates' parts, teammates' notes, the transcript. */
export function debriefBlocks(review: Record<string, any>, notes: DebriefNote[], opts: { duration_ms?: number } = {}): Block[] {
  const r = (review.review ?? {}) as Record<string, unknown>
  const list = (k: string) => (Array.isArray(r[k]) ? (r[k] as ReviewItem[]) : [])
  const pacing = (Array.isArray(r.pacing) ? r.pacing : []) as PacingEntry[]
  const gaps = (Array.isArray(review.gaps) ? review.gaps : []) as Gap[]
  const lines = (Array.isArray(review.transcript) ? review.transcript : []) as Line[]

  const noteBlocks = [
    h2('Teammates’ notes'),
    ...(notes.length
      ? notes.map(n => li(`${n.text} (${joinDot(n.sender_name, NOTE_STATE[n.state] ?? n.state, (n.revision ?? 1) > 1 && (n.revision === 2 ? 'edited once' : `edited ${(n.revision ?? 1) - 1} times`))})`))
      : [p('No notes from teammates.')]),
  ]

  // Nothing heard: judged on transcript lines only, never on gaps.
  if (!lines.length) {
    let line: string
    if (gaps.length) {
      const longest = gaps.reduce((a, b) => (b.to_ms - b.from_ms > a.to_ms - a.from_ms ? b : a))
      line = `Audio was lost from ${moment(gaps[0].from_ms)} to ${moment(gaps.at(-1)!.to_ms)} (${gapReason(longest.reason)}), so there’s nothing to review.`
    } else line = `The mic didn’t pick up any speech${opts.duration_ms ? ` in these ${moment(opts.duration_ms)}` : ''}. Check the mic, then try again.`
    return [h2('Nothing heard'), p(line), ...noteBlocks]
  }

  const statuses = statusesOf(pacing)
  const status = (e: PacingEntry) => statuses.get(e)!
  const byTitle = new Map(pacing.map(e => [oneLine(e.title), e]))
  const missed = list('missed_points').flatMap(i => {
    if (i.kind) return [i]
    const up = upgradeMissed(i, byTitle)
    return up.kind !== 'skipped' || reallySkipped(up, statuses, pacing) ? [up] : []
  })
  const isWrong = (i: ReviewItem) => (i.kind ? i.kind === 'wrong' : /^You said ["“]/.test(i.text))
  const isFigure = (i: ReviewItem) => (i.kind ? i.kind === 'figure_missing' : / wasn['’]t said\.?$/.test(i.text))
  const wrong = missed.filter(isWrong)
  const figures = missed.filter(i => !isWrong(i) && isFigure(i))
  const skipped = missed.filter(i => !isWrong(i) && !isFigure(i))
  const strengths = list('strengths').map(upgradeStrength)
  const good = strengths.filter(i => i.kind !== 'back_on_track')
  const back = strengths.filter(i => i.kind === 'back_on_track')
  const used = new Set<ReviewItem>()
  const answered = list('answered_questions').map(upgradeAnswered).map(q => {
    const b = q.question_id ? back.find(x => x.question_id === q.question_id) : undefined
    if (b) used.add(b)
    // Answered items with a kind already carry their times in the text.
    return li(`${q.kind === 'answered' ? q.text : joinDot(at(q.asked_ms ?? q.at_ms), q.text)}${b ? ` ${backText(b)}` : ''}`)
  })
  const open = list('open_questions').map(upgradeOpen).map(q => li(joinDot(at(q.asked_ms ?? q.at_ms), q.text)))
  const questions = [...open, ...answered, ...back.filter(b => !used.has(b)).map(b => li(joinDot(at(b.at_ms), b.text)))]

  const reached = pacing.filter(e => status(e) !== 'not_reached')
  const unreached = pacing.filter(e => status(e) === 'not_reached')
  const unreachedPlanned = unreached.reduce((s, e) => s + (e.planned_s ?? 0), 0)
  const sectionRow = (e: PacingEntry) => {
    const name = joinDot(sectionHeading(e.title, e.ref), e.presenter)
    if (status(e) === 'skipped') return li(`${name}: skipped`)
    const spent = duration(e.actual_s * 1000)
    return li(e.planned_s ? `${name}: ${spent} of ${duration(e.planned_s * 1000)} (${e.actual_s > e.planned_s ? 'over' : 'in time'})` : `${name}: ${spent} (no plan)`)
  }

  const team = list('teammate_missed')
  const byPresenter = new Map<string, ReviewItem[]>()
  for (const i of team) byPresenter.set(i.presenter ?? 'A teammate', [...(byPresenter.get(i.presenter ?? 'A teammate') ?? []), i])

  const hasSpeakers = lines.some(l => l.speaker === 'wearer' || l.speaker === 'other')
  const rows = [...lines.map(l => ({ at: l.start_ms, order: 0, line: l })), ...gaps.map(g => ({ at: g.from_ms, order: 1, gap: g }))].sort((a, b) => a.at - b.at || a.order - b.order)
  let lastWho: string | undefined
  const transcript = rows.map(x => {
    if (!('line' in x) || !x.line) return p(`${moment(x.at)} · ${gapText((x as { gap: Gap }).gap)}`)
    const who = hasSpeakers && x.line.speaker !== lastWho ? (WHO[x.line.speaker] ?? x.line.speaker) : null
    lastWho = x.line.speaker
    return p(joinDot(moment(x.at), who, x.line.text))
  })

  return [
    h2('What went well'),
    ...(good.length ? good.map(i => li(joinDot(at(i.at_ms), firstRef(i), i.text))) : [p('Nothing listed.')]),
    h2('Numbers to check'),
    ...(wrong.length || figures.length ? [...wrong.map(i => li(joinDot(at(i.at_ms), wrongText(i)))), ...figures.map(i => li(joinDot(firstRef(i), figureText(i))))] : [p('None.')]),
    ...(skipped.length ? [h2('Skipped points'), ...skippedBlocks(skipped)] : []),
    h2('Questions'),
    ...(questions.length ? questions : [p('No questions.')]),
    h2('Time by section'),
    ...(pacing.length ? reached.map(sectionRow) : [p('No sections planned.')]),
    ...(unreached.length ? [p(`Not reached: ${unreachedRange(unreached)}${unreachedPlanned > 0 ? ` (${duration(unreachedPlanned * 1000)} planned)` : ''}.`)] : []),
    ...(team.length ? [h2('Teammates’ parts'), ...[...byPresenter].flatMap(([who, items]) => [h3(`${who} didn’t cover`), ...items.map(i => li(i.kind === 'figure_missing' ? figureText(i, true) : pointText(i)))])] : []),
    ...noteBlocks,
    h2('Transcript'),
    ...transcript,
    ...(gaps.length ? [p('Subtext never fills a gap with guesses from your slides.')] : []),
  ]
}

/** The talk's decided facts (conflicts and fixed points) as a page. */
export function factsBlocks(facts: Array<{ what: string; decision: string; where: string }>): Block[] {
  return [h2('Decided facts'), ...(facts.length ? facts.map(f => li(`${f.what}: ${f.decision} (${f.where})`)) : [p('Nothing decided yet.')]), p('Saved from Speaking Cues. These decisions take priority over every source for this talk.')]
}
