// Section 3 P1: the talk store and the prep relay to Adhvik's service.
// A small fake prep endpoint records what the service sends and can reply.
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { running, until, type Running } from './helpers.ts'

type Msg = Record<string, unknown> & { type: string; msg_id: string }
const servers: WebSocketServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise(r => (s.clients.forEach(c => c.terminate()), s.close(r)))
})

/** Adhvik's side, as far as prep goes. */
async function fakePrep(port = 0) {
  const wss = new WebSocketServer({ port, host: '127.0.0.1' })
  servers.push(wss)
  await new Promise(r => wss.once('listening', r))
  const got: Msg[] = []
  const auth: Array<string | undefined> = []
  let sock: WebSocket | null = null
  wss.on('connection', (ws, req) => {
    auth.push(req.headers.authorization)
    sock = ws
    ws.on('message', d => got.push(JSON.parse(d.toString()) as Msg))
  })
  let n = 0
  const p = (wss.address() as { port: number }).port
  return {
    url: `ws://127.0.0.1:${p}/prep`,
    port: p,
    got,
    auth,
    of: (type: string) => got.filter(m => m.type === type),
    connected: () => sock?.readyState === 1,
    send: (body: Record<string, unknown>) => sock!.send(JSON.stringify({ v: 0, msg_id: `adhvik-${++n}`, ...body })),
    close: () => new Promise(r => (wss.clients.forEach(c => c.terminate()), wss.close(r))),
  }
}

async function call(r: Running, method: string, path: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${r.svc.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${r.svc.ownerToken}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: res.status === 204 ? null : ((await res.json()) as Record<string, any>) }
}

const DECK = [
  { ref: 'slide 3', kind: 'slide', text: '13 paying customers this month', readable: true },
  { ref: 'slide 4', kind: 'slide', text: 'First customer within 48 hours at $30 per month', readable: true },
  { ref: 'slide 5', kind: 'slide', text: '', readable: false },
]

async function setup() {
  const prep = await fakePrep()
  const r = await running({ prepUrl: prep.url, seedDemo: false })
  await until('prep link', () => prep.connected() && r.svc.prep.state === 'connected')
  await call(r, 'PUT', '/talks/talk-1', {
    title: 'Pitch',
    presenters: [
      { presenter_id: 'p1', name: 'Abhi', wears_glasses: true, sections: ['Problem', 'Ask'] },
      { presenter_id: 'p2', name: 'Adhvik', sections: ['Customers'] },
    ],
    wearer_presenter_id: 'p1',
    time_limit_s: 180,
  })
  return { r, prep }
}
const basisOf = async (r: Running) => ((await call(r, 'GET', '/talks/talk-1/sources')).json as unknown as Array<{ source_id: string; revision: number }>).map(s => ({ source_id: s.source_id, revision: s.revision }))

