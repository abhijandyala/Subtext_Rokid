// The Notion review page (debriefBlocks): the phone's headings, split by item kind, with the
// kind-less fallback for reviews stored before Dec 19. Pure: no Notion, no network.
import { describe, expect, it } from 'vitest'
import { debriefBlocks, duration, gapText, moment, refLabel, unreachedRange, type PacingEntry, type ReviewItem } from '../src/notion.ts'

type B = Record<string, any>
const texts = (bs: B[]) => bs.map(b => `${b.type === 'heading_2' ? '## ' : b.type === 'heading_3' ? '### ' : b.type === 'bulleted_list_item' ? '- ' : ''}${b[b.type].rich_text.map((t: any) => t.text.content).join('')}`)
const slide = (n: number, source_id = 'deck') => ({ source_id, revision: 1, ref: `slide ${n}` })
const item = (x: Partial<ReviewItem>): ReviewItem => ({ text: '', utterance_ids: [], sources: [], ...x })
const line = (start_ms: number, speaker: string, text: string) => ({ utterance_id: `u-${start_ms}`, start_ms, end_ms: start_ms + 1000, speaker, text })
const page = (review: Record<string, unknown>, rest: Record<string, unknown> = {}) => ({
  transcript: [line(5000, 'uncertain', 'So now')],
  gaps: [],
  ...rest,
  review: { strengths: [], pacing: [], answered_questions: [], open_questions: [], missed_points: [], ...review },
})
const pacing = (n: number, title: string, x: Partial<PacingEntry>): PacingEntry => ({ section_id: `sec-${n}`, title, actual_s: 0, ref: `slide ${n}`, ...x })

