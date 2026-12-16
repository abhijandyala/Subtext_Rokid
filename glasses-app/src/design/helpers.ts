// Helpers for design states: a stand-in for main.ts's session (the rehearsal on this device), and small
// DOM steps for a state's `after` (open a group, press a button, type) that wait for the screen first.
import type { LiveStatus } from '../phone/phone'
import type { SessionControl } from '../phone/live'

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

/** The first element matching `selector` (and `text`, if given, in its textContent), once it exists. */
export async function waitFor<E extends Element = HTMLElement>(doc: Document, selector: string, text?: string | RegExp, timeoutMs = 5000): Promise<E> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const hit = [...doc.querySelectorAll<E>(selector)].find(el => text === undefined || (typeof text === 'string' ? (el.textContent ?? '').includes(text) : text.test(el.textContent ?? '')))
    if (hit) return hit
    if (Date.now() > end) throw new Error(`[design] waited ${timeoutMs} ms for ${selector}${text ? ` “${text}”` : ''}`)
    await sleep(50)
  }
}

/** Click the first `selector` (with `text`), then let the app redraw. */
export async function click(doc: Document, selector: string, text?: string | RegExp) {
  const el = await waitFor<HTMLElement>(doc, selector, text)
  el.click()
  await sleep(120)
  return el
}

/** Open a <details> (a settings group, a "More" fold). */
export async function open(doc: Document, selector: string, text?: string | RegExp) {
  const el = await waitFor<HTMLDetailsElement>(doc, selector, text)
  el.open = true
  await sleep(60)
  return el
}

/** Type into an input or textarea (fires input and change). */
export async function typeInto(doc: Document, selector: string, value: string) {
  const el = await waitFor<HTMLInputElement | HTMLTextAreaElement>(doc, selector)
  el.focus()
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  await sleep(60)
  return el
}

/** What main.ts's liveStatus() says when nothing runs. */
export const idleStatus = (over: Partial<LiveStatus> = {}): LiveStatus => ({
  running: false,
  sessionId: null,
  elapsedMs: 0,
  micSource: 'phone',
  levelDbfs: -90,
  mic: 'off',
  gateway: 'connected',
  notes: 'off',
  lastNote: '',
  cue: null,
  mate: null,
  problem: null,
  ...over,
})

/** A stand-in for main.ts's session control. Default: stopped; Start/End do nothing. */
export function fakeSession(over: { running?: boolean; status?: Partial<LiveStatus> } = {}): SessionControl {
  const running = over.running ?? false
  return {
    running: () => running,
    start: async () => {},
    end: async () => null,
    status: () => idleStatus({ running, ...(running ? { sessionId: 'sess-rehearse', elapsedMs: 83_000, mic: 'listening', levelDbfs: -24 } : {}), ...over.status }),
    reconnectMic: async () => true,
  }
}
