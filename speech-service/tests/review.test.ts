// The review after End (Dec 19 fix plan §3.2): only what the speaker reached is judged, each item has
// a kind and the fields the phone builds rows from, and the text is a plain sentence with curly quotes.
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import type { ReviewItem, SessionReview, SourceRef } from '../src/contract'
import { loadScript, runReplay, type ReplayScript } from '../src/replay/run'
import { cleanTitle, curly, mss, refText, short } from '../src/review/review'
import type { SemanticMatcher } from '../src/live/session'
import { isFurniture } from '../src/prep/model'

const path = (name: string) => fileURLToPath(new URL(`../fixtures/runs/${name}.json`, import.meta.url))
const run = (name: string) => runReplay(loadScript(path(name)))
/** A script on the demo talk (as run-a.json), with these lines. */
const inline = (lines: ReplayScript['lines'], end_at = Math.max(4, ...lines.map(l => l.at + l.dur + 3))) =>
  runReplay({ ...loadScript(path('run-a')), name: 'inline', prep: [], lines, end_at })

const FIXTURES = ['run-a', 'run-b', 'run-c', 'integration-check', 'breath-and-mic', 'opening-silence', 'script-offscript']
const allItems = (r: SessionReview['review']): ReviewItem[] => [...r.strengths, ...r.answered_questions, ...r.open_questions, ...r.missed_points, ...(r.teammate_missed ?? [])]

describe('run C: a wrong figure, then the right one', () => {
  it('one wrong item with curly quotes, the fix time, and no praise for the wrong answer', async () => {
    const r = await run('run-c')
    const rv = r.review.review
    const wrong = rv.missed_points.filter(m => m.kind === 'wrong')
    expect(wrong).toHaveLength(1)
    expect(wrong[0].said).toMatch(/30/)
    expect(wrong[0].says).toBe('$30/month')
    expect(wrong[0].text).toMatch(/^You said “.+”\. Slide 3 says \$30\/month\./)
    expect(wrong[0].fixed_ms).toBe(15_000)
    expect(wrong[0].text).toContain('You fixed it at 0:15.')
    expect(wrong[0].at_ms).toBe(r.session.utts.get('u-4')!.start_ms) // when the line started, as in the transcript
    expect(rv.strengths.some(s => s.text.startsWith('Back to your talk'))).toBe(false)
    expect(rv.answered_questions).toHaveLength(1)
    expect(rv.answered_questions[0]).toMatchObject({ kind: 'answered', answered_ms: r.session.utts.get('u-4')!.start_ms, said: wrong[0].said })
    expect(rv.answered_questions[0].text).toContain('The answer had the wrong figure')
  })

  it('a teammate’s sections that were never reached are neither missed nor the teammate’s misses', async () => {
    const rv = (await run('run-c')).review.review
    // (The plan expected them in teammate_missed; run C stops in Customer proof, so they are not reached.)
    for (const title of ['The ask', 'Running a pilot']) {
      expect(rv.missed_points.some(m => m.section_title === title)).toBe(false)
      expect(rv.teammate_missed!.some(m => m.section_title === title)).toBe(false)
      expect(rv.pacing.find(p => p.title === title)).toMatchObject({ status: 'not_reached', presenter: 'Adhvik', actual_s: 0 })
    }
    const how = rv.pacing.find(p => p.title === 'How it works')!
    expect(how).toMatchObject({ status: 'spoken', start_ms: 5000, end_ms: 15_000, ref: 'slide 2', source_id: 'deck' })
    expect(how.qa_s).toBeCloseTo(3.8) // the question and the answer inside it
  })

  it('a point partly said is skipped but touched', async () => {
    const rv = (await run('run-c')).review.review
    const listen = rv.missed_points.find(m => m.label === 'Glasses listen')!
    expect(listen).toMatchObject({ kind: 'skipped', touched: true, section_title: 'How it works', section_id: 'sec-deck-slide-2' })
    expect(listen.summary).toBe('The glasses listen during the talk and show a short reminder after one second of silence.')
    // The summary already starts with the label's words: it is shown alone, not as "Glasses listen: The glasses listen…".
    expect(listen.text).toBe(listen.summary)
    const paying = rv.missed_points.find(m => m.label === 'Paying customers')!
    expect(paying.text).toBe('Paying customers this month: 13.')
  })
})