describe('debriefBlocks: by kind', () => {
  const review = page(
    {
      strengths: [
        item({ kind: 'covered', text: 'Covered “Core promise” 4 s after the glasses showed it.', at_ms: 9800, sources: [slide(1)] }),
        item({ kind: 'back_on_track', question_id: 'q-1', text: 'Back to your talk 2 s after answering “Is anyone paying?”.', at_ms: 13000 }),
      ],
      missed_points: [
        item({ kind: 'wrong', said: '$30/year', says: '$30/month', repeat: 2, fixed_ms: 15400, at_ms: 11200, sources: [slide(3)], text: 'You said “$30/year”. Slide 3 says $30/month.' }),
        item({ kind: 'wrong', said: '40', says: '30 customers', at_ms: 20000, sources: [{ source_id: 'correction', revision: 1, ref: 'correction' }], text: 'x' }),
        item({ kind: 'figure_missing', label: 'First customer', says: '48 hours', sources: [slide(3)], text: 'You left out 48 hours (First customer).' }),
        item({ kind: 'skipped', section_id: 'sec-1', section_title: 'TEST A CHANGE.', label: 'Blast radius', summary: 'Every change is checked against what it touches.', touched: true, sources: [slide(1)], text: 't' }),
        item({ kind: 'skipped', section_id: 'sec-1', section_title: 'TEST A CHANGE.', label: 'Data rules', summary: 'Data rules', sources: [slide(1)], text: 't' }),
        item({ kind: 'skipped', section_id: 'sec-2', section_title: 'Pricing', label: 'Pricing', summary: 'One plan, billed monthly.', sources: [slide(2)], text: 't' }),
      ],
      answered_questions: [item({ kind: 'answered', question_id: 'q-1', asked_ms: 9000, answered_ms: 11000, at_ms: 9000, text: '“Is anyone paying?” Asked 0:09, answered 0:11.' })],
      open_questions: [item({ kind: 'open', asked_ms: 30000, at_ms: 30000, text: '“What about privacy?” Not answered.' })],
      pacing: [
        pacing(1, 'TEST A CHANGE.', { planned_s: 15, actual_s: 10.5, status: 'spoken' }),
        pacing(2, 'Pricing', { planned_s: 20, actual_s: 0, status: 'skipped' }),
        pacing(3, 'The team', { planned_s: 10, actual_s: 14, status: 'spoken', presenter: 'Adhvik' }),
        pacing(4, 'Ask', { planned_s: 200, status: 'not_reached' }),
        pacing(5, 'Close', { planned_s: 85, status: 'not_reached' }),
      ],
      teammate_missed: [
        item({ kind: 'skipped', presenter: 'Adhvik', section_title: 'The team', label: 'Advisors', summary: 'Two advisors from the field.', text: 't' }),
        item({ kind: 'figure_missing', presenter: 'Adhvik', label: 'Hiring', says: '3 engineers', text: 'You left out 3 engineers (Hiring).' }),
      ],
    },
    {
      transcript: [line(5000, 'wearer', 'So now'), line(7000, 'wearer', 'this is it'), line(9000, 'other', 'Is anyone paying?'), line(12000, 'uncertain', 'Yes')],
      gaps: [
        { from_ms: 41000, to_ms: 47000, reason: 'mic_stalled' },
        { from_ms: 50000, to_ms: 50400, reason: 'socket_closed' },
      ],
    },
  )
  const out = texts(debriefBlocks(review, [{ sender_name: 'Abhi', text: 'Mention the pilot', state: 'withdrawn', revision: 2 }]))

  it('uses the phone’s headings, in the phone’s order', () => {
    expect(out.filter(t => t.startsWith('## '))).toEqual(['## What went well', '## Numbers to check', '## Skipped points', '## Questions', '## Time by section', '## Teammates’ parts', '## Teammates’ notes', '## Transcript'])
  })

  it('splits the items by kind', () => {
    const under = (h: string) => out.slice(out.indexOf(h) + 1, out.findIndex((t, i) => i > out.indexOf(h) && t.startsWith('## ')))
    expect(under('## What went well')).toEqual(['- 0:09 · Slide 1 · Covered “Core promise” 4 s after the glasses showed it.'])
    expect(under('## Numbers to check')).toEqual([
      '- 0:11 · You said “$30/year”. Slide 3 says $30/month. You said it 2 times. You fixed it at 0:15.',
      '- 0:20 · You said “40”. Your correction says 30 customers.',
      '- Slide 3 · You left out 48 hours (First customer).',
    ])
    expect(under('## Skipped points')).toEqual([
      '### Slide 1 · Test a change',
      '- Data rules',
      '- Blast radius: Every change is checked against what it touches. (You mentioned this but didn’t fully say it.)',
      '### Slide 2 · Pricing',
      '- One plan, billed monthly.',
    ])
    expect(under('## Questions')).toEqual(['- 0:30 · “What about privacy?” Not answered.', '- “Is anyone paying?” Asked 0:09, answered 0:11. Back to your talk 2 s later.'])
    expect(under('## Time by section')).toEqual([
      '- Slide 1 · Test a change: 11 s of 15 s (in time)',
      '- Slide 2 · Pricing: skipped',
      '- Slide 3 · The team · Adhvik: 14 s of 10 s (over)',
      'Not reached: Slides 4–5 (4:45 planned).',
    ])
    expect(under('## Teammates’ parts')).toEqual(['### Adhvik didn’t cover', '- Advisors: Two advisors from the field.', '- Left out 3 engineers (Hiring).'])
    expect(under('## Teammates’ notes')).toEqual(['- Mention the pilot (Abhi · taken back · edited once)'])
  })

  it('shows who spoke only when someone is known, and only when it changes; gaps in plain words', () => {
    expect(out.slice(out.indexOf('## Transcript') + 1)).toEqual([
      '0:05 · You · So now',
      '0:07 · this is it',
      '0:09 · Someone else · Is anyone paying?',
      '0:12 · Unclear · Yes',
      '0:41 · No audio for 6 s · Mic stopped.',
      '0:50 · Audio stopped here · Connection dropped.',
      'Subtext never fills a gap with guesses from your slides.',
    ])
    const none = texts(debriefBlocks(page({}, { transcript: [line(5000, 'uncertain', 'So now'), line(65000, 'uncertain', 'Thanks')] }), []))
    expect(none.slice(none.indexOf('## Transcript') + 1)).toEqual(['0:05 · So now', '1:05 · Thanks'])
  })

  it('has no straight quotes and no old headings', () => {
    expect(out.join('\n')).not.toMatch(/"/)
    expect(out.join('\n')).not.toMatch(/Points you didn’t reach|Pacing|Not sure who|Questions answered/)
  })
})

describe('debriefBlocks: reviews stored before kinds', () => {
  // The old wording, as speech-service wrote it before Dec 19 (see review-2: a 39 s run that only reached slide 1).
  const old = page(
    {
      strengths: [
        item({ text: 'Picked up “TEST A CHANGE. · core promise” 4 s after the cue.', at_ms: 17300, sources: [slide(1)] }),
        item({ text: 'Said the exact figure: 2 introductions (Introductions).', at_ms: 40000 }),
        item({ text: 'Back to your talk 3 s after answering “Is anyone paying?”', at_ms: 17000 }),
      ],
      missed_points: [
        item({ text: 'You said "$30/year" at 00:11; slide 3 says $30/month.', at_ms: 11000, sources: [slide(3)] }),
        item({ text: 'First customer · 48 hours wasn’t said', sources: [slide(3)] }),
        item({ text: 'TEST A CHANGE. · Blast radius', sources: [slide(1)] }),
        item({ text: 'TEST A CHANGE. · Website', sources: [slide(1)] }),
        item({ text: 'Pricing · Pricing', sources: [slide(2)] }),
        item({ text: 'Team · Advisors', sources: [slide(4)] }),
        item({ text: 'Close · Contact us', sources: [slide(5)] }),
        item({ text: 'Odd item' }),
      ],
      answered_questions: [item({ text: '“Is anyone paying?” · answered at 00:14', at_ms: 9000 })],
      open_questions: [item({ text: '“What about privacy?” · deferred and not answered later', at_ms: 30000 })],
      pacing: [
        { section_id: 'a', title: 'TEST A CHANGE.', planned_s: 15, actual_s: 10.5 },
        { section_id: 'b', title: 'Pricing', planned_s: 20, actual_s: 0 },
        { section_id: 'c', title: 'The ask', planned_s: 10, actual_s: 8 },
        { section_id: 'd', title: 'Team', planned_s: 30, actual_s: 0 },
        { section_id: 'e', title: 'Close', planned_s: 10, actual_s: 0 },
      ],
    },
    { transcript: [line(5000, 'uncertain', 'So now')] },
  )
  const out = texts(debriefBlocks(old, []))
  const under = (h: string) => out.slice(out.indexOf(h) + 1, out.findIndex((t, i) => i > out.indexOf(h) && t.startsWith('## ')))

  it('reads the old wording back into the new copy', () => {
    expect(under('## What went well')).toEqual(['- 0:17 · Slide 1 · Covered “Core promise” 4 s after the glasses showed it.', '- 0:40 · Gave the exact figure: 2 introductions.'])
    expect(under('## Numbers to check')).toEqual(['- 0:11 · You said “$30/year”. Slide 3 says $30/month.', '- Slide 3 · You left out 48 hours (First customer).'])
    expect(under('## Questions')).toEqual(['- 0:30 · “What about privacy?” You said you’d come back to this, but didn’t.', '- “Is anyone paying?” Asked 0:09, answered 0:14. Back to your talk 3 s later.'])
  })

  it('keeps only points really skipped: not furniture, not in sections the pitch never reached', () => {
    expect(under('## Skipped points')).toEqual(['- Odd item', '### Slide 1 · Test a change', '- Blast radius', '### Slide 2 · Pricing', '- Pricing'])
    expect(under('## Time by section')).toEqual(['- Test a change: 11 s of 15 s (in time)', '- Pricing: skipped', '- The ask: 8 s of 10 s (in time)', 'Not reached: 2 sections (40 s planned).'])
  })

  it('has no straight quotes, no cue jargon and no old 00:00 times', () => {
    const all = out.join('\n')
    expect(all).not.toMatch(/"|the cue|Picked up|\b\d\d:\d\d\b| · answered at | wasn’t said/)
  })

  it('drops every point when no section has time (nothing reached), and shows them all as not reached', () => {
    const none = texts(debriefBlocks(page({ missed_points: [item({ text: 'Intro · Hook' })], pacing: [{ section_id: 'a', title: 'Intro', planned_s: 30, actual_s: 0 }] }), []))
    expect(none).not.toContain('## Skipped points')
    expect(none.slice(none.indexOf('## Time by section') + 1, none.indexOf('## Teammates’ notes'))).toEqual(['Not reached: 1 section (30 s planned).'])
  })
})

describe('debriefBlocks: nothing heard', () => {
  it('says the mic heard nothing, and keeps the teammates’ notes', () => {
    const out = texts(debriefBlocks(page({}, { transcript: [] }), [{ sender_name: 'Abhi', text: 'Slow down', state: 'shown' }], { duration_ms: 11_500 }))
    expect(out).toEqual(['## Nothing heard', 'The mic didn’t pick up any speech in these 0:11. Check the mic, then try again.', '## Teammates’ notes', '- Slow down (Abhi · shown)'])
  })
  it('names the lost audio when there were gaps', () => {
    const gaps = [
      { from_ms: 2000, to_ms: 3000, reason: 'mic_lost' },
      { from_ms: 4000, to_ms: 11000, reason: 'network' },
    ]
    const out = texts(debriefBlocks(page({}, { transcript: [], gaps }), []))
    expect(out.slice(0, 2)).toEqual(['## Nothing heard', 'Audio was lost from 0:02 to 0:11 (Connection dropped), so there’s nothing to review.'])
  })
})

describe('debrief formats', () => {
  it('times, refs, gaps and unreached ranges', () => {
    expect([moment(13_800), moment(65_000), duration(38_000), duration(65_000)]).toEqual(['0:13', '1:05', '38 s', '1:05'])
    expect([refLabel({ ref: 'slide 3' }), refLabel({ ref: 'para 2' }), refLabel({ ref: 'speaker notes 4' }), refLabel({ source_id: 'correction', ref: 'x' })]).toEqual(['Slide 3', 'Paragraph 2', 'Your notes for slide 4', 'Your correction'])
    const g = (reason: string) => gapText({ from_ms: 0, to_ms: 6000, reason })
    expect(['mic_stalled', 'mic_lost', 'mic_broken', 'network', 'socket_closed', 'frame_jump', 'queue_overflow', 'app_backgrounded', 'app_restarted', 'odd'].map(g)).toEqual([
      'No audio for 6 s · Mic stopped.',
      'No audio for 6 s · Mic stopped.',
      'No audio for 6 s · Mic stopped.',
      'No audio for 6 s · Connection dropped.',
      'No audio for 6 s · Connection dropped.',
      'No audio for 6 s · Audio skipped.',
      'No audio for 6 s · Audio skipped.',
      'No audio for 6 s · Phone app was in the background.',
      'No audio for 6 s · App restarted.',
      'No audio for 6 s · Audio lost.',
    ])
    const nr = (refs: string[]) => refs.map((ref, i) => pacing(i, 'x', { ref, status: 'not_reached' }))
    expect(unreachedRange(nr(['slide 2', 'slide 3', 'slide 4']))).toBe('Slides 2–4')
    // review-2: no section of its own for slide 14, so it wasn't reached either.
    expect(unreachedRange(nr(['slide 13', 'slide 15']))).toBe('Slides 13–15')
    expect(unreachedRange(nr(['slide 4', 'slide 2']))).toBe('2 sections')
    expect(unreachedRange([{ ref: 'slide 2', source_id: 'deck' }, { ref: 'slide 3', source_id: 'notes' }])).toBe('2 sections')
    expect(unreachedRange(nr(['slide 7']))).toBe('Slide 7')
    expect(unreachedRange(nr(['para 2']))).toBe('1 section')
  })
})
