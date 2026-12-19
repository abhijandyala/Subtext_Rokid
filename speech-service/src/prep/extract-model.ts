// Model extraction of claims (OpenAI or Claude), validated against the source text.
import { z } from 'zod'
import { callStructured } from '../ai/provider'
import type { SourceUpsert } from '../contract'
import { extractQuantities, formatQuantity, impliedKeywords, keywords, quantitiesEquivalent, stem } from '../text/normalize'
import type { RawDetail, RawPoint } from './model'

const Schema = z.object({
  points: z.array(
    z.object({
      unit_ref: z.string(),
      section_title: z.string().nullable(),
      label: z.string(),
      summary: z.string(),
      excerpt: z.string(),
      priority: z.enum(['1', '2', '3']),
      keywords: z.array(z.string()),
      details: z.array(
        z.object({
          text: z.string(),
          excerpt: z.string(),
          subject: z.string(),
          qualifier: z.enum(['actual', 'projected', 'target', 'other']),
        }),
      ),
    }),
  ),
})

const SYSTEM = `You prepare a speaker's material for smart glasses that show a few words when the speaker pauses.
Split the material into points: ideas a speaker could say independently. For each point:
- unit_ref: the exact ref of the unit it came from.
- section_title: the unit's heading if it has one, else null.
- label: 1-4 words naming the idea, as a speaker would recognise it ("First customer", "How it works").
- summary: one plain sentence.
- excerpt: a verbatim quote from the unit (copy exactly, no paraphrase).
- priority: "3" for facts, figures and the closing ask; "2" for supporting ideas; "1" for asides.
- keywords: 2-6 topic words a listener might use for this idea, including synonyms.
- details: each exact value attached to the idea. text is 1-4 words and must keep the number, unit, currency,
  rate and qualifiers exactly ("48 hours", "$30/month", "up to 30 clinics"). excerpt is the verbatim phrase holding
  the value. subject names the measure in normalized words so the same measure in another document gets the same
  subject ("paying customers this month", "time to first customer"). qualifier: actual, projected, target or other.
Never invent values. Speaker notes are notes, not slide text. Return every point in reading order.
Never make a point from event names, hackathon or track labels, URLs, QR codes, footers, slide numbers, or chart axis and legend labels. Put a stat tile’s numbers in a point whose summary says what they measure.`

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim()

export async function extractSourceModel(source: SourceUpsert, log: (l: string) => void = () => {}): Promise<RawPoint[] | null> {
  const units = source.units.filter(u => u.readable && u.text.trim())
  if (units.length === 0) return []
  const res = await callStructured({
    schema: Schema,
    system: SYSTEM,
    user: JSON.stringify({ source_name: source.name, format: source.format, units: units.map(u => ({ ref: u.ref, kind: u.kind, text: u.text })) }),
    name: 'outline',
    effort: 'medium',
    purpose: 'prep',
    timeoutMs: 90_000,
  })
  if (!res.output) {
    log(`[prep] ${res.provider}/${res.model} extraction failed for ${source.source_id}@${source.revision}: ${res.error} (${res.ms} ms); keeping heuristic result`)
    return null
  }
  log(`[prep] ${res.provider}/${res.model} extraction for ${source.source_id}@${source.revision}: ${res.output.points.length} points in ${res.ms} ms`)
  return validate(source, res.output, log)
}

/** Keeps only claims whose excerpt is in the unit and whose values appear in that excerpt. */
export function validate(source: SourceUpsert, output: z.infer<typeof Schema>, log: (l: string) => void = () => {}): RawPoint[] {
  const units = new Map(source.units.filter(u => u.readable).map(u => [u.ref, u]))
  const out: RawPoint[] = []
  let rejected = 0
  for (const p of output.points) {
    const unit = units.get(p.unit_ref)
    if (!unit || !norm(unit.text).includes(norm(p.excerpt))) {
      rejected += 1
      continue
    }
    const details: RawDetail[] = []
    for (const d of p.details) {
      if (!norm(unit.text).includes(norm(d.excerpt))) {
        rejected += 1
        continue
      }
      const q = extractQuantities(d.text)[0]
      if (q) {
        const inSource = extractQuantities(d.excerpt).find(x => quantitiesEquivalent(q, x) || quantitiesEquivalent(x, q))
        if (!inSource) {
          rejected += 1
          continue
        }
        // Code is the authority on the value (quantity: the source's own); the model's short wording is
        // the display when it's short, because the parser can take the next word for a unit
        // ("8.5 million Windows PCs" → "8.5M pcses", "November 2025" → "2,025 doubls").
        // Only when its numbers are written as the slide writes them ("two days" for "48 hours" isn't).
        const shown = d.text.trim()
        const nums = shown.match(/\d[\d.,]*/g) ?? []
        const asWritten = nums.length > 0 && nums.every(n => d.excerpt.includes(n)) && shown.length <= 40
        details.push({ text: asWritten ? shown : formatQuantity({ ...inSource, negated: false }), quantity: inSource, subject: d.subject, qualifier: d.qualifier, excerpt: d.excerpt })
      } else {
        details.push({ text: d.text.trim(), subject: d.subject, qualifier: d.qualifier, excerpt: d.excerpt })
      }
    }
    const label = p.label.trim().split(/\s+/).slice(0, 4).join(' ')
    out.push({
      source_id: source.source_id,
      revision: source.revision,
      unit_ref: unit.ref,
      unit_kind: unit.kind,
      section_title: p.section_title ?? undefined,
      label,
      summary: p.summary.trim(),
      excerpt: p.excerpt,
      details,
      keywords: [...new Set([...keywords(`${label} ${p.excerpt}`), ...p.keywords.map(k => stem(k)), ...details.flatMap(d => (d.quantity ? impliedKeywords(d.quantity) : []))])],
      priority: Number(p.priority),
    })
  }
  if (rejected) log(`[prep] rejected ${rejected} unsupported claims from ${source.source_id}@${source.revision}`)
  return out
}