describe('run A: answered, then back to the talk', () => {
  it('strengths name the point, not the lens text; the teammate’s line is not the wearer’s', async () => {
    const r = await run('run-a')
    const rv = r.review.review
    for (const s of rv.strengths) {
      expect(s.text).not.toContain(' · ')
      expect(s.text).not.toContain('Picked up')
    }
    expect(rv.strengths.some(s => s.text.includes('2 introductions'))).toBe(false)
    expect(rv.strengths.find(s => s.kind === 'covered' && s.label === 'Glasses listen')!.text).toBe('Covered “Glasses listen” 1 s after the glasses showed it.')
    expect(rv.strengths.find(s => s.kind === 'back_on_track')).toMatchObject({ question_id: 'q-1', text: 'Back to your talk 2 s after answering “Is anyone paying?”.' })
    const q = rv.answered_questions[0]
    const asked = r.session.utts.get('u-3')!.start_ms
    expect(q).toMatchObject({ kind: 'answered', question_id: 'q-1', asked_ms: asked, at_ms: asked, answered_ms: 11_000 })
    expect(q.text).toBe('“Is anyone paying?” Asked 0:08, answered 0:11.')
  })

  it('a figure left out of a point that was said is its own kind', async () => {
    const rv = (await run('run-a')).review.review
    expect(rv.missed_points).toEqual([expect.objectContaining({ kind: 'figure_missing', label: 'First customer', says: '48 hours', text: 'You left out 48 hours (First customer).' })])
  })
})

describe('a teammate’s part', () => {
  it('points skipped in a teammate’s reached section go to teammate_missed with their name', async () => {
    // integration-check: the wearer talks about customers, then the pilot (Adhvik's last section).
    const rv = (await run('integration-check')).review.review
    expect(rv.teammate_missed).toEqual([expect.objectContaining({ kind: 'skipped', label: 'Introductions', section_title: 'The ask', presenter: 'Adhvik' })])
    expect(rv.missed_points.some(m => m.section_title === 'The ask' || m.section_title === 'Running a pilot')).toBe(false)
    expect(rv.pacing.map(p => p.status)).toEqual(['skipped', 'skipped', 'spoken', 'skipped', 'spoken'])
  })
})

describe('every fixture', () => {
  it('kinds on every item, no repeated titles, full stops, curly quotes', async () => {
    for (const name of FIXTURES) {
      const rv = (await run(name)).review.review
      for (const i of allItems(rv)) {
        expect(i.kind, `${name}: ${i.text}`).toBeDefined()
        expect(i.text, name).not.toContain('"')
        expect(i.text, name).not.toMatch(/ · /)
        if (i.label && i.section_title && i.label.toLowerCase() === i.section_title.toLowerCase()) expect(i.text.toLowerCase().startsWith(`${i.label.toLowerCase()}:`), `${name}: ${i.text}`).toBe(false)
      }
      for (const s of rv.strengths) {
        expect(s.text, name).toMatch(/\.$/)
        expect(s.text, name).not.toContain(' 0 s ')
      }
      for (const p of rv.pacing) {
        expect(p.status).toBeDefined()
        expect(p.title).not.toMatch(/[.:]$/)
        if (p.status !== 'spoken') expect(p.actual_s).toBe(0)
      }
    }
  })
})

describe('script-offscript: a script with a notes paragraph', () => {
  it('the notes paragraph is not a point; a point named as its section shows its summary alone', async () => {
    const r = await run('script-offscript')
    const rv = r.review.review
    expect(allItems(rv).some(i => i.label === 'Slow')).toBe(false)
    expect(allItems(rv).some(i => i.section_title === 'Notes')).toBe(false)
    expect(rv.pacing.some(p => p.title === 'Notes')).toBe(false)
    const skipped = rv.missed_points.find(m => m.kind === 'skipped')!
    expect(skipped).toMatchObject({ label: 'Speaker decides', section_title: 'Speaker decides', text: 'The speaker decides how to say the rest.' })
    expect(rv.pacing.find(p => p.title === 'Speaker decides')!.status).toBe('skipped')
  })
})

