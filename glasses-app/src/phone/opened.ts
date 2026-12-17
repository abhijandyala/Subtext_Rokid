// When this phone last opened each pitch: the home list shows it ("Opened today") and sorts by it.
// Per phone, in localStorage under `phone.opened` (a map talk_id -> ISO time). A pitch never opened here
// falls back to when it was made.
import type { Talk } from './api'

export const OPENED_KEY = 'phone.opened'
/** Enough for any real list; the oldest entries drop off. */
const KEEP = 60

export type OpenedMap = Record<string, string>

type Store = Pick<Storage, 'getItem' | 'setItem'>
const store = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The saved map (empty when missing, unreadable or not a map). */
export function readOpened(s: Store | null = store()): OpenedMap {
  try {
    const v: unknown = JSON.parse(s?.getItem(OPENED_KEY) ?? 'null')
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string' && !Number.isNaN(Date.parse(e[1]))))
  } catch {
    return {}
  }
}

/** Note that this phone opened the pitch now. Storage problems are ignored (the list falls back to created_at). */
export function recordOpened(talkId: string, now: Date = new Date(), s: Store | null = store()): void {
  if (!s || !talkId) return
  const map = { ...readOpened(s), [talkId]: now.toISOString() }
  const kept = Object.entries(map).sort((a, b) => b[1].localeCompare(a[1])).slice(0, KEEP)
  try {
    s.setItem(OPENED_KEY, JSON.stringify(Object.fromEntries(kept)))
  } catch {
    /* full or blocked: fine */
  }
}

/** When the pitch was last opened on this phone, else when it was made (ms since epoch; 0 if neither parses). */
export function lastOpened(t: Pick<Talk, 'talk_id' | 'created_at'>, map: OpenedMap): number {
  const at = Date.parse(map[t.talk_id] ?? '')
  if (!Number.isNaN(at)) return at
  const made = Date.parse(t.created_at)
  return Number.isNaN(made) ? 0 : made
}

/** Has this phone opened the pitch (a readable time in the map)? Never opened: the list says "Added …". */
export function openedHere(t: Pick<Talk, 'talk_id'>, map: OpenedMap): boolean {
  return !Number.isNaN(Date.parse(map[t.talk_id] ?? ''))
}

/** Newest-opened first (a copy). Ties keep the order they came in. */
export function sortByOpened<T extends Pick<Talk, 'talk_id' | 'created_at'>>(talks: T[], map: OpenedMap): T[] {
  return talks
    .map((t, i) => ({ t, i, at: lastOpened(t, map) }))
    .sort((a, b) => b.at - a.at || a.i - b.i)
    .map(x => x.t)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/**
 * "Opened today", "Opened yesterday", "Opened Dec 14", "Opened Dec 14, 2025" (local calendar days). verb
 * 'Added' for a pitch this phone never opened (at is then when it was made): "Added today".
 */
export function openedLabel(at: number, now: Date = new Date(), verb: 'Opened' | 'Added' = 'Opened'): string {
  if (!at) return 'Not opened yet'
  const d = new Date(at)
  const days = Math.round((dayStart(now) - dayStart(d)) / 86_400_000)
  if (days <= 0) return `${verb} today`
  if (days === 1) return `${verb} yesterday`
  const date = `${MONTHS[d.getMonth()]} ${d.getDate()}`
  return `${verb} ${d.getFullYear() === now.getFullYear() ? date : `${date}, ${d.getFullYear()}`}`
}
