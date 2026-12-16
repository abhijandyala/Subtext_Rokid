// Device relay (contract §8c): a fake glasses socket and a fake controller (notes-service's PrepLink).
import { afterEach, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { encodeAudioFrame, msToSamples, validateMessage, type ContractMessage, type DeviceStatus } from '../src/contract'
import { NO_LIMITS } from '../src/limits'
import { ScriptedTranscriber } from '../src/live/transcriber'
import { startServer } from '../src/server'

const fixture = fileURLToPath(new URL('../fixtures/demo-talk.json', import.meta.url))
let server: Awaited<ReturnType<typeof startServer>> | undefined
let lines: string[] = []
const sockets: WebSocket[] = []
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate()
  await server?.close()
  server = undefined
})

async function start(opts: { deviceEndFallbackMs?: number; limits?: Partial<typeof NO_LIMITS> } = {}) {
  lines = []
  server = await startServer({
    port: 0,
    preload: [fixture],
    ai: false,
    token: undefined,
    forgetMs: 60_000,
    limits: { ...NO_LIMITS, ...opts.limits },
    log: l => lines.push(l),
    deviceEndFallbackMs: opts.deviceEndFallbackMs ?? 150,
    makeTranscriber: () =>
      new ScriptedTranscriber([
        { start_ms: 500, end_ms: 3000, text: 'We signed our first customer in', speaker: 'wearer' },
        { start_ms: 5000, end_ms: 6000, text: 'two days.', speaker: 'wearer' },
      ]),
  })
  return server
}

interface Client {
  ws: WebSocket
  got: ContractMessage[]
  send: (m: Record<string, unknown>) => void
  of: <T extends ContractMessage['type']>(type: T) => Array<Extract<ContractMessage, { type: T }>>
  closed: Promise<void>
}