describe('inline scripts', () => {
  it('a pitch stopped early: misses come only from the first section, the rest is not reached', async () => {
    const r = await inline([{ at: 0.5, dur: 2.5, text: 'Hello everyone, thanks for having us here tonight.' }])
    const rv = r.review.review
    expect(rv.missed_points.length).toBeGreaterThan(0)
    expect(rv.missed_points.every(m => m.section_id === 'sec-deck-slide-1')).toBe(true)
    expect(rv.pacing[0]).toMatchObject({ status: 'spoken', start_ms: 500, end_ms: 3000, actual_s: 2.5 })
    expect(rv.pacing.slice(1).every(p => p.status === 'not_reached')).toBe(true)
    expect(rv.teammate_missed).toEqual([])
  })

  it('a wrong figure said twice is one item, said 2 times, and not also a left-out figure', async () => {
    const r = await inline([
      { at: 0.5, dur: 3.0, text: 'Our first customer signed within two days.' },
      { at: 5.0, dur: 2.0, text: 'We charge thirty per year.' },
      { at: 9.0, dur: 2.0, text: 'Yes, we charge thirty per year.' },
    ])
    const rv = r.review.review
    const wrong = rv.missed_points.filter(m => m.kind === 'wrong')
    expect(wrong).toHaveLength(1)
    expect(wrong[0]).toMatchObject({ repeat: 2, says: '$30/month', utterance_ids: ['u-2', 'u-3'] })
    expect(wrong[0].fixed_ms).toBeUndefined()
    expect(wrong[0].text).toContain('You said it 2 times.')
    expect(wrong[0].text).not.toContain('fixed')
    expect(rv.missed_points.some(m => m.kind === 'figure_missing' && m.says === '$30/month')).toBe(false)
  })

  it('the speaker’s own questions are not left open; a judge’s is', async () => {
    const r = await inline([
      { at: 0.5, dur: 2.5, text: 'So why do speakers lose their place?' },
      { at: 3.5, dur: 3.0, text: 'Because a question changes the order of the talk.' },
      { at: 8.0, dur: 2.0, speaker: 'uncertain', text: 'What happens next?' },
      { at: 10.5, dur: 2.5, speaker: 'uncertain', text: 'The glasses listen during the talk.' },
      { at: 16.0, dur: 2.0, speaker: 'other', text: 'Who is your competition?' },
    ])
    const open = r.review.review.open_questions
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({ kind: 'open', text: '“Who is your competition?” Not answered.', asked_ms: 16_000, at_ms: 16_000 })
  })

  it('a figure said right, then wrong and never put right, is not also praised', async () => {
    const r = await inline([
      { at: 0.5, dur: 3.0, text: 'Our first customer pays thirty dollars a month.' },
      { at: 5.0, dur: 2.0, text: 'We charge thirty per year.' },
    ])
    const rv = r.review.review
    const wrong = rv.missed_points.filter(m => m.kind === 'wrong')
    expect(wrong).toHaveLength(1)
    expect(wrong[0].fixed_ms).toBeUndefined()
    expect(rv.strengths.some(x => x.says === '$30/month' || x.text.includes('$30/month'))).toBe(false)
  })

  it('a section reached by a late (semantic) match counts as reached', async () => {
    const semantic: SemanticMatcher = async ({ utterance }) => ({
      covered_point_ids: utterance.text.includes('gist') ? ['pt-deck-slide-3-1'] : [],
      covered_detail_ids: [],
      question_point_ids: [],
    })
    const script = { ...loadScript(path('run-a')), name: 'inline', prep: [] }
    const r = await runReplay(
      {
        ...script,
        lines: [
          { at: 0.5, dur: 3.0, text: 'Speakers lose their place when a question changes the order of the talk.' },
          { at: 5.0, dur: 2.0, text: 'Anyway, that is the gist of it.' },
        ],
        end_at: 10,
      },
      { semantic },
    )
    const rv = r.review.review
    expect(rv.pacing.map(p => p.status)).toEqual(['spoken', 'skipped', 'spoken', 'not_reached', 'not_reached'])
    expect(rv.pacing[0]).toMatchObject({ start_ms: 500, end_ms: 5000 })
    expect(rv.pacing[2]).toMatchObject({ start_ms: 5000, end_ms: 7000 })
  })

  it('nothing heard: nothing missed, nothing praised, every section not reached', async () => {
    const r = await inline([], 6)
    const rv = r.review.review
    expect(r.review.transcript).toEqual([])
    expect(rv.missed_points).toEqual([])
    expect(rv.teammate_missed).toEqual([])
    expect(rv.strengths).toEqual([])
    expect(rv.pacing.every(p => p.status === 'not_reached' && p.actual_s === 0)).toBe(true)
  })
})

