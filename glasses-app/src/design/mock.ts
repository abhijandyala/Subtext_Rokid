// The design canvas's fake laptop: replaces fetch() in a frame so every PhoneApi call to SERVICE is
// answered from an ApiWorld (world.ts). Writes succeed and change the world where it matters (settings
// save, Start → a run, End → a review), so a frame can be clicked through. Anything not handled here
// answers 404 and warns '[design] unmocked'. Other URLs (Vite, fonts, modules) go to the real fetch.
import type { Correction, GlassesPoll, SessionSummary, Talk } from '../phone/api'
import { campusReview, liveCueEvents, prepEmpty, type ApiWorld, type MockReply, type MockRequest, type MockRoute } from './world'

export const SERVICE = 'http://localhost:8790'

type Handler = (r: MockRequest) => MockReply | undefined
const ok = (body: unknown = null, status = 200): MockReply => ({ status, body })
const fail = (status: number, error: string, extra: Record<string, unknown> = {}): MockReply => ({ status, body: { error, ...extra } })

/** '/talks/:id/prep' against '/talks/talk-campus/prep' → { id: 'talk-campus' }, or null. */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean)
  const b = path.split('/').filter(Boolean)
  if (a.length !== b.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i])
    else if (a[i] !== b[i]) return null
  }
  return params
}

const activeRun = (w: ApiWorld) => (w.glasses?.run && ['starting', 'live', 'ending'].includes(w.glasses.run.state) ? w.glasses.run : null)
const talkOf = (w: ApiWorld, id: string) => w.talks.find(t => t.talk_id === id)
const withCount = (w: ApiWorld, t: Talk): Talk => ({ ...t, sources: w.sources[t.talk_id]?.length ?? 0 })
const settingsOf = (w: ApiWorld, id: string) => w.settings[id] ?? { settings: w.defaultSettings.settings, saved: false }

