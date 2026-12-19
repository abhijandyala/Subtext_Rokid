// The Script screen's rules (script-screen.ts draws them): the lines the lens will show, in order, grouped
// by slide; where each came from; the speaker's pending edits shown at once; what an edit may be; and the
// correction an edit sends. Pure, so it is tested without a DOM.
import type { Correction, PrepView, SourceRefView } from './api'
import { sectionHeading } from './format'
import { lintScript, type LintHit } from './script-lint'

type Section = NonNullable<PrepView['prep']>['sections'][number]
type Point = Section['points'][number]
export type LineSource = NonNullable<Point['line_source']>

/** The longest line the lens takes (about two rows; speech-service SCRIPT_LINE_MAX). */
export const LINE_MAX = 90

/** Where a line came from, as the speaker reads it. */
export const SOURCE_TAGS: Record<LineSource, string> = {
  yours: 'Your edit',
  script: 'From your script',
  written: 'Written from your slides',
  outline: 'From the outline',
}

export interface ScriptItem {
  /** 0-based place in the whole script. */
  index: number
  point_id: string
  section_id: string
  /** "Slide 3 · Traction" (the section's heading). */
  heading: string
  /** What the lens shows: the line, or the summary when the service sent no line (older service). */
  text: string
  /** Where the line came from; null when there is no line yet (the summary stands in). */
  source: LineSource | null
  /** The quiet tag: "Your edit", "From your script", … or null with no line. */
  tag: string | null
  /** The speaker's newest edit of this point, when it is a changed line (its status says Saved / Sent / In use). */
  edit: Correction | null
  /** The speaker asked for the written line back and the service hasn't sent it yet: `undo` is that request
   *  (its status pill), and the line shown is still their old edit. */
  undo: Correction | null
  /** The small label over the line on the lens: "NEXT · SLIDE 3", "SCRIPT · PARA 4". */
  label: string
  /** Why it sounds written (script-lint.ts); empty when it reads as said. Not checked for the speaker's script. */
  lint: LintHit[]
  /** The written line under the speaker's edit, when the service still sends it (for "Back to written line"). */
  before: string | null
}

export interface ScriptGroup {
  section_id: string
  heading: string
  items: ScriptItem[]
}

export interface Script {
  groups: ScriptGroup[]
  /** Every line in order (the groups flattened). */
  items: ScriptItem[]
  /** Points the speaker stopped using: the lens skips them. */
  removed: number
  /** Some points have no line: the service is older than lines (summaries stand in). */
  missing: number
  /** Points the lens never shows as a line (slide furniture like a website, or a teammate's part): the
   *  service sends no line for them. Only counted when the service sends lines at all. */
  offLens: number
}

/** The newest decision on a point (by version), whatever it was. */
export function latestPointCorrection(corrections: Correction[], pointId: string): Correction | null {
  let best: Correction | null = null
  for (const c of corrections) if (c.point_id === pointId && (!best || c.version > best.version)) best = c
  return best
}

/** How many decisions the speaker has seen on this point: the `version` a new one must carry (0 for none). */
export const pointVersion = (corrections: Correction[], pointId: string) => Math.max(0, ...corrections.filter(c => c.point_id === pointId).map(c => c.version))

/** The ref a section is headed by: the first slide or page any of its points comes from. */
function sectionRef(sec: Section): SourceRefView | undefined {
  const all = sec.points.flatMap(p => p.sources)
  return all.find(r => /^(?:slide|page) \d+/i.test(r.ref.trim())) ?? all[0]
}

/** A ref in the speaker's own script: a paragraph of a text or Word upload, or a slide's speaker notes. */
const SCRIPT_REF = /^(?:para(?:graph)?|speaker notes)\b/i

/** The lens label over a line, as the speech service writes it (session.ts lineFor): NEXT · the point's
 *  first ref, or SCRIPT · the script ref its sentence came from. */
export function lensLabel(pt: Pick<Point, 'sources'>, source: LineSource | null): string {
  const script = source === 'script'
  const ref = (script ? pt.sources.find(r => SCRIPT_REF.test(r.ref.trim())) : undefined) ?? pt.sources.find(r => r.source_id !== 'correction')
  const where = ref ? ref.ref.replace(/\s+/g, ' ').trim().toUpperCase() : null
  return [script ? 'SCRIPT' : 'NEXT', where].filter(Boolean).join(' · ')
}

/** A line cut to fit the lens, as the speech service cuts the speaker's edit (spoken.ts fitLine): at a
 *  word, at most `max` characters, ending "…". */
export function fitLine(text: string, max = LINE_MAX): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const kept: string[] = []
  for (const w of t.split(' ')) {
    if ([...kept, w].join(' ').length > max - 1) break
    kept.push(w)
  }
  if (kept.length === 0) return `${t.split(' ')[0]}…`
  return `${kept.join(' ').replace(/[,;:–—-]+$/, '')}…`
}

/** The lines the lens will show, in order, grouped by slide. The speaker's newest edit of a point wins at
 *  once, before the service has used it; a point they stopped using is left out. With a service that sends
 *  lines, a point with none is one the lens never shows (slide furniture, a teammate's part) and is left
 *  out too; with an older service that sends none at all, each point's summary stands in. */
