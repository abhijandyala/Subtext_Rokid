// The review page's server calls, in the words the phone shows: deleting an abandoned pitch,
// and plain errors for Save to Notion and Delete.
import { describe, expect, it } from 'vitest'
import { ABANDONED_AFTER_MS } from '../src/store.ts'
import { running, type Running } from './helpers.ts'

const call = async (r: Running, method: string, path: string) => {
  const res = await fetch(`http://127.0.0.1:${r.svc.port}${path}`, { method, headers: { authorization: `Bearer ${r.svc.ownerToken}` } })
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> | null }
}
/** Move a session's start back in time, as if it began that long ago. */
const startedAgo = (r: Running, sessionId: string, ms: number) => r.svc.store.db.prepare('UPDATE sessions SET started_at = ? WHERE session_id = ?').run(Date.now() - ms, sessionId)

describe('review page API', () => {
  it('refuses to delete a running pitch in plain words, and deletes one abandoned for more than 6 h', async () => {
    const r = await running()
    r.svc.store.startSession('s-1', 'talk-demo')
    expect(await call(r, 'DELETE', '/sessions/s-1')).toEqual({ status: 409, json: { error: 'This pitch is still running. End it on the glasses first.' } })
    startedAgo(r, 's-1', ABANDONED_AFTER_MS + 60_000)
    expect((await call(r, 'DELETE', '/sessions/s-1')).status).toBe(204)
    expect(r.svc.store.getSession('s-1')).toBeUndefined()
  })

  it('deletes a talk whose only live pitch was abandoned', async () => {
    const r = await running()
    r.svc.store.upsertTalk('talk-old', 'Old pitch')
    r.svc.store.startSession('s-old', 'talk-old')
    expect((await call(r, 'DELETE', '/talks/talk-old')).status).toBe(409)
    startedAgo(r, 's-old', ABANDONED_AFTER_MS + 60_000)
    expect((await call(r, 'DELETE', '/talks/talk-old')).status).toBe(204)
    expect(r.svc.store.getTalk('talk-old')).toBeUndefined()
  })

  it('never deletes a pitch the glasses still run, however long ago it started', async () => {
    const r = await running()
    r.svc.store.startSession('s-run', 'talk-demo')
    startedAgo(r, 's-run', ABANDONED_AFTER_MS + 60_000)
    r.svc.glasses.runsSession = sid => sid === 's-run'
    expect(await call(r, 'DELETE', '/sessions/s-run')).toEqual({ status: 409, json: { error: 'This pitch is still running. End it on the glasses first.' } })
    expect((await call(r, 'DELETE', '/talks/talk-demo')).status).toBe(409)
    expect(r.svc.store.getSession('s-run')?.state).toBe('live')
  })

  it('Save to Notion: plain errors for a missing pitch, a review not ready yet, and Notion not connected', async () => {
    const r = await running()
    expect(await call(r, 'POST', '/sessions/ghost/notion')).toEqual({ status: 404, json: { error: 'This pitch isn’t on the server any more.' } })
    r.svc.store.startSession('s-1', 'talk-demo')
    expect(await call(r, 'POST', '/sessions/s-1/notion')).toEqual({ status: 409, json: { error: 'The review isn’t ready yet.' } })
    r.svc.store.putReview('s-1', { type: 'session_review', session_id: 's-1', transcript: [], gaps: [], review: { strengths: [], pacing: [], answered_questions: [], open_questions: [], missed_points: [] } }, false)
    expect(await call(r, 'POST', '/sessions/s-1/notion')).toEqual({ status: 503, json: { error: 'Notion isn’t connected yet.' } })
  })
})