function builtins(w: ApiWorld): MockRoute[] {
  const r = (method: string, path: string, reply: Handler): MockRoute => ({ method, path, reply })
  const needTalk = (h: Handler): Handler => req => (talkOf(w, req.params.id) ? h(req) : fail(404, 'no such talk'))
  return [
    r('GET', '/health', () => (w.health ? ok(w.health) : 'offline')),
    r('POST', '/probe', () => ok(null, 204)),
    r('GET', '/notion', () => ok(w.notion)),
    r('POST', '/talks/:id/notion/facts', () => (w.notion.configured ? ok({ url: 'https://www.notion.so/campus-crate-facts' }) : fail(409, 'Notion isn’t set up on this laptop.'))),
    r('POST', '/sessions/:sid/notion', () => (w.notion.configured ? ok({ url: 'https://www.notion.so/campus-crate-debrief' }) : fail(409, 'Notion isn’t set up on this laptop.'))),

    // talks
    r('GET', '/talks', () => ok(w.talks.map(t => withCount(w, t)))),
    r('GET', '/talks/:id', needTalk(({ params }) => ok(withCount(w, talkOf(w, params.id)!)))),
    r('PUT', '/talks/:id', ({ params, body }) => {
      const b = (body ?? {}) as Partial<Talk>
      const old = talkOf(w, params.id)
      const t: Talk = { ...(old ?? { talk_id: params.id, title: 'Untitled', created_at: new Date().toISOString(), time_limit_s: null, wearer_presenter_id: null, presenters: [] }), ...b, talk_id: params.id }
      w.talks = old ? w.talks.map(x => (x.talk_id === params.id ? t : x)) : [...w.talks, t]
      if (!w.prep[params.id]) w.prep[params.id] = prepEmpty()
      if (!w.sources[params.id]) w.sources[params.id] = []
      return ok(withCount(w, t))
    }),
    r('DELETE', '/talks/:id', ({ params }) => {
      if (activeRun(w)?.talk_id === params.id) return fail(409, 'This pitch is running.')
      w.talks = w.talks.filter(t => t.talk_id !== params.id)
      return ok(null, 204)
    }),

    // sources
    r('GET', '/talks/:id/sources', needTalk(({ params }) => ok(w.sources[params.id] ?? []))),
    r('POST', '/talks/:id/sources', needTalk(({ params, body }) => {
      const b = body as { source_id?: string; name: string; format: string; units: Array<{ readable: boolean; text: string }> }
      const sid = b.source_id ?? `src-${Math.random().toString(36).slice(2, 8)}`
      const list = w.sources[params.id] ?? (w.sources[params.id] = [])
      const old = list.find(s => s.source_id === sid)
      const revision = (old?.revision ?? 0) + 1
      const now = new Date().toISOString()
      const summary = { source_id: sid, name: b.name, format: b.format, revision, units: b.units.length, unreadable: b.units.filter(u => !u.readable).length, preview: b.units[0]?.text.slice(0, 140) ?? '', updated_at: now, cover: old?.cover ?? null }
      w.sources[params.id] = old ? list.map(s => (s.source_id === sid ? summary : s)) : [...list, summary]
      w.sourceDetails[sid] = { source_id: sid, name: b.name, format: b.format, revision, updated_at: now, units: b.units as never, pages: [] }
      return ok({ source_id: sid, revision, units: b.units.length })
    })),
    r('GET', '/talks/:id/sources/:sid', ({ params }) => (w.sourceDetails[params.sid] ? ok(w.sourceDetails[params.sid]) : fail(404, 'no such source'))),
    r('PATCH', '/talks/:id/sources/:sid', ({ params, body }) => {
      const name = (body as { name: string }).name
      w.sources[params.id] = (w.sources[params.id] ?? []).map(s => (s.source_id === params.sid ? { ...s, name } : s))
      if (w.sourceDetails[params.sid]) w.sourceDetails[params.sid].name = name
      return ok({ ok: true })
    }),
    r('DELETE', '/talks/:id/sources/:sid', ({ params }) => {
      w.sources[params.id] = (w.sources[params.id] ?? []).filter(s => s.source_id !== params.sid)
      return ok(null, 204)
    }),
    r('GET', '/talks/:id/sources/:sid/pages/:idx', ({ params }) => {
      const img = w.pageImages[params.sid]?.[Number(params.idx)]
      return img ? ok({ image: img }) : fail(404, 'no picture')
    }),
    r('PUT', '/talks/:id/sources/:sid/pages/:idx', ({ params, body }) => {
      const imgs = w.pageImages[params.sid] ?? (w.pageImages[params.sid] = [])
      imgs[Number(params.idx)] = (body as { image: string }).image
      return ok(null, 204)
    }),
    r('GET', '/talks/:id/sources/:sid/file', ({ params }) => (w.sourceFiles[params.sid] ? ok(w.sourceFiles[params.sid]) : fail(404, 'no file'))),
    r('PUT', '/talks/:id/sources/:sid/file', ({ params, body }) => ((w.sourceFiles[params.sid] = body as { mime: string; data: string }), ok(null, 204))),

    // what it learned
    r('GET', '/talks/:id/prep', needTalk(({ params }) => ok(w.prep[params.id] ?? prepEmpty()))),
    r('POST', '/talks/:id/corrections', ({ params, body }) => {
      const b = body as { conflict_id?: string; point_id?: string; resolution?: Correction['resolution']; option_index?: number; value?: string; version?: number }
      const p = w.prep[params.id]
      if (p && b.conflict_id) {
        p.conflicts = p.conflicts.map(k => (k.conflict_id === b.conflict_id ? { ...k, version: k.version + 1 } : k))
        p.unresolved = Math.max(0, p.unresolved - 1)
      }
      // A point decision (a fixed point, a rewritten script line, back to the written line): kept, so the
      // redraw shows it as Saved.
      if (p && b.point_id && b.resolution) {
        const version = (b.version ?? 0) + 1
        p.corrections = [
          ...p.corrections.map(c => (c.point_id === b.point_id ? { ...c, status: 'replaced' as const } : c)),
          { correction_id: `cr-${p.corrections.length + 1}`, conflict_id: null, point_id: b.point_id, resolution: b.resolution, option_index: b.option_index ?? null, value: b.value ?? null, via: 'phone', version, at: Date.now(), status: 'saved' },
        ]
      }
      return ok({ ok: true })
    }),
    r('POST', '/talks/:id/conflicts/:cid/voice', () => ok({ heard: 'twelve hundred', proposal: { resolution: 'use_option', option_index: 0 } })),

    // team
    r('GET', '/talks/:id/teammates', ({ params }) => ok(w.teammates[params.id] ?? [])),
    r('DELETE', '/talks/:id/teammates/:user', ({ params }) => {
      w.teammates[params.id] = (w.teammates[params.id] ?? []).map(m => (String(m.user) === params.user ? { ...m, status: 'removed' as const } : m))
      return ok(null, 204)
    }),
    r('POST', '/talks/:id/invites', () => ok({ url: 'https://t.me/subtext_notes_bot?start=design-invite', expires_at: new Date(Date.now() + 86_400_000).toISOString() })),
    r('GET', '/talks/:id/speaker', ({ params }) => ok(w.speaker[params.id] ?? { linked: false })),
    r('DELETE', '/talks/:id/speaker', ({ params }) => ((w.speaker[params.id] = { linked: false }), ok(null, 204))),
    r('POST', '/talks/:id/speaker-invite', () => ok({ url: 'https://t.me/subtext_notes_bot?start=design-speaker', expires_at: new Date(Date.now() + 86_400_000).toISOString() })),

    // settings
    r('GET', '/talks/:id/settings', ({ params }) => ok(settingsOf(w, params.id))),
    r('PUT', '/talks/:id/settings', ({ params, body }) => ok((w.settings[params.id] = { settings: (body as { settings: unknown }).settings, saved: true }))),
    r('GET', '/settings/default', () => ok(w.defaultSettings)),
    r('PUT', '/settings/default', ({ body }) => ok((w.defaultSettings = { settings: (body as { settings: unknown }).settings, saved: true }))),

    // the glasses
    r('GET', '/glasses', () => (w.glasses ? ok(w.glasses) : fail(503, 'glasses unavailable'))),
    r('GET', '/talks/:id/glasses', ({ params, query }) => {
      if (!w.glasses) return fail(503, 'glasses unavailable')
      const run = w.glasses.run && w.glasses.run.talk_id === params.id ? w.glasses.run : null
      const sid = run?.session_id ?? null
      const all = sid ? (w.lensEvents[sid] ?? []) : []
      const since = Math.max(0, Number(query.get('since')) || 0)
      const last = all.at(-1)?.seq ?? 0
      const from = since > last ? 0 : since
      const events = all.filter(e => e.seq > from)
      const review = sid ? w.reviews[sid] : undefined
      const poll: GlassesPoll = { ...w.glasses, run, session_id: sid, events, next: events.at(-1)?.seq ?? from, review_ready: !!review && !review.pending }
      return ok(poll)
    }),
    r('POST', '/talks/:id/glasses/start', ({ params }) => {
      const g = w.glasses
      if (!g || g.link !== 'connected') return fail(503, 'Cue server unreachable', { code: 'offline' })
      const running = activeRun(w)
      if (running) return fail(409, 'A pitch is already running', { code: 'busy' })
      if (!g.connected) return fail(409, 'The glasses aren’t connected', { code: 'no_glasses' })
      const session_id = `sess-design-${Date.now().toString(36)}`
      g.run = { talk_id: params.id, session_id, state: 'starting', started_at: new Date().toISOString() }
      w.lensEvents[session_id] = liveCueEvents(session_id)
      if (w.afterStart === 'live') setTimeout(() => g.run?.session_id === session_id && g.run.state === 'starting' && (g.run = { ...g.run, state: 'live', started_at: new Date().toISOString() }), 1500)
      return ok({ session_id })
    }),
    r('POST', '/talks/:id/glasses/end', ({ params }) => {
      const run = activeRun(w)
      if (!w.glasses || !run || run.talk_id !== params.id) return fail(409, 'Nothing is running')
      const g = w.glasses
      g.run = { ...run, state: 'ending' }
      setTimeout(() => {
        if (g.run?.session_id !== run.session_id) return
        g.run = { ...g.run, state: 'ended' }
        const summary: SessionSummary = { session_id: run.session_id, talk_id: run.talk_id, state: 'ended', started_at: run.started_at, ended_at: new Date().toISOString(), notes: 0, review: true }
        w.sessions[run.talk_id] = [summary, ...(w.sessions[run.talk_id] ?? []).filter(s => s.session_id !== run.session_id)]
        if (!w.reviews[run.session_id]) w.reviews[run.session_id] = { pending: false, review: campusReview(run.session_id) }
      }, 1500)
      return ok({ session_id: run.session_id })
    }),
    r('POST', '/talks/:id/glasses/lens', () => ok(null, 204)),

    // sessions and reviews
    r('GET', '/talks/:id/sessions', ({ params }) => ok(w.sessions[params.id] ?? [])),
    r('GET', '/sessions/:sid/review', ({ params }) => ok(w.reviews[params.sid] ?? { pending: true })),
    r('GET', '/sessions/:sid/notes', ({ params }) => (w.notes[params.sid] ? ok(w.notes[params.sid]) : fail(404, 'no such session'))),
    r('DELETE', '/sessions/:sid', ({ params }) => {
      for (const k of Object.keys(w.sessions)) w.sessions[k] = w.sessions[k].filter(s => s.session_id !== params.sid)
      delete w.reviews[params.sid]
      return ok(null, 204)
    }),
  ]
}

