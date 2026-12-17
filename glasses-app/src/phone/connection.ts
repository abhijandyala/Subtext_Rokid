// How the phone reaches our service (notes-service, section 3 P0).
// A one-time setup link carries `service=` and `phone_token=` (printed by
// `npm run phone-setup` / `npm run app-url` in notes-service). The page saves
// them in the host's storage (bridge) and browser storage, then removes them
// from the address bar so the token isn't left in history or screenshots.
// The token is never logged.

export interface Connection {
  service: string
  token: string
}

const KEY = 'phone.connection'

/** Our service runs on the laptop: localhost, a private LAN address, or any https origin. */
export function acceptableService(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.pathname !== '/' || u.search || u.hash || u.username) return false
  if (u.protocol === 'https:') return true
  if (u.protocol !== 'http:') return false
  const host = u.hostname
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host.endsWith('.local')
  )
}

export const acceptableToken = (t: string) => /^[\w-]{16,128}$/.test(t)

/** Read a setup link's parameters. Returns the connection and the URL to show without them. */
export function fromSetupLink(href: string): { connection: Connection | null; cleaned: string | null; error: string | null } {
  const url = new URL(href)
  const service = url.searchParams.get('service')
  const token = url.searchParams.get('phone_token')
  if (service === null && token === null) return { connection: null, cleaned: null, error: null }
  url.searchParams.delete('service')
  url.searchParams.delete('phone_token')
  const cleaned = url.pathname + (url.searchParams.size ? `?${url.searchParams}` : '') + url.hash
  const base = service?.replace(/\/+$/, '') ?? ''
  if (!service || !acceptableService(`${base}/`)) return { connection: null, cleaned, error: 'That link’s address isn’t this laptop (or https).' }
  if (!token || !acceptableToken(token)) return { connection: null, cleaned, error: 'That link’s token looks wrong. Run npm run phone-setup again.' }
  return { connection: { service: base, token }, cleaned, error: null }
}

export interface KeyValue {
  getItem(key: string): Promise<string>
  setItem(key: string, value: string): Promise<boolean>
}

/** Host calls outside the Even app may fail or never answer: never let them block the screen. */
export function soon<T>(p: Promise<T>, fallback: T, ms = 1500): Promise<T> {
  return Promise.race([p.catch(() => fallback), new Promise<T>(r => setTimeout(() => r(fallback), ms))])
}

/** Saved in the host (survives app restarts) and in browser storage (simulator, browser). */
export async function saveConnection(host: KeyValue | null, c: Connection | null) {
  const value = c ? JSON.stringify(c) : ''
  try {
    if (c) localStorage.setItem(KEY, value)
    else localStorage.removeItem(KEY)
  } catch {
    /* storage blocked: the host copy is enough */
  }
  if (host) await soon(host.setItem(KEY, value), false)
}

export async function loadConnection(host: KeyValue | null): Promise<Connection | null> {
  const parse = (raw: string | null | undefined) => {
    if (!raw) return null
    try {
      const c = JSON.parse(raw) as Connection
      return acceptableService(`${c.service}/`) && acceptableToken(c.token) ? c : null
    } catch {
      return null
    }
  }
  const fromHost = parse(host ? await soon(host.getItem(KEY), '') : '')
  if (fromHost) return fromHost
  try {
    return parse(localStorage.getItem(KEY))
  } catch {
    return null
  }
}
