// The outline without a model (D17, R5): notes and stage directions aren't points, URL-only and
// number-only lines are dropped, a busy slide makes at most 3 points, and a slide's first line is its
// title only when it reads like one. Slide furniture gets priority 1 in assemble, except in the close.
import { describe, expect, it } from 'vitest'
import type { SourceUpsert } from '../src/contract'
import { extractSourceHeuristic } from '../src/prep/extract-heuristic'
import { assemble } from '../src/prep/assemble'
import { allPoints, type RawPoint } from '../src/prep/model'

const source = (format: SourceUpsert['format'], units: Array<[string, SourceUpsert['units'][number]['kind'], string]>): SourceUpsert => ({
  v: 0,
  type: 'source_upsert',
  msg_id: 'h-1',
  talk_id: 't',
  source_id: 's',
  revision: 1,
  name: 'test',
  format,
  units: units.map(([ref, kind, text]) => ({ ref, kind, text, readable: true })),
})

describe('heuristic extraction', () => {
  it('skips notes, reminders and stage directions', () => {
    const pts = extractSourceHeuristic(
      source('text', [
        ['para 1', 'paragraph', 'We help speakers keep their place.'],
        ['para 2', 'paragraph', 'Notes: slow down here and look at the judges.'],
        ['para 3', 'paragraph', '[pause for the demo video]'],
        ['para 4', 'paragraph', 'Stage directions: walk to the left of the stage.'],
        ['para 5', 'paragraph', 'Reminder\nbreathe before the ask'],
        ['para 6', 'paragraph', 'To do: check the projector cable.'],
      ]),
    )
    expect(pts.map(p => p.unit_ref)).toEqual(['para 1'])
  })

  it('drops lines that are only a URL or only numbers', () => {
    const pts = extractSourceHeuristic(source('pdf', [['slide 1', 'slide', 'How Domino checks a change\nGather the facts through Zetaris.\ndominoai.up.railway.app\nhttps://youtu.be/od2LFYss0zk\n01 02 03\n5 / 25']]))
    expect(pts.map(p => p.excerpt)).toEqual(['Gather the facts through Zetaris.'])
    expect(pts[0].section_title).toBe('How Domino checks a change')
  })

  it('keeps a lone money or percent figure (a stat tile), but not a row of axis numbers', () => {
    const pts = extractSourceHeuristic(source('pdf', [['slide 2', 'slide', 'Clinics that churn\n30%\n0 10 20 30\nMost clinics leave within a year.']]))
    expect(pts.map(p => p.excerpt)).toEqual(['30%', 'Most clinics leave within a year.'])
  })

  it('a busy slide makes at most 3 points, keeping every figure', () => {
    const text = [
      'Five systems, one view',
      'The change itself is stored in Git.',
      'A live database holds 140 entries.',
      'The crash limit is 200 entries.',
      'The logs keep 30 days of history.',
      'Tickets record who approved it.',
      'Metrics show 8.5 million machines.',
      'Every fact keeps its source ID.',
    ].join('\n')
    const pts = extractSourceHeuristic(source('pdf', [['slide 8', 'slide', text]]))
    expect(pts).toHaveLength(3)
    expect(pts.flatMap(p => p.details.map(d => d.text))).toEqual(expect.arrayContaining(['140 entries', '200 entries', '30 days']))
    expect(pts[0].excerpt).toBe('The change itself is stored in Git. A live database holds 140 entries.')
    expect(new Set(pts.map(p => p.section_title))).toEqual(new Set(['Five systems, one view']))
  })

  it('a slide’s first line is its title only with 2–6 words; otherwise "Slide N"', () => {
    const pts = extractSourceHeuristic(
      source('pdf', [
        ['slide 7', 'slide', 'Zetaris\nJoins five systems into one view the agent can query.'],
        ['slide 9', 'slide', 'Every call, on record\nNightshift is the only AI provider.'],
        ['slide 10', 'slide', 'Problem: Speakers lose their place.'],
        ['slide 11', 'slide', 'This first line is far too long to be a title\nIt has a second line too.'],
      ]),
    )
    const title = (ref: string) => pts.find(p => p.unit_ref === ref)?.section_title
    expect(title('slide 7')).toBe('Slide 7')
    expect(pts.some(p => p.unit_ref === 'slide 7' && /Joins five systems/.test(p.excerpt))).toBe(true)
    expect(title('slide 9')).toBe('Every call, on record')
    expect(title('slide 10')).toBe('Problem')
    expect(title('slide 11')).toBe('Slide 11')
  })
})

describe('assemble: slide furniture', () => {
  const raw = (unit_ref: string, label: string, excerpt: string, priority: number): RawPoint => ({
    source_id: 's',
    revision: 1,
    unit_ref,
    unit_kind: 'slide',
    section_title: unit_ref === 'slide 1' ? 'Test a change' : 'The ask',
    label,
    summary: excerpt,
    excerpt,
    details: [],
    keywords: [],
    priority,
  })
  it('gets priority 1, but the closing ask keeps its priority 3', () => {
    const deck = source('pdf', [
      ['slide 1', 'slide', 'x'],
      ['slide 2', 'slide', 'y'],
    ])
    const p = assemble({
      talk_id: 't',
      sources: [deck],
      raw: new Map([
        [
          's',
          [
            raw('slide 1', 'Core promise', 'Test a change against everything it touches.', 2),
            raw('slide 1', 'Hackathon entry', 'Open Agent Hackathon\n2026 · Track 1', 3),
            raw('slide 1', 'Website', 'Domino dominoai.up.railway.app', 2),
            raw('slide 2', 'Closing ask', 'Find the break before it ships. Website: dominoai.up.railway.app', 2),
          ],
        ],
      ]),
      corrections: [],
      version: 1,
    })
    const pr = Object.fromEntries(allPoints(p).map(pt => [pt.label, pt.priority]))
    expect(pr).toEqual({ 'Core promise': 2, 'Hackathon entry': 1, Website: 1, 'Closing ask': 3 })
  })
})