describe('P1 talk store and prep relay', () => {
  it('sends the talk plan as talk_upsert: team with sections, wearer and time limit', async () => {
    const { r, prep } = await setup()
    await until('talk_upsert', () => prep.of('talk_upsert').length > 0)
    expect(prep.of('talk_upsert').at(-1)).toMatchObject({
      talk_id: 'talk-1',
      title: 'Pitch',
      time_limit_s: 180,
      wearer_presenter_id: 'p1',
      team: [
        { presenter_id: 'p1', name: 'Abhi', sections: ['Problem', 'Ask'] },
        { presenter_id: 'p2', name: 'Adhvik', sections: ['Customers'] },
      ],
    })
    const talk = (await call(r, 'GET', '/talks/talk-1')).json!
    expect(talk).toMatchObject({ time_limit_s: 180, wearer_presenter_id: 'p1' })
    expect((await call(r, 'PUT', '/talks/talk-1', { title: 'Pitch', wearer_presenter_id: 'nobody' })).status).toBe(400)
    expect((await call(r, 'PUT', '/talks/talk-1', { title: 'Pitch', time_limit_s: 5 })).status).toBe(400)
    expect(((await call(r, 'GET', '/talks')).json as unknown as unknown[]).length).toBe(1)

    // P6: section budgets ride along with the time limit; no limit, no budgets.
    const plan = { title: 'Pitch', time_limit_s: 180, section_budgets: [{ title: 'Ask', seconds: 30 }, { title: 'Customers', seconds: 60 }] }
    expect((await call(r, 'PUT', '/talks/talk-1', plan)).status).toBe(200)
    await until('budgets relayed', () => (prep.of('talk_upsert').at(-1)?.section_budgets as unknown[] | undefined)?.length === 2)
    expect(prep.of('talk_upsert').at(-1)).toMatchObject({ time_limit_s: 180, section_budgets: plan.section_budgets, team: [{ sections: ['Problem', 'Ask'] }, { sections: ['Customers'] }] })
    expect((await call(r, 'GET', '/talks/talk-1')).json).toMatchObject({ section_budgets: plan.section_budgets })
    expect((await call(r, 'PUT', '/talks/talk-1', { ...plan, section_budgets: [{ title: 'Ask', seconds: 200 }] })).status).toBe(400) // more than the limit
    expect((await call(r, 'PUT', '/talks/talk-1', { title: 'Pitch', time_limit_s: null, section_budgets: [{ title: 'Ask', seconds: 30 }] })).status).toBe(400)
    expect((await call(r, 'PUT', '/talks/talk-1', { title: 'Pitch', time_limit_s: null })).status).toBe(200)
    expect((await call(r, 'GET', '/talks/talk-1')).json).toMatchObject({ time_limit_s: null, section_budgets: [] })
    await until('no limit relayed', () => prep.of('talk_upsert').at(-1)?.time_limit_s === undefined)
    expect(prep.of('talk_upsert').at(-1)).not.toHaveProperty('section_budgets')
  })

  it('P6: a teammate invite comes with its QR code', async () => {
    const { r } = await setup()
    const inv = await call(r, 'POST', '/talks/talk-1/invites', { recipient: 'p1' })
    expect(inv.status).toBe(201)
    expect(inv.json!.qr_svg).toMatch(/^<svg[\s\S]*<\/svg>\s*$/)
    expect(inv.json!.url).toMatch(/^https:\/\/t\.me\//)
  })

  it('stores a source and each new revision, and relays source_upsert with stable ids', async () => {
    const { r, prep } = await setup()
    const a = await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'deck', name: 'Pitch deck.pdf', format: 'pdf', units: DECK })
    expect(a.status).toBe(201)
    const b = await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'deck', format: 'pdf', units: DECK.slice(0, 2) })
    expect(b.status).toBe(200)
    await until('two upserts', () => prep.of('source_upsert').length === 2)
    expect(prep.of('source_upsert').map(m => [m.msg_id, m.revision, (m.units as unknown[]).length])).toEqual([
      ['su-deck-r1', 1, 3],
      ['su-deck-r2', 2, 2],
    ])
    expect(prep.of('source_upsert')[0]).toMatchObject({ name: 'Pitch deck.pdf', format: 'pdf', units: DECK })
    const list = (await call(r, 'GET', '/talks/talk-1/sources')).json as unknown as Array<Record<string, unknown>>
    expect(list).toMatchObject([{ source_id: 'deck', name: 'Pitch deck.pdf', revision: 2, units: 2, unreadable: 0, preview: '13 paying customers this month' }])
    expect((await call(r, 'GET', '/talks/talk-1/sources/deck')).json).toMatchObject({ revision: 2, units: DECK.slice(0, 2) })
  })

  it('keeps page pictures for the phone only, for the current revision', async () => {
    const { r, prep } = await setup()
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'deck', name: 'Pitch deck.pdf', format: 'pdf', units: DECK })
    const jpeg = `data:image/jpeg;base64,${Buffer.alloc(90_000, 7).toString('base64')}` // ~120 KB, over the plain limit
    expect((await call(r, 'PUT', '/talks/talk-1/sources/deck/pages/0', { revision: 1, image: jpeg })).status).toBe(204)
    expect((await call(r, 'PUT', '/talks/talk-1/sources/deck/pages/2', { revision: 1, image: jpeg })).status).toBe(204)
    expect((await call(r, 'GET', '/talks/talk-1/sources/deck')).json).toMatchObject({ pages: [0, 2] })
    expect((await call(r, 'GET', '/talks/talk-1/sources/deck/pages/2')).json).toEqual({ image: jpeg })
    expect(((await call(r, 'GET', '/talks/talk-1/sources')).json as unknown as Array<{ cover: string }>)[0].cover).toBe(jpeg)
    // Refused: a stale revision, a page that doesn't exist, something that isn't a picture.
    expect((await call(r, 'PUT', '/talks/talk-1/sources/deck/pages/0', { revision: 2, image: jpeg })).status).toBe(409)
    expect((await call(r, 'PUT', '/talks/talk-1/sources/deck/pages/1500', { revision: 1, image: jpeg })).status).toBe(400)
    expect((await call(r, 'PUT', '/talks/talk-1/sources/deck/pages/1', { revision: 1, image: 'data:text/html;base64,PGI+' })).status).toBe(400)
    // A new revision starts without pictures; the old ones go once it gets its own.
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'deck', format: 'pdf', units: DECK })
    expect((await call(r, 'GET', '/talks/talk-1/sources/deck')).json).toMatchObject({ revision: 2, pages: [] })
    expect((await call(r, 'GET', '/talks/talk-1/sources/deck/pages/0')).status).toBe(404)
    // Never sent to the assistant.
    expect(JSON.stringify(prep.of('source_upsert'))).not.toContain('data:image')
  })

  it('keeps an uploaded Word file for the phone only, current revision only', async () => {
    const { r, prep } = await setup()
    const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'doc', name: 'Script.docx', format: 'docx', units: DECK })
    const data = Buffer.alloc(3_000_000, 1).toString('base64') // 3 MB: well over the plain limits
    expect((await call(r, 'PUT', '/talks/talk-1/sources/doc/file', { revision: 1, mime: DOCX, data })).status).toBe(204)
    expect((await call(r, 'GET', '/talks/talk-1/sources/doc')).json).toMatchObject({ file: true })
    expect((await call(r, 'GET', '/talks/talk-1/sources/doc/file')).json).toEqual({ mime: DOCX, data })
    expect((await call(r, 'PUT', '/talks/talk-1/sources/doc/file', { revision: 1, mime: 'text/html', data })).status).toBe(400)
    expect((await call(r, 'PUT', '/talks/talk-1/sources/doc/file', { revision: 1, mime: DOCX, data: '<script>' })).status).toBe(400)
    expect((await call(r, 'PUT', '/talks/talk-1/sources/doc/file', { revision: 3, mime: DOCX, data })).status).toBe(409)
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'doc', format: 'docx', units: DECK })
    expect((await call(r, 'GET', '/talks/talk-1/sources/doc')).json).toMatchObject({ revision: 2, file: false })
    expect(JSON.stringify(prep.of('source_upsert'))).not.toContain(data.slice(0, 40))
  })

  it('takes a whole deck (well over the 16 KB request limit) and refuses bad material', async () => {
    const { r } = await setup()
    const units = Array.from({ length: 60 }, (_, i) => ({ ref: `slide ${i + 1}`, kind: 'slide', text: 'x'.repeat(1500), readable: true }))
    expect((await call(r, 'POST', '/talks/talk-1/sources', { name: 'Big deck', format: 'pdf', units })).status).toBe(201)
    expect((await call(r, 'POST', '/talks/talk-1/sources', { name: 'x', format: 'exe', units: DECK })).status).toBe(400)
    expect((await call(r, 'POST', '/talks/talk-1/sources', { name: 'x', format: 'pdf', units: [{ ref: 'p1', kind: 'slide', text: 'a' }] })).status).toBe(400)
    expect((await call(r, 'POST', '/talks/talk-1/sources', { name: 'x', format: 'pdf', units: [] })).status).toBe(400)
    expect((await call(r, 'POST', '/talks/nope/sources', { name: 'x', format: 'pdf', units: DECK })).status).toBe(404)
  })

  it('shows a result only while it matches the current material (replace and remove retire it)', async () => {
    const { r, prep } = await setup()
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'deck', name: 'Deck', format: 'pdf', units: DECK })
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'script', name: 'Script', format: 'text', units: [{ ref: 'para 6', kind: 'paragraph', text: '30 paying customers this month', readable: true }] })
    expect((await call(r, 'GET', '/talks/talk-1/prep')).json).toMatchObject({ pending: true, prep: null, assistant: 'connected' })
    expect(r.svc.health().assistant_simulated).toBe(null) // not known until it answers
    const basis = await basisOf(r)
    prep.send({ type: 'prep_result', talk_id: 'talk-1', basis, sections: [{ section_id: 's1', title: 'Customers', points: [] }], unreadable: [], simulated: true })
    await new Promise(res => setTimeout(res, 150))
    let view = (await call(r, 'GET', '/talks/talk-1/prep')).json!
    expect(view).toMatchObject({ pending: false, simulated: true, prep: { sections: [{ title: 'Customers' }] } })
    expect(r.svc.health().assistant_simulated).toBe(true) // the phone header says "assistant (simulated)"

    // Replacing the deck retires that result; a late reply about the old revision is dropped.
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'deck', name: 'Deck', format: 'pdf', units: DECK.slice(1) })
    expect((await call(r, 'GET', '/talks/talk-1/prep')).json).toMatchObject({ pending: true, prep: null })
    prep.send({ type: 'prep_result', talk_id: 'talk-1', basis, sections: [], unreadable: [] })
    await new Promise(res => setTimeout(res, 150))
    expect(r.logs.some(l => /prep_result for talk-1 dropped: based on old or removed material/.test(l))).toBe(true)
    expect(r.svc.health().assistant_simulated).toBe(false) // a real assistant doesn't mark its results
    expect((await call(r, 'GET', '/talks/talk-1/prep')).json).toMatchObject({ prep: null })

    // Removing the script: a result that still cites it is never shown.
    const now = await basisOf(r)
    prep.send({ type: 'prep_result', talk_id: 'talk-1', basis: now, sections: [{ section_id: 's1', title: 'With script', points: [] }], unreadable: [] })
    await new Promise(res => setTimeout(res, 150))
    expect((await call(r, 'GET', '/talks/talk-1/prep')).json).toMatchObject({ prep: { sections: [{ title: 'With script' }] } })
    expect((await call(r, 'DELETE', '/talks/talk-1/sources/script')).status).toBe(204)
    await until('source_remove', () => prep.of('source_remove').length === 1)
    expect(prep.of('source_remove')[0]).toMatchObject({ talk_id: 'talk-1', source_id: 'script' })
    view = (await call(r, 'GET', '/talks/talk-1/prep')).json!
    expect(view).toMatchObject({ prep: null, pending: true })
    expect((await call(r, 'GET', '/talks/talk-1/sources')).json!.map((s: { source_id: string }) => s.source_id)).toEqual(['deck'])
    expect((await call(r, 'DELETE', '/talks/talk-1/sources/script')).status).toBe(404)
  })

  it('versions decisions on a conflict: a stale one is refused with the latest; status goes saved → sent → in use', async () => {
    const { r, prep } = await setup()
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'deck', name: 'Deck', format: 'pdf', units: DECK })
    const basis = await basisOf(r)
    prep.send({
      type: 'conflicts',
      talk_id: 'talk-1',
      basis,
      conflicts: [{ conflict_id: 'k1', subject: 'Paying customers this month', options: [{ value: '13', source: { source_id: 'deck', revision: 1, ref: 'slide 3' } }, { value: '30', source: { source_id: 'script', revision: 1, ref: 'para 6' } }] }],
    })
    await new Promise(res => setTimeout(res, 150))
    let view = (await call(r, 'GET', '/talks/talk-1/prep')).json!
    expect(view).toMatchObject({ unresolved: 1, conflicts: [{ conflict_id: 'k1', version: 0, decision: null }] })

    const first = await call(r, 'POST', '/talks/talk-1/corrections', { conflict_id: 'k1', resolution: 'use_option', option_index: 1, version: 0 })
    expect(first.status).toBe(201)
    expect(first.json).toMatchObject({ resolution: 'use_option', option_index: 1, version: 1, via: 'phone', author_presenter_id: 'p1', status: 'sent' })
    await until('relayed', () => prep.of('correction_confirmed').length === 1)
    expect(prep.of('correction_confirmed')[0]).toMatchObject({ talk_id: 'talk-1', conflict_id: 'k1', resolution: 'use_option', option_index: 1, author: { presenter_id: 'p1', via: 'phone' } })

    // Someone decided from an old screen: refused, with the latest decision to show.
    const stale = await call(r, 'POST', '/talks/talk-1/corrections', { conflict_id: 'k1', resolution: 'use_option', option_index: 0, version: 0 })
    expect(stale.status).toBe(409)
    expect(stale.json!.latest).toMatchObject({ correction_id: first.json!.correction_id, option_index: 1 })

    const second = await call(r, 'POST', '/talks/talk-1/corrections', { conflict_id: 'k1', resolution: 'custom_value', value: '31', version: 1 })
    expect(second.json).toMatchObject({ version: 2, value: '31' })
    // The assistant's next result says it applies the newest decision.
    prep.send({ type: 'prep_result', talk_id: 'talk-1', basis, sections: [], unreadable: [], applied_corrections: [second.json!.correction_id] })
    await new Promise(res => setTimeout(res, 150))
    view = (await call(r, 'GET', '/talks/talk-1/prep')).json!
    expect(view.corrections.map((c: { version: number; status: string }) => [c.version, c.status])).toEqual([
      [1, 'replaced'],
      [2, 'in_use'],
    ])
    expect(view).toMatchObject({ unresolved: 0, conflicts: [{ conflict_id: 'k1', version: 2, decision: { value: '31' } }] })
    expect((await call(r, 'POST', '/talks/talk-1/corrections', { conflict_id: 'k1', point_id: 'x', resolution: 'exclude', version: 2 })).status).toBe(400)
  })

  it('a correction made while the assistant is away is saved, then sent on reconnect; every reconnect replays the talk with the same ids', async () => {
    const { r, prep } = await setup()
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'deck', name: 'Deck', format: 'pdf', units: DECK })
    await until('upsert', () => prep.of('source_upsert').length === 1)
    const port = prep.port
    await prep.close()
    await until('offline', () => r.svc.prep.state === 'offline')
    const c = await call(r, 'POST', '/talks/talk-1/corrections', { point_id: 'pt-9', resolution: 'exclude', version: 0 })
    expect(c.json).toMatchObject({ status: 'saved', point_id: 'pt-9' })
    expect(r.svc.health().assistant).toBe('offline')

    const again = await fakePrep(port)
    await until('replay', () => again.of('correction_confirmed').length === 1, 8000)
    expect(again.got.map(m => m.type)).toEqual(['controller_hello', 'talk_upsert', 'source_upsert', 'correction_confirmed'])
    expect(again.of('source_upsert')[0].msg_id).toBe('su-deck-r1')
    expect(again.of('correction_confirmed')[0]).toMatchObject({ point_id: 'pt-9', resolution: 'exclude' })
    expect(((await call(r, 'GET', '/talks/talk-1/prep')).json!.corrections as Array<{ status: string }>)[0].status).toBe('sent')
  }, 15_000)

  it('everything survives a restart', async () => {
    const { r, prep } = await setup()
    await call(r, 'POST', '/talks/talk-1/sources', { source_id: 'deck', name: 'Deck', format: 'pdf', units: DECK })
    await call(r, 'POST', '/talks/talk-1/corrections', { point_id: 'pt-1', resolution: 'exclude', version: 0 })
    prep.send({ type: 'prep_result', talk_id: 'talk-1', basis: await basisOf(r), sections: [{ section_id: 's', title: 'T', points: [] }], unreadable: [] })
    await new Promise(res => setTimeout(res, 150))
    await r.restart()
    const view = (await call(r, 'GET', '/talks/talk-1/prep')).json!
    expect(view).toMatchObject({ prep: { sections: [{ title: 'T' }] }, corrections: [{ point_id: 'pt-1' }] })
    expect((await call(r, 'GET', '/talks/talk-1/sources/deck')).json).toMatchObject({ revision: 1, units: DECK })
    expect((await call(r, 'GET', '/talks/talk-1')).json).toMatchObject({ time_limit_s: 180, wearer_presenter_id: 'p1' })
  })

  it('stores the session review (from the prep link or forwarded by the app) and deletes it with the session', async () => {
    const { r, prep } = await setup()
    r.svc.store.startSession('s-1', 'talk-1')
    expect((await call(r, 'GET', '/sessions/s-1/review')).json).toEqual({ pending: true })
    expect((await call(r, 'GET', '/talks/talk-1/sessions')).json).toMatchObject([{ session_id: 's-1', state: 'live', notes: 0, review: false, ended_at: null }])
    const review = { type: 'session_review', session_id: 's-1', transcript: [], gaps: [], review: { strengths: [], pacing: [], answered_questions: [], open_questions: [], missed_points: [] }, simulated: true }
    prep.send(review)
    await new Promise(res => setTimeout(res, 150))
    expect((await call(r, 'GET', '/sessions/s-1/review')).json).toMatchObject({ pending: false, simulated: true, review: { session_id: 's-1' } })
    prep.send({ ...review, session_id: 'ghost' })
    await new Promise(res => setTimeout(res, 150))
    expect(r.logs.some(l => l.includes('review for unknown session ghost dropped'))).toBe(true)
    expect((await call(r, 'PUT', '/sessions/s-1/review', { ...review, v: 0, msg_id: 'm', simulated: false })).status).toBe(204)
    expect((await call(r, 'GET', '/sessions/s-1/review')).json).toMatchObject({ simulated: false })
    expect((await call(r, 'GET', '/talks/talk-1/sessions')).json).toMatchObject([{ session_id: 's-1', review: true }])
    expect((await call(r, 'PUT', '/sessions/s-1/review', { type: 'other' })).status).toBe(400)
    r.svc.store.endSession('s-1')
    expect((await call(r, 'DELETE', '/sessions/s-1')).status).toBe(204)
    expect(r.svc.store.getReview('s-1')).toBeUndefined()
  })

  it('keeps the WebView probe report for the laptop to read (P0)', async () => {
    const { r } = await setup()
    expect((await call(r, 'GET', '/probe')).json).toBeNull()
    expect((await call(r, 'POST', '/probe', { file_input: 'picked', ua: 'test' })).status).toBe(204)
    expect((await call(r, 'GET', '/probe')).json).toMatchObject({ file_input: 'picked', ua: 'test' })
  })

  it('without a prep URL nothing is relayed and the phone is told so', async () => {
    const r = await running({ seedDemo: false })
    await call(r, 'PUT', '/talks/talk-1', { title: 'Pitch', presenters: [{ presenter_id: 'p1', name: 'Abhi', wears_glasses: true }] })
    expect(r.svc.health().assistant).toBe('off')
    const c = await call(r, 'POST', '/talks/talk-1/corrections', { point_id: 'pt-1', resolution: 'exclude', version: 0 })
    expect(c.json).toMatchObject({ status: 'saved' })
    expect((await call(r, 'GET', '/talks/talk-1/prep')).json).toMatchObject({ assistant: 'off' })
  })
})

describe('Rokid Step 3: the speech service token', () => {
  it('sends NOTES_PREP_TOKEN as a Bearer header on the prep socket, and never logs it', async () => {
    const prep = await fakePrep()
    const r = await running({ prepUrl: prep.url, prepToken: 'prep-token-abc123', seedDemo: false })
    await until('prep link', () => prep.connected())
    expect(prep.auth).toEqual(['Bearer prep-token-abc123'])
    expect(r.logs.join('\n')).not.toContain('prep-token-abc123')
  })

  it('sends no header without one, as before', async () => {
    const prep = await fakePrep()
    await running({ prepUrl: prep.url, seedDemo: false })
    await until('prep link', () => prep.connected())
    expect(prep.auth).toEqual([undefined])
  })
})