function open(port: number): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/session`)
    sockets.push(ws)
    const got: ContractMessage[] = []
    const closed = new Promise<void>(r => ws.on('close', () => r()))
    ws.on('message', (d, bin) => !bin && got.push(JSON.parse(String(d))))
    ws.on('open', () =>
      resolve({
        ws,
        got,
        closed,
        send: m => ws.send(JSON.stringify({ v: 0, msg_id: `t-${++n}`, ...m })),
        of: type => got.filter(m => m.type === type) as never,
      }),
    )
    ws.on('error', reject)
  })
}

let n = 0
const waitFor = async (check: () => unknown, ms = 3000) => {
  for (let t = 0; t < ms && !check(); t += 20) await new Promise(r => setTimeout(r, 20))
  if (!check()) throw new Error(`timed out waiting for ${check.toString()}`)
}
const lastStatus = (c: Client) => c.of('device_status').at(-1)
const hello = { type: 'device_hello', device_id: 'rokid-test', agent_version: 'rokid-test-1', settings_support: true, battery: 80, screen: { w: 480, h: 352 } }
const sessionStart = (session_id: string, settings?: Record<string, unknown>) => ({ type: 'session_start', talk_id: 'talk-demo', session_id, started_wall: new Date().toISOString(), audio: { encoding: 's16le', sample_rate: 16000, channels: 1 }, mic_source: 'glasses', ...(settings ? { settings } : {}) })

function frame(t: number, seq: number, speech: boolean) {
  const pcm = new Uint8Array(3200)
  const view = new DataView(pcm.buffer)
  for (let i = 0; i < 1600; i++) view.setInt16(i * 2, speech ? (i % 2 ? 3000 : -3000) : 0, true)
  return encodeAudioFrame({ source: 'glasses', speakerRole: 'self', direction: null, segmentId: 0, seq, sampleOffset: msToSamples(t), capturedMs: t }, pcm)
}
function talk(glasses: Client) {
  for (let t = 0, seq = 0; t < 8000; t += 100, seq++) glasses.ws.send(frame(t, seq, (t >= 500 && t < 3000) || (t >= 5000 && t < 6000)))
}

/** Glasses in standby and a controller that has said hello. */
async function pair() {
  const s = await start()
  const phone = await open(s.port)
  phone.send({ type: 'controller_hello', name: 'notes-service' })
  await waitFor(() => phone.of('device_status').length === 1)
  const glasses = await open(s.port)
  glasses.send(hello)
  await waitFor(() => lastStatus(phone)?.connected)
  return { s, phone, glasses }
}

/** Phone presses Start; the glasses answer the way the Rokid page does. */
async function startPitch(phone: Client, glasses: Client, session_id: string, settings: Record<string, unknown> = { cues: { wait_ms: 1000, min_gap_s: 0 } }) {
  phone.send({ type: 'device_start', talk_id: 'talk-demo', session_id, settings })
  await waitFor(() => glasses.of('device_start').some(m => m.session_id === session_id))
  const ds = glasses.of('device_start').find(m => m.session_id === session_id)!
  glasses.send(sessionStart(session_id)) // a build that doesn't copy settings: the server uses device_start's
  await waitFor(() => lastStatus(phone)?.phase === 'live' && lastStatus(phone)?.session_id === session_id)
  return ds
}

describe('device relay', () => {
  it('controller_hello gets the status at once; glasses hello and close update it', async () => {
    const s = await start()
    const phone = await open(s.port)
    phone.send({ type: 'controller_hello' })
    await waitFor(() => phone.of('device_status').length === 1)
    expect(phone.of('device_status')[0]).toMatchObject({ connected: false, phase: 'idle' })

    const glasses = await open(s.port)
    glasses.send(hello)
    await waitFor(() => lastStatus(phone)?.connected)
    expect(lastStatus(phone)).toMatchObject({ connected: true, phase: 'idle', device: { device_id: 'rokid-test', agent_version: 'rokid-test-1', settings_support: true, battery: 80, screen: { w: 480, h: 352 } } })
    expect(glasses.of('device_status')).toHaveLength(0) // the glasses aren't a controller

    glasses.ws.close()
    await waitFor(() => lastStatus(phone)?.connected === false)
    for (const m of phone.got) expect(validateMessage(m)).toMatchObject({ ok: true })
    const ids = phone.of('device_status').map(m => m.msg_id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('refuses a start with no glasses, and a second start while one is live', async () => {
    const s = await start()
    const phone = await open(s.port)
    phone.send({ type: 'device_start', talk_id: 'talk-demo', session_id: 's-none', settings: {} })
    await waitFor(() => lastStatus(phone)?.error)
    expect(lastStatus(phone)).toMatchObject({ connected: false, error: 'no_glasses', about_session_id: 's-none' })

    const glasses = await open(s.port)
    glasses.send(hello)
    await waitFor(() => lastStatus(phone)?.connected) // a device_start made it a controller
    await startPitch(phone, glasses, 's-one')
    phone.send({ type: 'device_start', talk_id: 'talk-demo', session_id: 's-two', settings: {} })
    await waitFor(() => lastStatus(phone)?.error === 'busy')
    expect(lastStatus(phone)).toMatchObject({ about_session_id: 's-two', session_id: 's-one', phase: 'live' })
    expect(glasses.of('device_start').map(m => m.session_id)).toEqual(['s-one'])
    // The same start again is a repeat, not an error.
    const before = phone.of('device_status').length
    phone.send({ type: 'device_start', talk_id: 'talk-demo', session_id: 's-one', settings: {} })
    await waitFor(() => phone.of('device_status').length > before)
    expect(lastStatus(phone)?.error).toBeUndefined()
  })

  it('start → session with the device_start settings → mirror → lens_action → end with a review', async () => {
    const { phone, glasses } = await pair()
    const ds = await startPitch(phone, glasses, 's-live', { preset: 'coach', cues: { wait_ms: 1000, min_gap_s: 0, noise: 'quiet' } })
    expect(ds.settings).toMatchObject({ preset: 'coach' })
    expect(lastStatus(phone)).toMatchObject({ connected: true, session_id: 's-live', talk_id: 'talk-demo', phase: 'live' })
    expect(lines.some(l => l.includes('s-live settings coach: wait 1000 ms, noise quiet'))).toBe(true)

    talk(glasses)
    await waitFor(() => glasses.of('cue_clear').length > 0 && phone.of('cue_clear').length > 0)
    // Same JSON, same msg_id, on both sockets; prep is not copied.
    const onLens = glasses.got.filter(m => m.type !== 'prep_result' && m.type !== 'conflicts')
    for (const type of ['pause_start', 'cue_show', 'transcript_update', 'cue_clear'] as const) {
      const a = glasses.of(type)
      expect(a.length, type).toBeGreaterThan(0)
      expect(phone.of(type), type).toEqual(a)
    }
    expect(phone.of('cue_show')[0].text).toBe('First customer · 48 hours')
    expect(phone.of('prep_result')).toHaveLength(0)
    expect(onLens.length).toBeGreaterThan(0)

    phone.send({ type: 'lens_action', session_id: 's-live', action: 'hide' })
    await waitFor(() => glasses.of('lens_action').length === 1)
    expect(glasses.of('lens_action')[0]).toMatchObject({ session_id: 's-live', action: 'hide' })

    phone.send({ type: 'device_end', session_id: 's-live' })
    await waitFor(() => glasses.of('device_end').length === 1)
    glasses.send({ type: 'session_end', session_id: 's-live', ended_wall: new Date().toISOString(), at_ms: 8000 }) // the glasses end it
    await waitFor(() => phone.of('session_review').length === 1 && lastStatus(phone)?.phase === 'ended')
    expect(phone.of('session_review')[0].msg_id).toBe(glasses.of('session_review')[0].msg_id)
    expect(lines.some(l => l.includes('no session_end from the glasses'))).toBe(false)
    // Review before "ended", so notes-service has it when the phone sees the phase.
    const at = (m: ContractMessage) => phone.got.indexOf(m)
    expect(at(phone.of('session_review')[0])).toBeLessThan(at(lastStatus(phone)!))

    // Back in standby: the next hello says idle, and a new pitch can start.
    glasses.send(hello)
    await waitFor(() => lastStatus(phone)?.phase === 'idle')
    expect(lastStatus(phone)?.session_id).toBeUndefined()
    await startPitch(phone, glasses, 's-again')
    for (const m of phone.got) expect(validateMessage(m), m.type).toMatchObject({ ok: true })
  })

  it('session_start settings win over device_start settings', async () => {
    const { phone, glasses } = await pair()
    phone.send({ type: 'device_start', talk_id: 'talk-demo', session_id: 's-own', settings: { preset: 'coach' } })
    await waitFor(() => glasses.of('device_start').length === 1)
    glasses.send(sessionStart('s-own', { preset: 'calm', cues: { wait_ms: 2000 } }))
    await waitFor(() => lastStatus(phone)?.phase === 'live')
    expect(lines.some(l => l.includes('s-own settings calm: wait 2000 ms'))).toBe(true)
  })

  it('a session without settings anywhere runs as before (no settings line)', async () => {
    const { phone, glasses } = await pair()
    glasses.send(sessionStart('s-plain'))
    await waitFor(() => lastStatus(phone)?.phase === 'live')
    expect(lines.some(l => l.includes('s-plain settings'))).toBe(false)
  })

  it('device_end: if the glasses never send session_end, the server ends it after the fallback', async () => {
    const { phone, glasses } = await pair()
    await startPitch(phone, glasses, 's-quiet')
    phone.send({ type: 'device_end', session_id: 's-quiet' })
    await waitFor(() => glasses.of('device_end').length === 1)
    expect(phone.of('session_review')).toHaveLength(0)
    await waitFor(() => phone.of('session_review').length === 1)
    expect(lines.some(l => l.includes('s-quiet: no session_end from the glasses; ending it here'))).toBe(true)
    await waitFor(() => lastStatus(phone)?.phase === 'ended')
    // Again after it ended: the same review once more.
    phone.send({ type: 'device_end', session_id: 's-quiet' })
    await waitFor(() => phone.of('session_review').length === 2)
    expect(phone.of('session_review')[1].msg_id).toBe(phone.of('session_review')[0].msg_id)
  })

  it('device_end with the glasses gone ends the session at once; the drop shows in the status', async () => {
    const { phone, glasses } = await pair()
    await startPitch(phone, glasses, 's-gone')
    glasses.ws.close()
    await waitFor(() => lastStatus(phone)?.connected === false)
    // The pitch is still there, waiting for the glasses to come back.
    expect(lastStatus(phone)).toMatchObject({ session_id: 's-gone', phase: 'live' })
    phone.send({ type: 'lens_action', session_id: 's-gone', action: 'show' })
    await waitFor(() => lastStatus(phone)?.error === 'no_glasses')
    phone.send({ type: 'device_end', session_id: 's-gone' })
    await waitFor(() => phone.of('session_review').length === 1)
    expect(lines.some(l => l.includes('no glasses socket, ending it here'))).toBe(true)
    await waitFor(() => lastStatus(phone)?.phase === 'ended')
  })

  it('glasses that come back to a pitch ended without them get its review, and the next Start works', async () => {
    // Found by scripts/sim-rokid-relay.mjs: before, the reattach got nothing (the glasses stayed "live"
    // forever and ignored the next device_start) and it cancelled the ended session's forget timer.
    const { s, phone, glasses } = await pair()
    await startPitch(phone, glasses, 's-away')
    glasses.ws.close()
    await waitFor(() => lastStatus(phone)?.connected === false)
    phone.send({ type: 'device_end', session_id: 's-away' })
    await waitFor(() => phone.of('session_review').length === 1)
    const review = phone.of('session_review')[0]

    const back = await open(s.port)
    back.send(hello)
    await waitFor(() => lastStatus(phone)?.connected && lastStatus(phone)?.phase === 'idle')
    back.send({ ...sessionStart('s-away'), resumed: 'reconnect' })
    await waitFor(() => back.of('session_review').length === 1)
    expect(back.of('session_review')[0]).toMatchObject({ session_id: 's-away', msg_id: review.msg_id })
    expect(lines.some(l => l.includes('s-away reattached after it ended'))).toBe(true)
    expect(phone.of('session_review')).toHaveLength(1) // the controllers already have it
    expect(lastStatus(phone)).toMatchObject({ connected: true, phase: 'idle' })
    back.send({ type: 'session_end', session_id: 's-away', ended_wall: new Date().toISOString(), at_ms: 0 }) // harmless
    await startPitch(phone, back, 's-after')
  })

  it('glasses back on a new socket but not yet resumed are still busy with their pitch', async () => {
    const { s, phone, glasses } = await pair()
    await startPitch(phone, glasses, 's-held')
    glasses.ws.close()
    await waitFor(() => lastStatus(phone)?.connected === false)
    const back = await open(s.port)
    back.send(hello)
    await waitFor(() => lastStatus(phone)?.connected && lastStatus(phone)?.phase === 'live')
    phone.send({ type: 'device_start', talk_id: 'talk-demo', session_id: 's-other', settings: {} })
    await waitFor(() => lastStatus(phone)?.about_session_id === 's-other')
    expect(lastStatus(phone)).toMatchObject({ error: 'busy', session_id: 's-held' })
    expect(back.of('device_start')).toHaveLength(0)
  })

  it('a glasses Start refused for the session limit is reported to the controllers', async () => {
    const s = await start({ limits: { maxSessions: 1 } })
    const other = await open(s.port)
    other.send(sessionStart('s-g2')) // an Even G2 pitch takes the one slot
    await waitFor(() => lines.some(l => l.includes('s-g2 started')))
    const phone = await open(s.port)
    phone.send({ type: 'controller_hello' })
    const glasses = await open(s.port)
    glasses.send(hello)
    await waitFor(() => lastStatus(phone)?.connected)
    phone.send({ type: 'device_start', talk_id: 'talk-demo', session_id: 's-full', settings: {} })
    await waitFor(() => glasses.of('device_start').length === 1)
    glasses.send(sessionStart('s-full'))
    await waitFor(() => phone.of('device_status').some(m => m.about_session_id === 's-full'))
    expect(phone.of('device_status').find(m => m.about_session_id === 's-full')).toMatchObject({ error: 'server_full' })
    await glasses.closed
  })

  it('unknown sessions are refused', async () => {
    const { phone } = await pair()
    phone.send({ type: 'device_end', session_id: 's-nope' })
    await waitFor(() => lastStatus(phone)?.error)
    expect(lastStatus(phone)).toMatchObject({ error: 'unknown_session', about_session_id: 's-nope' })
    phone.send({ type: 'lens_action', session_id: 's-nope2', action: 'hide' })
    await waitFor(() => lastStatus(phone)?.about_session_id === 's-nope2')
    expect((lastStatus(phone) as DeviceStatus).error).toBe('unknown_session')
  })

  it('one glasses slot: the newest hello wins; the old socket closing changes nothing', async () => {
    const { s, phone, glasses } = await pair()
    const second = await open(s.port)
    second.send({ ...hello, device_id: 'rokid-second' })
    await waitFor(() => lastStatus(phone)?.device?.device_id === 'rokid-second')
    const count = phone.of('device_status').length
    glasses.ws.close()
    await glasses.closed
    await new Promise(r => setTimeout(r, 100))
    expect(phone.of('device_status')).toHaveLength(count)
    phone.send({ type: 'device_start', talk_id: 'talk-demo', session_id: 's-second', settings: {} })
    await waitFor(() => second.of('device_start').length === 1)
  })

  it('a glasses socket with no session is not ended by the idle limit', async () => {
    server = await startServer({ port: 0, preload: [fixture], ai: false, token: undefined, log: () => {}, limits: { ...NO_LIMITS, idleMs: 100, heartbeatMs: 50 } })
    const glasses = await open(server.port)
    glasses.send(hello)
    await new Promise(r => setTimeout(r, 400))
    expect(glasses.ws.readyState).toBe(WebSocket.OPEN) // and it answered the pings
  })
})
