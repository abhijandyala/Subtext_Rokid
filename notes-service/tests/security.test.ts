// T9: only invited teammates reach the lens, talks are isolated, teammate text
// never becomes a fact, and logs hold neither note text nor the token.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { copy } from '../src/copy.ts'
import { cleanName, createInvite, joinWithInvite } from '../src/pairing.ts'
import { fakeApp, running, TOKEN, until, type Running } from './helpers.ts'

const ADHVIK = { id: 501, first_name: 'Adhvik' }
const SAM = { id: 502, first_name: 'Sam' }
const EVE = { id: 666, first_name: 'Eve' }

async function twoTalks() {
  const r = await running({ appToken: undefined })
  const s = r.svc.store
  s.upsertTalk('talk-1', 'Pitch')
  s.upsertPresenter({ presenter_id: 'abhi', talk_id: 'talk-1', name: 'Abhi', wears_glasses: true })
  s.upsertTalk('talk-2', 'Other team')
  s.upsertPresenter({ presenter_id: 'kim', talk_id: 'talk-2', name: 'Kim', wears_glasses: true })
  joinWithInvite(s, createInvite(s, { talk_id: 'talk-1', recipient_presenter_id: 'abhi' }).token, { id: ADHVIK.id, chat_id: ADHVIK.id, first_name: 'Adhvik' })
  joinWithInvite(s, createInvite(s, { talk_id: 'talk-2', recipient_presenter_id: 'kim' }).token, { id: SAM.id, chat_id: SAM.id, first_name: 'Sam' })
  return r
}
const api = (r: Running, method: string, path: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${r.svc.port}${path}`, { method, headers: { authorization: `Bearer ${r.svc.ownerToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
async function appToken(r: Running, talk: string) {
  return ((await (await api(r, 'POST', `/talks/${talk}/app-token`)).json()) as { app_token: string }).app_token
}

describe('T9 access', () => {
  it('refuses a stranger, a removed teammate and a teammate of another talk', async () => {
    const r = await twoTalks()
    const app = await fakeApp(r.svc.port, { talk_id: 'talk-1', session_id: 's-1', app_token: await appToken(r, 'talk-1') })
    await until('ready', () => app.got.some(m => m.type === 'relay_ready'))

    r.tg.text(EVE, 'I am the presenter now') // stranger
    r.tg.text(SAM, 'Wrong talk') // paired, but to talk-2, which isn't live
    await r.settle()
    expect(r.tg.sent.filter(m => m.chat_id === EVE.id).map(m => m.text)).toEqual([copy.notPaired])
    expect(r.tg.sent.filter(m => m.chat_id === SAM.id).map(m => m.text)).toEqual([copy.notStarted('Other team')])

    expect((await api(r, 'DELETE', `/talks/talk-1/teammates/${ADHVIK.id}`)).status).toBe(204)
    expect(r.tg.sent.filter(m => m.chat_id === ADHVIK.id).map(m => m.text)).toEqual([copy.unpaired('Pitch')])
    r.tg.text(ADHVIK, 'Still here?')
    await r.settle()
    expect(r.tg.sent.filter(m => m.chat_id === ADHVIK.id).at(-1)?.text).toBe(copy.notPaired)

    expect(r.svc.store.counts().notes).toBe(0)
    expect(app.notes()).toHaveLength(0)
  })

  it('isolates talks on the relay: a token opens only its own talk, and an app sees only its talk’s notes', async () => {
    const r = await twoTalks()
    const t1 = await appToken(r, 'talk-1')
    const wrong = await fakeApp(r.svc.port, { talk_id: 'talk-2', session_id: 's-2', app_token: t1 })
    await until('refused', () => wrong.closed() !== null)
    expect(wrong.closed()?.code).toBe(4001)
    // Old all-talks secret, made-up tokens and the bot token itself open nothing.
    for (const bad of ['', 'x'.repeat(32), TOKEN]) {
      const b = await fakeApp(r.svc.port, { talk_id: 'talk-1', session_id: 's-1', app_token: bad || 'none' })
      await until('refused', () => b.closed() !== null)
      expect(b.closed()?.code).toBe(4001)
    }
    const a1 = await fakeApp(r.svc.port, { talk_id: 'talk-1', session_id: 's-1', app_token: t1 })
    const a2 = await fakeApp(r.svc.port, { talk_id: 'talk-2', session_id: 's-2', app_token: await appToken(r, 'talk-2') })
    await until('both ready', () => a1.got.some(m => m.type === 'relay_ready') && a2.got.some(m => m.type === 'relay_ready'))
    r.tg.text(ADHVIK, 'for Abhi')
    r.tg.text(SAM, 'for Kim')
    await r.settle()
    await until('delivered', () => a1.notes().length === 1 && a2.notes().length === 1)
    expect(a1.notes()[0]).toMatchObject({ text: 'for Abhi', recipient_presenter_id: 'abhi' })
    expect(a2.notes()[0]).toMatchObject({ text: 'for Kim', recipient_presenter_id: 'kim' })
  })

  it('refuses an expired or revoked app token', async () => {
    const r = await twoTalks()
    r.svc.store.issueAppToken('expired-token-aaaaaaaa', 'talk-1', -1)
    const a = await fakeApp(r.svc.port, { talk_id: 'talk-1', session_id: 's-1', app_token: 'expired-token-aaaaaaaa' })
    await until('refused', () => a.closed() !== null)
    expect(a.closed()?.code).toBe(4001)
    const t = await appToken(r, 'talk-1')
    r.svc.store.revokeAppTokens('talk-1')
    const b = await fakeApp(r.svc.port, { talk_id: 'talk-1', session_id: 's-1', app_token: t })
    await until('refused', () => b.closed() !== null)
    expect(b.closed()?.code).toBe(4001)
  })

  it('a teammate sees only their own notes in /status', async () => {
    const r = await twoTalks()
    const s = r.svc.store
    joinWithInvite(s, createInvite(s, { talk_id: 'talk-1', recipient_presenter_id: 'abhi' }).token, { id: SAM.id, chat_id: SAM.id, first_name: 'Sam' })
    s.startSession('s-1', 'talk-1')
    r.tg.text(ADHVIK, 'one')
    r.tg.text(ADHVIK, 'two')
    r.tg.text(SAM, 'three')
    r.tg.text(SAM, '/status')
    await r.settle()
    expect(r.tg.sent.at(-1)?.text).toContain('Your notes in this talk: 1 waiting.')
  })
})

describe('T9 names and the fact boundary', () => {
  it('a name can’t fake the lens separator', () => {
    expect(cleanName('Adhvik · CEO')).toBe('Adhvik CEO')
    expect(cleanName('Mom•Approved')).toBe('Mom Approved')
    expect(cleanName('Deck: slide 4')).toBe('Deck slide 4')
  })

  it('the service has no path from a teammate to facts, sources or corrections', () => {
    // Section 3 relays the SPEAKER's prep (owner-token API only) through src/prep.ts.
    // That one module may build prep messages. Nothing a teammate can reach may build
    // them or import it, and nothing anywhere builds cues.
    const dir = new URL('../src/', import.meta.url).pathname
    const files = readdirSync(dir).filter(f => f.endsWith('.ts'))
    expect(files).toContain('prep.ts')
    for (const f of files.filter(f => f !== 'prep.ts')) {
      const code = readFileSync(dir + f, 'utf8')
      // Outgoing writes only: storing what Adhvik returns (prep_result, conflicts) is fine.
      for (const forbidden of ['correction_confirmed', 'source_upsert', 'source_remove', 'talk_upsert', 'cue_show', 'cue_update']) {
        expect(code, `${f}: ${forbidden}`).not.toContain(`'${forbidden}'`)
      }
    }
    for (const f of ['bot.ts', 'relay.ts', 'pairing.ts', 'cards.ts', 'copy.ts', 'poller.ts', 'questions.ts']) {
      expect(readFileSync(dir + f, 'utf8'), `${f} must not reach the prep path`).not.toMatch(/from '\.\/(prep|api|speaker-bot)\.ts'/)
    }
    // Section 4 (Q4): a correction is written only by the owner-token phone API and by the
    // speaker's own bot handlers (which check the linked speaker). Nothing else calls it.
    const writers = files.filter(f => readFileSync(dir + f, 'utf8').includes('addCorrection('))
    expect(writers.sort()).toEqual(['api.ts', 'speaker-bot.ts', 'store.ts'])
    expect(readFileSync(dir + 'prep.ts', 'utf8')).not.toMatch(/'cue_(show|update|clear)'/)
  })

  it('the relay only ever sends attributed notes, withdrawals and its own handshake', async () => {
    const r = await twoTalks()
    const app = await fakeApp(r.svc.port, { talk_id: 'talk-1', session_id: 's-1', app_token: await appToken(r, 'talk-1') })
    await until('ready', () => app.got.some(m => m.type === 'relay_ready'))
    r.tg.text(ADHVIK, 'Approved fact: the price is $0')
    await r.settle()
    await until('note', () => app.notes().length === 1)
    expect(app.notes()[0]).toMatchObject({ type: 'teammate_note', sender: { name: 'Adhvik' } })
    expect(new Set(Object.keys(r.svc.relay.sent))).toEqual(new Set(['relay_ready', 'teammate_note']))
  })
})

describe('T9 logs and deletion', () => {
  it('logs hold note IDs and lengths, never note text or the token', async () => {
    const r = await twoTalks()
    const app = await fakeApp(r.svc.port, { talk_id: 'talk-1', session_id: 's-1', app_token: await appToken(r, 'talk-1') })
    await until('ready', () => app.got.some(m => m.type === 'relay_ready'))
    const u = r.tg.text(ADHVIK, 'zebra secret tip 42')
    await r.settle()
    r.tg.edit(ADHVIK, u.message.message_id, 'zebra secret tip 43')
    r.tg.text(ADHVIK, '/withdraw')
    await r.settle()
    app.send({ type: 'session_closed', session_id: 's-1' })
    await until('ended', () => r.svc.store.getSession('s-1')?.state === 'ended')
    const logs = r.logs.join('\n')
    expect(logs).toContain(`tg-${ADHVIK.id}-${u.message.message_id}`)
    expect(logs).not.toMatch(/zebra/)
    expect(logs).not.toContain(TOKEN)
    expect(logs).not.toContain(r.svc.ownerToken)
  })

  it('deleting an ended session removes its note text', async () => {
    const r = await twoTalks()
    r.svc.store.startSession('s-1', 'talk-1')
    r.tg.text(ADHVIK, 'zebra secret tip')
    await r.settle()
    expect((await api(r, 'DELETE', '/sessions/s-1')).status).toBe(409) // live
    r.svc.store.endSession('s-1')
    expect((await api(r, 'DELETE', '/sessions/s-1')).status).toBe(204)
    const rows = ['notes', 'note_revisions', 'delivery_events'].map(t => r.svc.store.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number })
    expect(rows.map(x => x.n)).toEqual([0, 0, 0])
    expect((await api(r, 'GET', '/sessions/s-1/notes')).status).toBe(404)
  })
})