describe('slide furniture', () => {
  const src = (excerpt: string): SourceRef[] => [{ source_id: 'deck', revision: 1, ref: 'slide 1', excerpt }]
  it('event names, tracks and websites are furniture; stat tiles and the closing ask are not', () => {
    expect(isFurniture({ label: 'Hackathon entry', priority: 3, sources: src('Open Agent Hackathon\n2026 · Track 1') }, false)).toBe(true)
    expect(isFurniture({ label: 'Event', priority: 3, sources: src('Open Agent Hackathon\n2026 · Track 1') }, false)).toBe(true)
    expect(isFurniture({ label: 'Website', priority: 2, sources: src('Domino dominoai.up.railway.app') }, false)).toBe(true)
    expect(isFurniture({ label: 'Domino', priority: 2, sources: src('Domino dominoai.up.railway.app') }, false)).toBe(true) // by the excerpt alone
    expect(isFurniture({ label: 'Data rules', priority: 2, sources: src('5 25 Systems in one view Data-quality rules') }, false)).toBe(false)
    expect(isFurniture({ label: 'Aside', priority: 1, sources: src('A long and wordy aside about something') }, false)).toBe(true)
    expect(isFurniture({ label: 'Closing ask', priority: 3, sources: src('Find the break\nbefore it ships.\nWebsite: dominoai.up.railway.app') }, true)).toBe(false)
    expect(isFurniture({ label: 'Website', priority: 1, sources: src('dominoai.up.railway.app') }, true)).toBe(false)
  })
})

describe('helpers', () => {
  it('moments round down; refs read as words; titles lose their full stop; long text is cut at a word', () => {
    expect(mss(13_800)).toBe('0:13')
    expect(mss(65_000)).toBe('1:05')
    expect(mss(-5)).toBe('0:00')
    expect(refText({ source_id: 'deck', ref: 'slide 3' })).toBe('Slide 3')
    expect(refText({ source_id: 'script', ref: 'para 2' })).toBe('Paragraph 2')
    expect(refText({ source_id: 'doc', ref: 'paragraph 4' })).toBe('Paragraph 4')
    expect(refText({ source_id: 'doc', ref: 'page 7' })).toBe('Page 7')
    expect(refText({ source_id: 'deck', ref: 'speaker notes 5' })).toBe('Your notes for slide 5')
    expect(refText({ source_id: 'correction', ref: 'correction by p-abhi' })).toBe('Your correction')
    expect(refText({ source_id: 'x', ref: 'appendix' })).toBe('Appendix')
    expect(cleanTitle('Test a change against everything it touches.')).toBe('Test a change against everything it touches')
    expect(cleanTitle('WHEN YOU LOSE\nYOUR PLACE:')).toBe('WHEN YOU LOSE YOUR PLACE')
    const long = 'word '.repeat(60).trim()
    expect(short(long).length).toBeLessThanOrEqual(140)
    expect(short(long)).toMatch(/word…$/)
    expect(short('Short.')).toBe('Short.')
    expect(curly(`What's next`)).toBe('What’s next')
    expect(curly(`The "aha" moment ('90s style)`)).toBe('The “aha” moment (’90s style)')
    expect(curly(`'Quoted' and "done".`)).toBe('‘Quoted’ and “done”.')
  })
})
