// Drafts: what you've typed but not saved yet survives the phone reloading the page (a phone browser often
// does when you switch apps and come back). Kept in this browser's localStorage under `phone.drafts`, per
// screen (the route without its ?query) and per field. Leaving a screen in the app clears its drafts, since
// by then you either saved or walked away; a reload keeps them. Drafts older than a day are dropped.
// Never kept: passwords (the phone token), files, checkboxes and other controls that save as you change them.

const KEY = 'phone.drafts'
const MAX_AGE = 24 * 60 * 60 * 1000
const TEXTY = new Set(['text', 'search', 'email', 'url', 'tel', 'number'])

type Fields = Record<string, string>
type Store = Record<string, { at: number; fields: Fields }>

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function load(now = Date.now()): Store {
  const s = storage()
  if (!s) return {}
  try {
    const raw = JSON.parse(s.getItem(KEY) ?? '{}') as Store
    const kept: Store = {}
    for (const [route, d] of Object.entries(raw)) if (d && typeof d.at === 'number' && now - d.at < MAX_AGE && d.fields) kept[route] = d
    return kept
  } catch {
    return {}
  }
}

function save(store: Store) {
  const s = storage()
  if (!s) return
  try {
    if (Object.keys(store).length) s.setItem(KEY, JSON.stringify(store))
    else s.removeItem(KEY)
  } catch {
    // Full or blocked storage: drafts are a nicety, never an error.
  }
}

/** The screen a draft belongs to: the hash without its ?query (flash messages and the like). */
export function draftRoute(hash: string): string {
  return hash.replace(/^#\/?/, '').split('?')[0] || 'home'
}

/** A field that keeps a draft: a text box or a one-line text input, not a password, not opted out. */
export function keepsDraft(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return !el.hasAttribute('data-no-draft')
  if (!(el instanceof HTMLInputElement)) return false
  return TEXTY.has(el.type) && !el.hasAttribute('data-no-draft') && el.autocomplete !== 'one-time-code'
}

/** The field's name on its screen: its kind and label, then which one of those it is (fields are drawn in order). */
function fieldKey(el: HTMLInputElement | HTMLTextAreaElement, root: ParentNode): string {
  const sig = (f: HTMLInputElement | HTMLTextAreaElement) => `${f.tagName}:${f instanceof HTMLInputElement ? f.type : ''}:${f.name || f.getAttribute('aria-label') || f.placeholder || ''}`
  const mine = sig(el)
  const same = [...root.querySelectorAll('input, textarea')].filter(keepsDraft).filter(f => sig(f) === mine)
  return `${mine}#${Math.max(0, same.indexOf(el))}`
}

export interface Drafts {
  /** Call on every route: leaving a screen in the app clears its drafts; the first route after a load keeps them. */
  route(hash: string): void
  /** Stop watching (tests). */
  stop(): void
}

/**
 * Watch `root` for typing (saves a draft per field) and for fields being drawn (puts a draft back, once per
 * field element, firing `input` so the screen updates its counts and buttons). `now` is for tests.
 */
export function watchDrafts(root: HTMLElement, now: () => number = Date.now): Drafts {
  let current: string | null = null
  const restored = new WeakSet<Element>()

  const onInput = (e: Event) => {
    const el = e.target as Element
    if (!current || !keepsDraft(el) || !el.isConnected) return
    const store = load(now())
    const d = store[current] ?? { at: now(), fields: {} }
    d.fields[fieldKey(el, root)] = el.value
    d.at = now()
    store[current] = d
    save(store)
  }

  const restore = () => {
    if (!current) return
    const d = load(now())[current]
    for (const el of root.querySelectorAll('input, textarea')) {
      if (!keepsDraft(el) || restored.has(el)) continue
      restored.add(el)
      if (!d) continue
      const value = d.fields[fieldKey(el, root)]
      if (value === undefined || value === el.value) continue
      el.value = value
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }

  root.addEventListener('input', onInput, true)
  const observer = new MutationObserver(() => restore())
  observer.observe(root, { childList: true, subtree: true })

  return {
    route(hash) {
      const next = draftRoute(hash)
      if (current !== null && current !== next) {
        const store = load(now())
        delete store[current]
        save(store)
      }
      current = next
      restore()
    },
    stop() {
      root.removeEventListener('input', onInput, true)
      observer.disconnect()
    },
  }
}
