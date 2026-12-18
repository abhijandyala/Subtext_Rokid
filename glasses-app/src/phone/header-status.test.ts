import { afterEach, describe, expect, it, vi } from 'vitest'
import { headerPill } from './header-status'
import { PhoneApi, type Health } from './api'

const health = (over: Partial<Health> = {}): Health => ({ ok: true, bot: 'ok', polling: 'ok', apps: 1, telegram: 'ok', assistant: 'connected', assistant_simulated: false, ...over })

describe('headerPill', () => {
  it('says nothing before setup, or when all is well', () => {
    expect(headerPill(false, null)).toBeNull()
    expect(headerPill(true, health())).toBeNull()
  })
  it('names what is wrong', () => {
    expect(headerPill(true, null)).toEqual({ label: 'Offline', tone: 'warn' })
    expect(headerPill(true, health({ assistant_simulated: true }))).toEqual({ label: 'AI simulated', tone: 'warn' })
    expect(headerPill(true, health({ assistant: 'offline' }))).toEqual({ label: 'AI offline', tone: 'warn' })
    expect(headerPill(true, health({ assistant: 'off' }))).toEqual({ label: 'No AI', tone: 'off' })
  })
  it('stays empty on a screen whose glasses already say it (the laptop error screens)', () => {
    expect(headerPill(true, null, true)).toBeNull()
    expect(headerPill(true, health({ assistant: 'offline' }), true)).toBeNull()
  })
})

describe('PhoneApi defaults for new pitches', () => {
  afterEach(() => vi.unstubAllGlobals())
  const api = new PhoneApi({ service: 'http://192.168.1.20:8790', token: 'test-token-not-real-0123456789' })

  it('GET /settings/default with the token', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ settings: { version: 1 }, saved: false }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    await expect(api.getDefaultSettings()).resolves.toEqual({ settings: { version: 1 }, saved: false })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://192.168.1.20:8790/settings/default')
    expect(init.method).toBe('GET')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-token-not-real-0123456789')
  })
  it('PUT /settings/default wraps the settings', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ settings: {}, saved: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    await api.putDefaultSettings({ locked: false })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://192.168.1.20:8790/settings/default')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body as string)).toEqual({ settings: { locked: false } })
  })
})
