// P12: Save to Notion, against a fake Notion API (2026-03-11): the debrief and the decided facts,
// only when the speaker presses it. Long pages go in batches of 100 blocks.
import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { notionPageId } from '../src/notion.ts'
import { fakeApp, running, until, type Running } from './helpers.ts'

const closers: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
})

async function fakeNotion(status = 200) {
  const got: Array<{ method: string; path: string; headers: Record<string, unknown>; body: Record<string, any> }> = []
  const http = createServer((req, res) => {
    let b = ''
    req.on('data', c => (b += c))
    req.on('end', () => {
      got.push({ method: req.method!, path: req.url!, headers: req.headers, body: JSON.parse(b || '{}') })
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(status === 200 ? { object: 'page', id: 'page-1', url: 'https://www.notion.so/Debrief-page1' } : { message: 'nope' }))
    })
  })
  await new Promise<void>(r => http.listen(0, '127.0.0.1', () => r()))
  closers.push(() => new Promise(r => http.close(r)))
  return { root: `http://127.0.0.1:${(http.address() as { port: number }).port}`, got }
}
async function call(r: Running, method: string, path: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${r.svc.port}${path}`, { method, headers: { authorization: `Bearer ${r.svc.ownerToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> }
}

describe('P12 Save to Notion', () => {
  it('saves the debrief under the shared page, with the API version, in batches of 100 blocks', async () => {
    const notion = await fakeNotion()
    const r = await running({ notion: { token: 'secret_test', parentPageId: 'abc123', apiRoot: notion.root } })
    expect((await call(r, 'GET', '/notion')).json).toEqual({ configured: true })
    const app = await fakeApp(r.svc.port, { talk_id: 'talk-demo', session_id: 's-1' })
    await until('ready', () => app.got.some(m => m.type === 'relay_ready'))
    const transcript = Array.from({ length: 150 }, (_, i) => ({ utterance_id: `u-${i}`, start_ms: i * 2000, end_ms: i * 2000 + 1500, speaker: 'uncertain', text: `Line ${i}` }))
    const review = { v: 0, type: 'session_review', msg_id: 'rv-1', session_id: 's-1', transcript, gaps: [{ from_ms: 22000, to_ms: 25000, reason: 'mic_lost' }], review: { strengths: [{ text: 'You gave the price at 00:19.', at_ms: 19000, utterance_ids: ['u-9'], sources: [] }], pacing: [{ section_id: 's', title: 'The ask', planned_s: 30, actual_s: 12 }], answered_questions: [], open_questions: [], missed_points: [] } }
    expect((await call(r, 'PUT', '/sessions/s-1/review', review)).status).toBe(204)

    const out = await call(r, 'POST', '/sessions/s-1/notion')
    expect(out).toEqual({ status: 201, json: { id: 'page-1', url: 'https://www.notion.so/Debrief-page1' } })
    const [create, append] = notion.got
    expect(create).toMatchObject({ method: 'POST', path: '/v1/pages', headers: { authorization: 'Bearer secret_test', 'notion-version': '2026-03-11' } })
    expect(create.body.parent).toEqual({ type: 'page_id', page_id: 'abc123' })
    expect(create.body.properties.title.title[0].text.content).toMatch(/^Pitch review · Speaking cues · pitch · /)
    expect(create.body.children).toHaveLength(100)
    const texts = (bs: Array<Record<string, any>>) => bs.map(b => b[b.type].rich_text.map((t: any) => t.text.content).join(''))
    expect(texts(create.body.children)).toEqual(expect.arrayContaining(['What went well', '0:19 · You gave the price at 00:19.', 'Time by section', 'The ask: 12 s of 30 s (in time)', '0:22 · No audio for 3 s · Mic stopped.', '0:00 · Line 0']))
    expect(append).toMatchObject({ method: 'PATCH', path: '/v1/blocks/page-1/children' })
    expect(texts(append.body.children).slice(-2)).toEqual(['4:58 · Line 149', 'Subtext never fills a gap with guesses from your slides.'])
  })

  it('saves the decided facts; says plainly when Notion isn’t set up or refuses', async () => {
    const notion = await fakeNotion(404)
    const r = await running({ notion: { token: 'secret_test', parentPageId: 'abc123', apiRoot: notion.root } })
    const out = await call(r, 'POST', '/talks/talk-demo/notion/facts')
    expect(out.status).toBe(502)
    expect(out.json.error).toMatch(/can’t see the parent page/)
    expect(notion.got[0].body.properties.title.title[0].text.content).toBe('Decided facts · Speaking cues · pitch')

    const off = await running()
    expect((await call(off, 'GET', '/notion')).json).toEqual({ configured: false })
    expect((await call(off, 'POST', '/talks/talk-demo/notion/facts')).json.error).toBe('Notion isn’t connected yet.')
  })

  it('takes the parent page as a pasted link', () => {
    expect(notionPageId('https://www.notion.so/team/Speaking-cues-0123456789abcdef0123456789abcdef?pvs=4')).toBe('0123456789abcdef0123456789abcdef')
    expect(notionPageId('01234567-89ab-cdef-0123-456789abcdef')).toBe('0123456789abcdef0123456789abcdef')
  })
})
