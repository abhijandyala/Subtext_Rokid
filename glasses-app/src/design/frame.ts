// One frame of the design canvas (frame.html?state=<id>): the real phone app (mountPhone, rehearse mode,
// as main.ts mounts it in a plain browser) with fetch() answered by the fake laptop. It tells the canvas
// its content height so the iframe can show the whole page.
import { saveConnection, type Connection } from '../phone/connection'
import { heroSnapshots } from '../phone/hero'
import { setMotion } from '../phone/motion'
import { OPENED_KEY } from '../phone/opened'
import { mountPhone, type PhoneOptions } from '../phone/phone'
import { fakeSession } from './helpers'
import { installMock, SERVICE } from './mock'
import { ALL_STATES } from './states'
import { CAMPUS, world, type ApiWorld } from './world'

const TOKEN = 'design-token-0000'
export const DEFAULT_CONNECTION: Connection = { service: SERVICE, token: TOKEN }

/** Each frame its own localStorage and sessionStorage (in memory), so frames never see each other's saved
 *  state (the review keeps its open folds in sessionStorage). */
class MemoryStorage {
  private m = new Map<string, string>()
  get length() {
    return this.m.size
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null
  }
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v))
  }
  removeItem(k: string) {
    this.m.delete(k)
  }
  clear() {
    this.m.clear()
  }
}

function isolateStorage() {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    const mem = new MemoryStorage()
    try {
      Object.defineProperty(window, name, { configurable: true, get: () => mem })
    } catch {
      // Can't replace it here: share the real one, cleared first.
      try {
        window[name].clear()
      } catch {
        /* blocked: the app copes */
      }
    }
  }
}

const id = new URLSearchParams(location.search).get('state') ?? ''
const post = (msg: Record<string, unknown>) => parent !== window && parent.postMessage({ ...msg, id }, '*')

function contentHeight() {
  const app = document.getElementById('app')!
  const phone = document.getElementById('phone')!
  const pad = parseFloat(getComputedStyle(app).paddingBottom) || 0
  // The app's own content, not the page (html/body/#app are at least the iframe's height).
  let bottom = phone.getBoundingClientRect().bottom
  for (const el of phone.querySelectorAll<HTMLElement>('.ph-main > *')) bottom = Math.max(bottom, el.getBoundingClientRect().bottom)
  return Math.ceil(bottom + scrollY + pad)
}

let lastHeight = 0
let queued = false
function reportHeight() {
  if (queued) return
  queued = true
  requestAnimationFrame(() => {
    queued = false
    const h = contentHeight()
    if (h === lastHeight) return
    lastHeight = h
    post({ type: 'design-height', height: h })
  })
}

function fail(text: string) {
  const el = document.getElementById('phone')!
  el.textContent = text
  el.setAttribute('style', 'color:#ff8f85;font:14px/1.4 ui-monospace,monospace;padding:16px;white-space:pre-wrap')
  post({ type: 'design-error', error: text })
  reportHeight()
}

async function boot() {
  const state = ALL_STATES.find(s => s.id === id)
  if (!state) return fail(`No design state “${id}”.\nKnown: ${ALL_STATES.map(s => s.id).join(', ')}`)
  document.title = `${state.title} · design`

  isolateStorage()
  // Inside the canvas every frame is a document with its own WebGL context, and the browser keeps only ~16
  // alive: there the glasses are drawn once and the context handed back. Opened alone, they turn.
  if (parent !== window) heroSnapshots()
  // Frames are snapshots: screens, sheets, menus and toasts land in their final state at once (no half-faded
  // frame). `&motion=1` keeps the app's motion, to watch or record a transition on one frame.
  setMotion(new URLSearchParams(location.search).get('motion') === '1')
  // The canvas makes each frame as tall as its content, so scrolling into view (review ?at=, source ?at=) or a
  // focus that scrolls would only move the canvas around the frame: keep both inside it.
  Element.prototype.scrollIntoView = function () {}
  const focus = HTMLElement.prototype.focus
  HTMLElement.prototype.focus = function (this: HTMLElement, o?: FocusOptions) {
    focus.call(this, { ...o, preventScroll: true })
  }
  for (const [k, v] of Object.entries(state.storage ?? {})) localStorage.setItem(k, v)
  const conn = state.connection === undefined ? DEFAULT_CONNECTION : state.connection
  if (conn) await saveConnection(null, conn)

  let w: ApiWorld = world()
  if (typeof state.api === 'function') w = state.api(w) ?? w
  else if (state.api) w = { ...w, ...state.api }
  installMock(w)
  if (!state.storage?.[OPENED_KEY] && Object.keys(w.opened ?? {}).length) localStorage.setItem(OPENED_KEY, JSON.stringify(w.opened))
  ;(window as unknown as { __designWorld: ApiWorld }).__designWorld = w // for poking at it from devtools

  // The route without a hashchange (mountPhone draws it once it's mounted).
  history.replaceState(null, '', `${location.pathname}${location.search}${state.route}`)

  // The glasses' talk stays a getter (as in main.ts), so useTalk can switch it.
  const { glassesTalkId, ...rest } = state.opts ?? {}
  let talkId = glassesTalkId ?? CAMPUS
  const opts: PhoneOptions = {
    host: null,
    get glassesTalkId() {
      return talkId
    },
    dev: false,
    rehearse: true,
    session: fakeSession(),
    useTalk: (tid: string) => ((talkId = tid), true),
    ...rest,
  }

  new ResizeObserver(reportHeight).observe(document.getElementById('app')!)
  new MutationObserver(reportHeight).observe(document.getElementById('phone')!, { childList: true, subtree: true, attributes: true, characterData: true })
  addEventListener('load', reportHeight)
  addEventListener('resize', reportHeight)
  // Images (slides) load late and change the height without a mutation.
  document.addEventListener('load', reportHeight, true)

  try {
    await mountPhone(document.getElementById('phone')!, opts)
    if (state.after) await state.after(document)
    post({ type: 'design-ready' })
  } catch (err) {
    console.error('[design]', err)
    post({ type: 'design-error', error: String(err instanceof Error ? err.message : err) })
  }
  reportHeight()
  // Entrance animations and late polls settle within a few seconds.
  for (const ms of [300, 800, 1600, 3000]) setTimeout(reportHeight, ms)
}

void boot()