export function scriptLines(prep: PrepView): Script {
  const groups: ScriptGroup[] = []
  const items: ScriptItem[] = []
  let removed = 0
  let missing = 0
  let offLens = 0
  const sections = prep.prep?.sections ?? []
  const sendsLines = sections.some(sec => sec.points.some(pt => pt.line?.trim()))
  for (const sec of sections) {
    const ref = sectionRef(sec)
    const heading = sectionHeading({ ref: ref?.ref, source_id: ref?.source_id, title: sec.title })
    const group: ScriptGroup = { section_id: sec.section_id, heading, items: [] }
    for (const pt of sec.points) {
      const latest = latestPointCorrection(prep.corrections, pt.point_id)
      if (latest?.resolution === 'exclude') {
        removed++
        continue
      }
      const serverLine = pt.line?.trim() ? pt.line.trim() : null
      if (sendsLines && !serverLine) {
        offLens++
        continue
      }
      const edit = latest?.resolution === 'custom_value' && latest.value?.trim() ? latest : null
      // A later use_option on a point puts the written line back (the service's undo). Until the service
      // sends that line, the old edit still shows, marked as going back.
      const undo = latest && !edit && pt.line_source === 'yours' && latest.status !== 'in_use' ? latest : null
      let text: string
      let source: LineSource | null
      if (edit) {
        text = fitLine(edit.value!)
        source = 'yours'
      } else if (serverLine) {
        text = serverLine
        source = pt.line_source ?? 'written'
      } else {
        text = pt.summary
        source = null
        missing++
      }
      const item: ScriptItem = {
        index: items.length,
        point_id: pt.point_id,
        section_id: sec.section_id,
        heading,
        text,
        source,
        tag: undo ? 'Going back to the written line' : source ? SOURCE_TAGS[source] : null,
        edit,
        undo,
        label: lensLabel(pt, source),
        lint: [],
        before: edit && serverLine && pt.line_source !== 'yours' && serverLine !== text ? serverLine : null,
      }
      group.items.push(item)
      items.push(item)
    }
    if (group.items.length) groups.push(group)
  }
  // The check, line by line and across the talk (the same opener again). Their own script sentence is
  // theirs: it counts for the openers but isn't judged. Checked uncut, as they wrote it.
  const fullText = (it: ScriptItem) => (it.edit?.value ? it.edit.value.replace(/\s+/g, ' ').trim() : it.text)
  const hits = lintScript(items.map(it => ({ text: fullText(it), judged: it.source !== 'script' })))
  items.forEach((it, i) => (it.lint = hits[i]))
  return { groups, items, removed, missing, offLens }
}

/** "3 of 24". */
export const progressText = (index: number, total: number) => `${Math.min(index + 1, total)} of ${total}`

/** A place in the script kept inside it (Next past the end stays on the last line). */
export const clampIndex = (index: number, total: number) => (total <= 0 ? 0 : Math.max(0, Math.min(total - 1, index)))

export type EditCheck = { ok: true; value: string } | { ok: false; problem: string | null }

/** What the speaker typed, tidied, or why it can't be saved yet. `problem` null: nothing to say (unchanged). */
export function checkEdit(typed: string, current: string): EditCheck {
  const value = typed.replace(/\s+/g, ' ').trim()
  if (!value) return { ok: false, problem: 'Write the line first.' }
  if (value.length > LINE_MAX) return { ok: false, problem: `Keep it to ${LINE_MAX} characters so it fits the lens.` }
  if (value === current.replace(/\s+/g, ' ').trim()) return { ok: false, problem: null }
  return { ok: true, value }
}

/** "42 / 90" under the field. */
export const counterText = (typed: string) => `${typed.replace(/\s+/g, ' ').trim().length} / ${LINE_MAX}`

/** The point correction an edited line sends (POST /talks/:id/corrections), the same one What it learned
 *  sends for a fixed point: the new line as the point's custom value, against the decisions the phone saw. */
export function lineCorrection(pointId: string, value: string, corrections: Correction[]) {
  return { point_id: pointId, resolution: 'custom_value' as const, value, version: pointVersion(corrections, pointId) }
}

/** "Back to written line": a later point correction that isn't an edit or a removal. The speech service
 *  takes the newest correction per point, and a use_option on a point puts it back as extracted, so its
 *  written line shows again (speech-service assemble.ts applyPointCorrections). The laptop's POST
 *  /corrections needs an option_index for use_option; a point has no options, so 0 is sent and unused. */
export function revertCorrection(pointId: string, corrections: Correction[]) {
  return { point_id: pointId, resolution: 'use_option' as const, option_index: 0, version: pointVersion(corrections, pointId) }
}

export const correctionsPath = (talkId: string) => `/talks/${encodeURIComponent(talkId)}/corrections`

/** The text speechSynthesis reads: the line as said (a trailing "…" or " · " label reads badly aloud). */
export function speakable(line: string): string {
  return line
    .replace(/\s*·\s*/g, ', ')
    .replace(/…$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}