/** Answer one request from the world: its own routes first, then the built-ins. */
export async function answer(w: ApiWorld, method: string, url: URL, body: unknown): Promise<Response> {
  const path = url.pathname
  if (w.offline) throw new TypeError('Failed to fetch')
  for (const route of [...w.routes, ...builtins(w)]) {
    if (route.method.toUpperCase() !== method) continue
    const params = matchPath(route.path, path)
    if (!params) continue
    const req: MockRequest = { method, path, params, query: url.searchParams, body, world: w }
    const reply = typeof route.reply === 'function' ? route.reply(req) : route.reply
    if (reply === undefined) continue
    if (reply === 'hang') return new Promise<Response>(() => {})
    const delay = (reply !== 'offline' && reply.delayMs) || w.latencyMs
    if (delay) await new Promise(r => setTimeout(r, delay))
    if (reply === 'offline') throw new TypeError('Failed to fetch')
    const status = reply.status ?? 200
    if (status === 204 || reply.body === null || reply.body === undefined) return new Response(null, { status: status === 200 ? 204 : status })
    return new Response(JSON.stringify(reply.body), { status, headers: { 'content-type': 'application/json' } })
  }
  console.warn('[design] unmocked', method, path + url.search)
  return new Response(JSON.stringify({ error: `design mock: no route for ${method} ${path}` }), { status: 404, headers: { 'content-type': 'application/json' } })
}

