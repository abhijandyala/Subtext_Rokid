// Phone app plan §6: the phone runs the Rokid glasses through notes-service.
// A fake speech-service answers controller_hello with device_status, records what we send the
// glasses (device_start, device_end, lens_action) and can push mirrored messages and the review.
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { DEFAULT_SETTINGS, normalizeSettings, presetSettings } from '../../glasses-app/src/contract/settings.ts'
import { GlassesRelay, newSessionId, type DeviceLink } from '../src/glasses.ts'
import { createInvite, joinWithInvite } from '../src/pairing.ts'
import { Store } from '../src/store.ts'
import { running, until, type Running } from './helpers.ts'

type Msg = Record<string, unknown> & { type: string; msg_id: string }
const servers: WebSocketServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise(r => (s.clients.forEach(c => c.terminate()), s.close(r)))
})

const DEVICE = { device_id: 'rokid-test', agent_version: 'rokid-1.2.0', settings_support: true }

/** speech-service, as far as the controller socket goes. `glasses` is whether a glasses socket is "connected". */
async function fakeSpeech(opts: { glasses?: boolean } = {}) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  servers.push(wss)
  await new Promise(r => wss.once('listening', r))
  const got: Msg[] = []
  let sock: WebSocket | null = null
  let n = 0
  let glasses = opts.glasses ?? true
  const send = (body: Record<string, unknown>) => sock!.send(JSON.stringify({ v: 0, msg_id: `svc-t-${++n}`, ...body }))
  const status = (extra: Record<string, unknown> = {}) => send({ type: 'device_status', connected: glasses, ...(glasses ? { device: DEVICE } : {}), ...extra })
  wss.on('connection', ws => {
    sock = ws
    ws.on('message', d => {
      const m = JSON.parse(d.toString()) as Msg
      got.push(m)
      if (m.type === 'controller_hello') status({ phase: 'idle' })
    })
  })
  const p = (wss.address() as { port: number }).port
  return {
    url: `ws://127.0.0.1:${p}/prep`,
    got,
    of: (type: string) => got.filter(m => m.type === type),
    connected: () => sock?.readyState === 1,
    send,
    status,
    setGlasses: (on: boolean) => (glasses = on),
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

async function setup(opts: { glasses?: boolean; startMs?: number; endMs?: number; idleMs?: number } = {}) {
  const speech = await fakeSpeech(opts)
  const r = await running({ prepUrl: speech.url, seedDemo: false, glassesStartMs: opts.startMs, glassesEndMs: opts.endMs, glassesIdleGraceMs: opts.idleMs })
  await until('controller link', () => speech.connected() && r.svc.prep.state === 'connected' && r.svc.glasses.view().seen_at !== null)
  await call(r, 'PUT', '/talks/talk-1', { title: 'Pitch', presenters: [{ presenter_id: 'p1', name: 'Abhi', wears_glasses: true }] })
  return { r, speech }
}

/** Start, and have the "glasses" answer the way speech-service reports them. */
async function startLive(r: Running, speech: Awaited<ReturnType<typeof fakeSpeech>>) {
  const res = await call(r, 'POST', '/talks/talk-1/glasses/start')
  expect(res.status).toBe(200)
  const sid = res.json!.session_id as string
  await until('device_start', () => speech.of('device_start').some(m => m.session_id === sid))
  speech.status({ phase: 'live', session_id: sid, talk_id: 'talk-1' })
  await until('live', () => r.svc.glasses.view('talk-1').run?.state === 'live')
  return sid
}

describe('glasses relay: link and status', () => {
  it('says controller_hello on connect, keeps device_status, and reports it on /glasses and /health', async () => {
    const { r, speech } = await setup()
    expect(speech.of('controller_hello')).toHaveLength(1)
    expect(speech.of('controller_hello')[0]).toMatchObject({ v: 0, name: 'notes-service' })
    const g = await call(r, 'GET', '/glasses')
    expect(g.status).toBe(200)
    expect(g.json).toMatchObject({ link: 'connected', connected: true, device: DEVICE, run: null })
    expect(typeof g.json!.seen_at).toBe('string')
    const h = (await (await fetch(`http://127.0.0.1:${r.svc.port}/health`)).json()) as { glasses: unknown }
    expect(h.glasses).toEqual({ connected: true })
  })

  it('glasses leaving are reported; a dropped link forgets them', async () => {
    const { r, speech } = await setup()
    speech.setGlasses(false)
    speech.status()
    await until('gone', () => !r.svc.glasses.connected)
    expect((await call(r, 'GET', '/glasses')).json).toMatchObject({ link: 'connected', connected: false, device: null })
    speech.setGlasses(true)
    speech.status({ phase: 'idle' })
    await until('back', () => r.svc.glasses.connected)
    await speech.close()
    await until('offline', () => r.svc.prep.state === 'offline')
    expect((await call(r, 'GET', '/glasses')).json).toMatchObject({ link: 'offline', connected: false, device: null, seen_at: null })
  })

  it('needs the owner token', async () => {
    const { r } = await setup()
    const res = await fetch(`http://127.0.0.1:${r.svc.port}/glasses`)
    expect(res.status).toBe(401)
  })
})

describe('glasses relay: Start', () => {
  it('makes a session row and sends device_start with the talk’s settings', async () => {
    const { r, speech } = await setup()
    const res = await call(r, 'POST', '/talks/talk-1/glasses/start')
    expect(res.status).toBe(200)
    const sid = res.json!.session_id as string
    expect(sid).toMatch(/^rk-[0-9a-z]+-[\w]{4}$/)
    expect(r.svc.store.getSession(sid)).toMatchObject({ talk_id: 'talk-1', state: 'live' })
    await until('device_start', () => speech.of('device_start').length === 1)
    const ds = speech.of('device_start')[0]
    expect(ds).toMatchObject({ v: 0, talk_id: 'talk-1', session_id: sid })
    expect(ds.settings).toEqual(normalizeSettings(DEFAULT_SETTINGS))
    expect((await call(r, 'GET', '/talks/talk-1/glasses')).json).toMatchObject({ session_id: sid, run: { state: 'starting', talk_id: 'talk-1' } })
  })

  it('uses the talk’s saved settings, else the saved default', async () => {
    const { r, speech } = await setup()
    await call(r, 'PUT', '/settings/default', { settings: presetSettings('calm') })
    let sid = (await call(r, 'POST', '/talks/talk-1/glasses/start')).json!.session_id
    await until('first', () => speech.of('device_start').length === 1)
    expect(speech.of('device_start')[0].settings).toMatchObject({ preset: 'calm', cues: { wait_ms: 2000 } })
    speech.status({ phase: 'ended', session_id: sid })
    await until('ended', () => r.svc.glasses.view('talk-1').run?.state === 'ended')
    await call(r, 'PUT', '/talks/talk-1/settings', { settings: { ...presetSettings('coach'), lens: { ...DEFAULT_SETTINGS.lens, text_size: 'xl' } } })
    sid = (await call(r, 'POST', '/talks/talk-1/glasses/start')).json!.session_id
    await until('second', () => speech.of('device_start').length === 2)
    expect(speech.of('device_start')[1]).toMatchObject({ session_id: sid, settings: { preset: 'coach', lens: { text_size: 'xl' }, cues: { wait_ms: 1000 } } })
  })

  it('refuses when the cue server is unreachable (503 offline)', async () => {
    const { r, speech } = await setup()
    await speech.close()
    await until('offline', () => r.svc.prep.state === 'offline')
    const res = await call(r, 'POST', '/talks/talk-1/glasses/start')
    expect(res).toEqual({ status: 503, json: { error: 'Cue server unreachable', code: 'offline' } })
    expect(r.svc.store.listSessions('talk-1')).toHaveLength(0)
  })

  it('refuses without glasses (409 no_glasses)', async () => {
    const { r } = await setup({ glasses: false })
    const res = await call(r, 'POST', '/talks/talk-1/glasses/start')
    expect(res).toEqual({ status: 409, json: { error: 'Glasses not connected', code: 'no_glasses' } })
    expect(r.svc.store.listSessions('talk-1')).toHaveLength(0)
  })

  it('refuses a second Start while one runs, for any talk (409 busy)', async () => {
    const { r, speech } = await setup()
    await call(r, 'PUT', '/talks/talk-2', { title: 'Other', presenters: [{ presenter_id: 'p9', name: 'Sam' }] })
    await startLive(r, speech)
    expect(await call(r, 'POST', '/talks/talk-1/glasses/start')).toEqual({ status: 409, json: { error: 'A pitch is already running', code: 'busy' } })
    expect((await call(r, 'POST', '/talks/talk-2/glasses/start')).json).toMatchObject({ code: 'busy' })
    expect(speech.of('device_start')).toHaveLength(1)
  })

  it('unknown talk: 404', async () => {
    const { r } = await setup()
    expect((await call(r, 'POST', '/talks/nope/glasses/start')).status).toBe(404)
    expect((await call(r, 'GET', '/talks/nope/glasses')).status).toBe(404)
  })

  it('no answer within the timeout: back to idle with an error, the row deleted, the glasses told to stop', async () => {
    const { r, speech } = await setup({ startMs: 300 })
    const sid = (await call(r, 'POST', '/talks/talk-1/glasses/start')).json!.session_id
    await until('idle', () => r.svc.glasses.view('talk-1').run?.state === 'idle', 3000)
    const v = (await call(r, 'GET', '/talks/talk-1/glasses')).json!
    expect(v.run).toMatchObject({ state: 'idle', session_id: sid, error: 'Glasses didn’t start. Is Subtext open on the glasses?' })
    expect(r.svc.store.getSession(sid)).toBeUndefined()
    await until('device_end', () => speech.of('device_end').some(m => m.session_id === sid))
    // and a new Start is allowed
    expect((await call(r, 'POST', '/talks/talk-1/glasses/start')).status).toBe(200)
  })

  it('a device_status error about the session: back to idle with that error', async () => {
    const { r, speech } = await setup()
    const sid = (await call(r, 'POST', '/talks/talk-1/glasses/start')).json!.session_id
    speech.status({ phase: 'idle', error: 'busy', about_session_id: sid })
    await until('idle', () => r.svc.glasses.view('talk-1').run?.state === 'idle')
    expect(r.svc.glasses.view('talk-1').run?.error).toBe('The glasses are already running a pitch')
    expect(r.svc.store.getSession(sid)).toBeUndefined()
  })

  it('goes live on the first mirrored message, even before device_status says so', async () => {
    const { r, speech } = await setup()
    const sid = (await call(r, 'POST', '/talks/talk-1/glasses/start')).json!.session_id
    speech.send({ type: 'service_status', session_id: sid, state: 'listening' })
    await until('live', () => r.svc.glasses.view('talk-1').run?.state === 'live')
  })
})

describe('glasses relay: the mirror', () => {
  it('buffers mirrored messages per session with a seq; the phone reads them since a cursor', async () => {
    const { r, speech } = await setup()
    const sid = await startLive(r, speech)
    speech.send({ type: 'cue_clear', session_id: sid, cue_id: 'c0' })
    speech.send({ type: 'pause_start', session_id: sid, at_ms: 1000 })
    speech.send({ type: 'transcript_update', session_id: sid, text: 'hello' })
    speech.send({ type: 'pause_end', session_id: 'someone-elses', at_ms: 1 }) // not ours: ignored
    speech.send({ type: 'prep_result', talk_id: 'talk-1', session_id: sid, basis: [] }) // never mirrored
    await until('3 events', () => r.svc.glasses.talkView('talk-1', 0).events.length === 3)
    const all = (await call(r, 'GET', '/talks/talk-1/glasses?since=0')).json!
    expect(all).toMatchObject({ link: 'connected', connected: true, session_id: sid, run: { state: 'live' }, next: 3, review_ready: false, simulated: false })
    expect(all.events.map((e: any) => [e.seq, e.msg.type])).toEqual([
      [1, 'cue_clear'],
      [2, 'pause_start'],
      [3, 'transcript_update'],
    ])
    expect(all.events[0].msg).toMatchObject({ v: 0, msg_id: expect.stringMatching(/^svc-t-/), cue_id: 'c0' })
    const after = (await call(r, 'GET', '/talks/talk-1/glasses?since=2')).json!
    expect(after.events.map((e: any) => e.seq)).toEqual([3])
    expect(after.next).toBe(3)
    const none = (await call(r, 'GET', '/talks/talk-1/glasses?since=3')).json!
    expect(none).toMatchObject({ events: [], next: 3 })
    // A cursor from before a restart starts over.
    expect((await call(r, 'GET', '/talks/talk-1/glasses?since=99')).json!.events).toHaveLength(3)
  })

  it('a repeated msg_id is kept once', async () => {
    const { r, speech } = await setup()
    const sid = await startLive(r, speech)
    for (let i = 0; i < 2; i++) speech.send({ type: 'pause_start', session_id: sid, at_ms: 5, msg_id: 'svc-dup-1' })
    speech.send({ type: 'pause_end', session_id: sid, at_ms: 6 })
    await until('end', () => r.svc.glasses.talkView('talk-1', 0).events.some(e => e.msg.type === 'pause_end'))
    expect(r.svc.glasses.talkView('talk-1', 0).events).toHaveLength(2)
  })
})

describe('glasses relay: End, review, lens', () => {
  it('End sends device_end; the review is stored and the run ends', async () => {
    const { r, speech } = await setup()
    const sid = await startLive(r, speech)
    const res = await call(r, 'POST', '/talks/talk-1/glasses/end')
    expect(res).toEqual({ status: 200, json: { session_id: sid } })
    await until('device_end', () => speech.of('device_end').some(m => m.session_id === sid))
    expect(r.svc.glasses.view('talk-1').run?.state).toBe('ending')
    // a second press (or a second phone) is fine
    expect((await call(r, 'POST', '/talks/talk-1/glasses/end')).status).toBe(200)
    expect(speech.of('device_end')).toHaveLength(1)
    speech.send({ type: 'session_review', session_id: sid, simulated: true, summary: { words: 120 } })
    await until('ended', () => r.svc.glasses.view('talk-1').run?.state === 'ended')
    expect(r.svc.store.getSession(sid)).toMatchObject({ state: 'ended' })
    expect(r.svc.store.getReview(sid)?.body).toMatchObject({ type: 'session_review', summary: { words: 120 } })
    const v = (await call(r, 'GET', '/talks/talk-1/glasses')).json!
    expect(v).toMatchObject({ review_ready: true, simulated: true, run: { state: 'ended' } })
    expect(v.events.at(-1).msg.type).toBe('session_review')
    expect((await call(r, 'GET', `/sessions/${sid}/review`)).json).toMatchObject({ pending: false, review: { summary: { words: 120 } } })
    // ended → a new Start is allowed
    expect((await call(r, 'POST', '/talks/talk-1/glasses/start')).status).toBe(200)
  })

  it('device_status phase ended ends the run before the review; the review still lands', async () => {
    const { r, speech } = await setup()
    const sid = await startLive(r, speech)
    await call(r, 'POST', '/talks/talk-1/glasses/end')
    speech.status({ phase: 'ended', session_id: sid, talk_id: 'talk-1' })
    await until('ended', () => r.svc.glasses.view('talk-1').run?.state === 'ended')
    expect(r.svc.store.getSession(sid)?.state).toBe('ended')
    expect((await call(r, 'GET', '/talks/talk-1/glasses')).json!.review_ready).toBe(false)
    speech.send({ type: 'session_review', session_id: sid })
    await until('review', () => !!r.svc.store.getReview(sid))
    expect((await call(r, 'GET', '/talks/talk-1/glasses')).json!.review_ready).toBe(true)
  })

  it('a pitch the glasses end themselves (back in standby) ends here too', async () => {
    const { r, speech } = await setup({ idleMs: 200 })
    const sid = await startLive(r, speech)
    speech.status({ phase: 'idle' })
    await until('ended', () => r.svc.glasses.view('talk-1').run?.state === 'ended')
    expect(r.svc.store.getSession(sid)?.state).toBe('ended')
    // and the review is asked for again, in case it went out while we weren't listening
    await until('fetch', () => speech.of('device_end').some(m => m.session_id === sid))
  })

  it('speech-service restarted mid-pitch: idle then the glasses resume the session; the run stays live', async () => {
    const { r, speech } = await setup({ idleMs: 300 })
    const sid = await startLive(r, speech)
    // the glasses' device_hello reaches a server that forgot the pitch, then their session_start resumes it
    speech.status({ phase: 'idle' })
    speech.status({ phase: 'live', session_id: sid, talk_id: 'talk-1' })
    await new Promise(res => setTimeout(res, 600))
    expect(r.svc.glasses.view('talk-1').run?.state).toBe('live')
    expect(r.svc.store.getSession(sid)?.state).toBe('live')
    expect(speech.of('device_end')).toHaveLength(0)
    expect((await call(r, 'POST', '/talks/talk-1/glasses/end')).status).toBe(200)
  })

  it('the review went out while the link was down: an "ended" status asks for it again', async () => {
    const { r, speech } = await setup()
    const sid = await startLive(r, speech)
    speech.status({ phase: 'ended', session_id: sid, talk_id: 'talk-1' })
    await until('ended', () => r.svc.glasses.view('talk-1').run?.state === 'ended')
    await until('asked', () => speech.of('device_end').some(m => m.session_id === sid))
    speech.send({ type: 'session_review', session_id: sid })
    await until('review', () => (r.svc.glasses.talkView('talk-1', 0) as { review_ready: boolean }).review_ready)
  })

  it('a lens tap refused while Start is on its way does not fail the Start', async () => {
    const { r, speech } = await setup()
    const sid = (await call(r, 'POST', '/talks/talk-1/glasses/start')).json!.session_id
    expect((await call(r, 'POST', '/talks/talk-1/glasses/lens', { action: 'hide' })).status).toBe(204)
    speech.status({ phase: 'idle', error: 'unknown_session', about_session_id: sid })
    await new Promise(res => setTimeout(res, 150))
    expect(r.svc.glasses.view('talk-1').run).toMatchObject({ state: 'starting', session_id: sid })
    expect(r.svc.store.getSession(sid)).toBeDefined()
    speech.status({ phase: 'live', session_id: sid, talk_id: 'talk-1' })
    await until('live', () => r.svc.glasses.view('talk-1').run?.state === 'live')
  })

  it('a Start given up on that reaches the glasses late is stopped, and Start is not stuck on busy', async () => {
    const { r, speech } = await setup({ startMs: 200 })
    const sid = (await call(r, 'POST', '/talks/talk-1/glasses/start')).json!.session_id
    await until('idle', () => r.svc.glasses.view('talk-1').run?.state === 'idle', 3000)
    await until('first stop', () => speech.of('device_end').filter(m => m.session_id === sid).length === 1)
    // the glasses start it anyway
    speech.status({ phase: 'live', session_id: sid, talk_id: 'talk-1' })
    await until('stopped again', () => speech.of('device_end').filter(m => m.session_id === sid).length === 2)
    const busy = await call(r, 'POST', '/talks/talk-1/glasses/start')
    expect(busy).toMatchObject({ status: 409, json: { code: 'busy' } })
    await until('stopped a third time', () => speech.of('device_end').filter(m => m.session_id === sid).length === 3)
    expect(new Set(speech.of('device_end').map(m => m.msg_id)).size).toBe(3)
    speech.status({ phase: 'ended', session_id: sid, talk_id: 'talk-1' })
    expect((await call(r, 'POST', '/talks/talk-1/glasses/start')).status).toBe(200)
  })

  it('the cue server refusing a session for its limit fails the Start with a readable error', async () => {
    const { r, speech } = await setup()
    const sid = (await call(r, 'POST', '/talks/talk-1/glasses/start')).json!.session_id
    speech.status({ phase: 'idle', error: 'server_full', about_session_id: sid })
    await until('idle', () => r.svc.glasses.view('talk-1').run?.state === 'idle')
    expect(r.svc.glasses.view('talk-1').run?.error).toBe('The cue server is too busy. Try again in a minute.')
  })

  it('nothing comes back after End: ended anyway with an error, after the backstop', async () => {
    const { r, speech } = await setup({ endMs: 300 })
    const sid = await startLive(r, speech)
    await call(r, 'POST', '/talks/talk-1/glasses/end')
    await until('ended', () => r.svc.glasses.view('talk-1').run?.state === 'ended', 3000)
    expect(r.svc.glasses.view('talk-1').run?.error).toBe('The pitch ended, but no review came back.')
    expect(r.svc.store.getSession(sid)?.state).toBe('ended')
  })

  it('End and lens with nothing running: 409', async () => {
    const { r } = await setup()
    expect(await call(r, 'POST', '/talks/talk-1/glasses/end')).toEqual({ status: 409, json: { error: 'No pitch is running', code: 'not_running' } })
    expect((await call(r, 'POST', '/talks/talk-1/glasses/lens', { action: 'hide' })).status).toBe(409)
  })

  it('lens hide/show reaches the glasses as lens_action', async () => {
    const { r, speech } = await setup()
    const sid = await startLive(r, speech)
    expect((await call(r, 'POST', '/talks/talk-1/glasses/lens', { action: 'hide' })).status).toBe(204)
    expect((await call(r, 'POST', '/talks/talk-1/glasses/lens', { action: 'show' })).status).toBe(204)
    expect((await call(r, 'POST', '/talks/talk-1/glasses/lens', { action: 'dim' })).status).toBe(400)
    await until('two', () => speech.of('lens_action').length === 2)
    expect(speech.of('lens_action').map(m => [m.session_id, m.action])).toEqual([
      [sid, 'hide'],
      [sid, 'show'],
    ])
    expect(new Set(speech.of('lens_action').map(m => m.msg_id)).size).toBe(2)
  })

  it('a running talk can’t be deleted', async () => {
    const { r, speech } = await setup()
    await startLive(r, speech)
    expect((await call(r, 'DELETE', '/talks/talk-1')).status).toBe(409)
  })

  it('after a restart, a pitch still live on the glasses is picked up so End works', async () => {
    const { r, speech } = await setup()
    const sid = await startLive(r, speech)
    await r.restart()
    await until('relinked', () => r.svc.prep.state === 'connected' && r.svc.glasses.view().seen_at !== null)
    expect(r.svc.glasses.view('talk-1').run).toBeNull()
    speech.status({ phase: 'live', session_id: sid, talk_id: 'talk-1' })
    await until('adopted', () => r.svc.glasses.view('talk-1').run?.state === 'live')
    expect((await call(r, 'POST', '/talks/talk-1/glasses/end')).json).toEqual({ session_id: sid })
  })
})

describe('settings', () => {
  it('GET gives the defaults, unsaved; PUT normalizes and saves, per talk and as the default', async () => {
    const { r } = await setup()
    expect((await call(r, 'GET', '/talks/talk-1/settings')).json).toEqual({ settings: normalizeSettings(DEFAULT_SETTINGS), saved: false })
    expect((await call(r, 'GET', '/settings/default')).json).toEqual({ settings: normalizeSettings(DEFAULT_SETTINGS), saved: false })
    const put = await call(r, 'PUT', '/talks/talk-1/settings', { settings: { preset: 'custom', lens: { text_size: 'huge', auto_hide_s: 999 }, cues: { wait_ms: 1200 }, extra: 1 } })
    expect(put.status).toBe(200)
    expect(put.json!.saved).toBe(true)
    expect(put.json!.settings).toMatchObject({ preset: 'custom', lens: { text_size: 'normal', auto_hide_s: 60 }, cues: { wait_ms: 1200 } })
    expect(put.json!.settings.extra).toBeUndefined()
    expect((await call(r, 'GET', '/talks/talk-1/settings')).json).toEqual(put.json)
    // the saved default applies to talks without their own
    await call(r, 'PUT', '/talks/talk-2', { title: 'Other', presenters: [{ presenter_id: 'p9', name: 'Sam' }] })
    await call(r, 'PUT', '/settings/default', { settings: presetSettings('coach') })
    expect((await call(r, 'GET', '/settings/default')).json).toEqual({ settings: presetSettings('coach'), saved: true })
    expect((await call(r, 'GET', '/talks/talk-2/settings')).json).toEqual({ settings: presetSettings('coach'), saved: false })
    expect((await call(r, 'GET', '/talks/talk-1/settings')).json!.settings.preset).toBe('custom')
  })

  it('PUT needs a settings object; unknown talk is 404; deleting the talk forgets them', async () => {
    const { r } = await setup()
    expect((await call(r, 'PUT', '/talks/talk-1/settings', { settings: 'calm' })).status).toBe(400)
    expect((await call(r, 'PUT', '/settings/default', {})).status).toBe(400)
    expect((await call(r, 'GET', '/talks/nope/settings')).status).toBe(404)
    await call(r, 'PUT', '/talks/talk-1/settings', { settings: presetSettings('calm') })
    expect((await call(r, 'DELETE', '/talks/talk-1')).status).toBe(204)
    expect(r.svc.store.getKv('settings:talk:talk-1')).toBeUndefined()
  })
})

describe('GlassesRelay on its own', () => {
  it('caps a session’s events at 2000, dropping old transcript lines first', () => {
    const store = new Store(':memory:')
    store.upsertTalk('t', 'T')
    const link: DeviceLink = { state: 'connected', sendDevice: () => true }
    const g = new GlassesRelay({ store, link, log: () => {} })
    g.deviceStatus({ type: 'device_status', connected: true, device: DEVICE, phase: 'idle' })
    const { session_id: sid } = g.start('t')
    g.mirror({ type: 'cue_clear', session_id: sid, msg_id: 'first' })
    for (let i = 0; i < 2500; i++) g.mirror({ type: 'transcript_update', session_id: sid, msg_id: `t${i}` })
    g.mirror({ type: 'pause_start', session_id: sid, msg_id: 'last' })
    const first = g.talkView('t', 0)
    expect(first.events).toHaveLength(500) // pages of 500
    const all = [...first.events]
    for (let next = first.next, page = g.talkView('t', next); page.events.length; next = page.next, page = g.talkView('t', next)) all.push(...page.events)
    expect(all).toHaveLength(2000)
    expect(all.filter(e => e.msg.type === 'transcript_update').length).toBeGreaterThanOrEqual(200)
    expect(all.length).toBeLessThanOrEqual(2000)
    expect(all[0].msg.msg_id).toBe('first')
    expect(all.at(-1)!.msg.msg_id).toBe('last')
    expect(all.at(-1)!.seq).toBe(2502)
    g.stop()
    store.close()
  })

  it('session ids look like rk-<base36 time>-<4 chars>', () => {
    const a = newSessionId()
    expect(a).toMatch(/^rk-[0-9a-z]+-[0-9A-Za-z]{4}$/)
    expect(newSessionId()).not.toBe(a)
  })
})

// Rokid (Dec 18): a pitch the phone started on the Rokid glasses has no app on the notes relay, so a
// teammate's Telegram note rides the cue-server link to the glasses, and their report comes back on it.
describe('teammate notes for a pitch on the Rokid glasses', () => {
  const ADHVIK = { id: 501, first_name: 'Adhvik' }
  async function withTeammate() {
    const { r, speech } = await setup()
    const s = r.svc.store
    joinWithInvite(s, createInvite(s, { talk_id: 'talk-1', recipient_presenter_id: 'p1' }).token, { id: ADHVIK.id, chat_id: ADHVIK.id, first_name: ADHVIK.first_name })
    const sid = await startLive(r, speech)
    return { r, speech, sid }
  }
  async function note(r: Running, text: string) {
    const u = r.tg.text(ADHVIK, text)
    await r.settle()
    const id = `tg-${ADHVIK.id}-${u.message.message_id}`
    await until('card', () => r.svc.store.getNote(id)?.status_message_id != null)
    return { id, card: r.svc.store.getNote(id)!.status_message_id! }
  }
  const state = (r: Running, id: string) => r.svc.store.getNote(id)?.state
  const cardOf = (r: Running, n: { card: number }) => r.tg.textOf(ADHVIK.id, n.card) ?? ''

  it('goes to the glasses through the cue server, shows on the phone’s mirror, and follows their report', async () => {
    const { r, speech, sid } = await withTeammate()
    const n = await note(r, 'Mention the pilot')
    await until('teammate_note sent', () => speech.of('teammate_note').length > 0)
    expect(speech.of('teammate_note')[0]).toMatchObject({ v: 0, session_id: sid, note_id: n.id, revision: 1, text: 'Mention the pilot', sender: { name: 'Adhvik' }, recipient_presenter_id: 'p1' })
    // Resent until the glasses say they hold it.
    await until('resent', () => speech.of('teammate_note').length >= 2)
    // The phone's lens mirror gets it once, however often it is resent.
    const poll = await call(r, 'GET', '/talks/talk-1/glasses?since=0')
    expect((poll.json!.events as Array<{ msg: Msg }>).filter(e => e.msg.type === 'teammate_note')).toHaveLength(1)

    speech.send({ type: 'note_state', session_id: sid, note_id: n.id, revision: 1, state: 'delivered' })
    await until('delivered', () => state(r, n.id) === 'delivered')
    const sentSoFar = speech.of('teammate_note').length
    speech.send({ type: 'note_state', session_id: sid, note_id: n.id, revision: 1, state: 'shown' })
    await until('shown', () => state(r, n.id) === 'shown')
    await until('card says shown', () => cardOf(r, n).startsWith('Shown to Abhi.'), 4000)
    expect(speech.of('teammate_note').length).toBe(sentSoFar) // no more resends once delivered

    // The cue server hears it said: the note is spoken.
    speech.send({ type: 'note_spoken', session_id: sid, note_id: n.id, evidence_utterance_id: 'u1' })
    await until('spoken', () => state(r, n.id) === 'spoken')
  })

  it('a withdrawn note is taken off the glasses; a report for another pitch’s note is ignored', async () => {
    const { r, speech, sid } = await withTeammate()
    const n = await note(r, 'Mention the pilot')
    await until('teammate_note sent', () => speech.of('teammate_note').length > 0)
    speech.send({ type: 'note_state', session_id: 'some-other-session', note_id: n.id, revision: 1, state: 'shown' })
    speech.send({ type: 'note_state', session_id: sid, note_id: n.id, revision: 1, state: 'delivered' })
    await until('delivered', () => state(r, n.id) === 'delivered')
    r.tg.press(ADHVIK, n.card, `wd:${n.id}`)
    await r.settle()
    expect(state(r, n.id)).toBe('withdrawn')
    await until('withdrawn sent', () => speech.of('teammate_note_withdrawn').some(m => m.note_id === n.id && m.session_id === sid))
  })
})
