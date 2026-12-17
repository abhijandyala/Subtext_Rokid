import { describe, expect, it } from 'vitest'
import { acceptableService, fromSetupLink, loadConnection, saveConnection, type KeyValue } from './connection'

const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345'

function memoryHost(): KeyValue & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: async k => data.get(k) ?? '', setItem: async (k, v) => (data.set(k, v), true) }
}

describe('phone connection (P0)', () => {
  it('only talks to this laptop (localhost or a private LAN address) or https', () => {
    for (const ok of ['http://localhost:8790/', 'http://127.0.0.1:8790/', 'http://192.168.1.20:8790/', 'http://10.0.0.5:8790/', 'http://172.20.1.1:8790/', 'https://talks.example.com/', 'http://mac.local:8790/'])
      expect(acceptableService(ok), ok).toBe(true)
    for (const bad of ['http://evil.com:8790/', 'http://8.8.8.8/', 'ftp://192.168.1.2/', 'http://172.40.0.1/', 'http://localhost:8790/x', 'http://user@localhost/', 'javascript:alert(1)', 'not a url'])
      expect(acceptableService(bad), bad).toBe(false)
  })

  it('reads a setup link and removes the token from the address it leaves', () => {
    const r = fromSetupLink(`http://localhost:5173/?autostart=0&service=http%3A%2F%2F192.168.1.20%3A8790&phone_token=${TOKEN}#/talk/x`)
    expect(r.connection).toEqual({ service: 'http://192.168.1.20:8790', token: TOKEN })
    expect(r.cleaned).toBe('/?autostart=0#/talk/x')
    expect(r.error).toBeNull()
  })

  it('refuses a link to someone else’s server or with a bad token, and still cleans the address', () => {
    const evil = fromSetupLink(`http://localhost:5173/?service=http%3A%2F%2Fevil.com&phone_token=${TOKEN}`)
    expect(evil.connection).toBeNull()
    expect(evil.error).toMatch(/isn’t this laptop/)
    expect(evil.cleaned).toBe('/')
    expect(fromSetupLink('http://localhost:5173/?service=http%3A%2F%2Flocalhost%3A8790&phone_token=x').error).toMatch(/token looks wrong/i)
    expect(fromSetupLink('http://localhost:5173/?autostart=0')).toEqual({ connection: null, cleaned: null, error: null })
  })

  it('keeps the connection in the host’s storage and forgets it on request', async () => {
    const host = memoryHost()
    await saveConnection(host, { service: 'http://localhost:8790', token: TOKEN })
    expect(await loadConnection(host)).toEqual({ service: 'http://localhost:8790', token: TOKEN })
    host.data.set('phone.connection', JSON.stringify({ service: 'http://evil.com', token: TOKEN }))
    expect(await loadConnection(host)).toBeNull() // a tampered value is ignored
    await saveConnection(host, null)
    expect(await loadConnection(host)).toBeNull()
  })
})