/** Replace window.fetch (calls to SERVICE only) and WebSocket (only sockets to SERVICE's host; Vite's HMR keeps working). */
export function installMock(w: ApiWorld, win: Window & typeof globalThis = window) {
  const real = win.fetch.bind(win)
  win.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!href.startsWith(SERVICE)) return real(input, init)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    let body: unknown = undefined
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = init.body
      }
    }
    return answer(w, method, new URL(href), body)
  }
  const RealWS = win.WebSocket
  const serviceHost = new URL(SERVICE).host
  class QuietSocket extends EventTarget {
    readonly url: string
    readyState = 3
    binaryType: BinaryType = 'blob'
    bufferedAmount = 0
    extensions = ''
    protocol = ''
    onopen = null
    onclose = null
    onerror = null
    onmessage = null
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    constructor(url: string | URL) {
      super()
      this.url = String(url)
    }
    send() {}
    close() {}
  }
  win.WebSocket = new Proxy(RealWS, {
    construct(target, args: [string | URL, (string | string[])?]) {
      const u = String(args[0])
      try {
        if (new URL(u, win.location.href).host === serviceHost) return new QuietSocket(u) as unknown as WebSocket
      } catch {
        /* a bad URL: let the real one throw */
      }
      return Reflect.construct(target, args)
    },
  })
}
