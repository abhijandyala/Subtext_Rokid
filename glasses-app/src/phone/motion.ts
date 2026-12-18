// The phone's motion system (DESIGN.md "Motion"): a few tokens and the helpers every screen uses, so things
// come and go the same way everywhere. Transform and opacity only (plus height for folds), all under 300 ms,
// through the Web Animations API, so buttons are clickable at once (no pointer-events tricks while something
// moves in) and nothing depends on class juggling.
//
// Off (everything lands in its final state at once) when the user asks for reduced motion, when the design
// frame harness says so (setMotion(false): snapshots must never catch a half-faded frame), and where the
// browser has no element.animate (old WebViews, tests).

export const MOTION = {
  /** Exits and small things: a menu leaving, a toast going, a fold closing. */
  fast: 160,
  /** Fades, popovers, folds opening, toasts arriving, a step's content. */
  base: 220,
  /** The bottom sheet sliding up on a real screen change. */
  slow: 280,
  /** The one ease for everything that enters or moves (a quick start, a long soft landing). */
  ease: 'cubic-bezier(.2,.8,.2,1)',
  /** Things that leave: they accelerate away. */
  exit: 'cubic-bezier(.4,0,1,1)',
  /** How far the sheet travels up when a screen opens (px). */
  rise: 32,
} as const

/** The same tokens as CSS custom properties (ui.ts puts this in its stylesheet), plus the off switches. */
export const MOTION_CSS = `
  :root { --m-fast: ${MOTION.fast}ms; --m-base: ${MOTION.base}ms; --m-slow: ${MOTION.slow}ms; --m-ease: ${MOTION.ease}; --m-exit: ${MOTION.exit}; }
  /* Design canvas snapshots (setMotion(false)) and reduced motion: every CSS animation and transition lands at once. */
  html[data-motion=off] #phone *, html[data-motion=off] #phone *::before, html[data-motion=off] #phone *::after { animation: none !important; transition: none !important; }
  @media (prefers-reduced-motion: reduce) { #phone *, #phone *::before, #phone *::after { animation: none !important; transition: none !important; } }
  /* A message that was empty and gets text (an error after a tap) drops in; one drawn with its screen doesn't. */
  .ui-note--live:not(:empty), .ui-field-msg:not(:empty) { animation: m-drop var(--m-base) var(--m-ease); }
  @keyframes m-drop { from { opacity: 0; transform: translateY(-4px); } }
  @keyframes m-fade { from { opacity: 0; } }
  /* A fold that is closing turns its chevron back while it shrinks (not after). */
  details[data-fold=closing] > summary [class*="-chev"] { transform: none !important; }
`

let enabled = true

/** The design frame harness turns motion off (snapshots); true turns it back on. */
export function setMotion(on: boolean): void {
  enabled = on
  if (typeof document === 'undefined') return
  if (on) document.documentElement.removeAttribute('data-motion')
  else document.documentElement.setAttribute('data-motion', 'off')
}

/** Whether anything should move right now. */
export function motionOn(): boolean {
  if (!enabled || typeof document === 'undefined' || typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return false
  try {
    return !matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return true
  }
}

type El = Element | null | undefined

/** While set, every animation play() starts is also put here (heroWait collects a screen's entrance). */
let batch: Animation[] | null = null

/** Run one animation (a no-op when motion is off). Entrances use fill 'backwards': once they end the element
 *  is just its own style again. */
export function play(el: El, frames: Keyframe[], ms: number, o: { delay?: number; easing?: string; fill?: FillMode } = {}): Animation | null {
  if (!el || !motionOn()) return null
  try {
    const a = el.animate(frames, { duration: ms, delay: o.delay ?? 0, easing: o.easing ?? MOTION.ease, fill: o.fill ?? 'backwards' })
    batch?.push(a)
    return a
  } catch {
    return null
  }
}

/**
 * Start an entrance (`start` plays its animations). When what comes in holds a 3D hero that hasn't drawn yet,
 * its first WebGL draw (building the renderer, compiling shaders) can block the page for a while on a slow
 * GPU and swallow the start of the slide: hold the entrance on its first frame until the hero has drawn
 * (hero.ts marks it ui-hero--3d, or --flat when it gives up), at most ~250 ms, then play it.
 */
function heroWait(root: Element, start: () => void): void {
  const drawn = (el: Element) => el.classList.contains('ui-hero--3d') || el.classList.contains('ui-hero--flat')
  const heroes = Array.from(root.querySelectorAll('.ui-hero')).filter(el => !drawn(el))
  if (!heroes.length || typeof MutationObserver === 'undefined') return start()
  const mine: Animation[] = []
  const outer = batch
  batch = mine
  try {
    start()
  } finally {
    batch = outer
  }
  if (!mine.length) return
  for (const a of mine) a.pause()
  let went = false
  const go = () => {
    if (went) return
    went = true
    mo.disconnect()
    clearTimeout(cap)
    // On the next frame: the frame the draw ran in still carries the time it began, and an animation played
    // in it would start that far along.
    requestAnimationFrame(() => {
      for (const a of mine) if (a.playState === 'paused') a.play()
    })
  }
  const mo = new MutationObserver(() => heroes.every(drawn) && go())
  for (const el of heroes) mo.observe(el, { attributes: true, attributeFilter: ['class'] })
  // A timer can't fire while the draw blocks the page, so this only cuts short a renderer still loading.
  const cap = setTimeout(go, 250)
}

/** Resolves when the animation ends (or at once without one). Cancelled counts as ended. */
const settled = (a: Animation | null): Promise<void> => (a ? a.finished.then(() => {}, () => {}) : Promise.resolve())

// ── entrances and exits ───────────────────────────────────────────────────────────

/** Fade in (the hero, the top area, a status pill). */
export const fadeIn = (el: El, ms: number = MOTION.base, delay = 0) => play(el, [{ opacity: 0 }, { opacity: 1 }], ms, { delay })

/** Fade in while rising a little (content on a dense screen, a late-loaded list). */
export const riseIn = (el: El, px = 10, ms: number = MOTION.base, delay = 0) => play(el, [{ opacity: 0, translate: `0 ${px}px` }, { opacity: 1, translate: '0 0' }], ms, { delay })

/** Fade in sliding sideways (a step's content: from the right going forward, from the left going back). */
export const slideIn = (el: El, dir: 1 | -1, ms: number = MOTION.base) => play(el, [{ opacity: 0, translate: `${dir * 18}px 0` }, { opacity: 1, translate: '0 0' }], ms)

/** The bottom sheet coming up from below. */
export const sheetIn = (el: El, px: number = MOTION.rise, ms: number = MOTION.slow) => play(el, [{ opacity: 0, translate: `0 ${px}px` }, { opacity: 1, translate: '0 0' }], ms)

/** A popover growing from its anchor (its transform-origin, set in CSS: top right in the ⋯ corner). */
export const popIn = (el: El) => play(el, [{ opacity: 0, scale: '0.94', translate: '0 -4px' }, { opacity: 1, scale: '1', translate: '0 0' }], MOTION.base)

/** A popover going: a quick fade and shrink. */
export const popOut = (el: El) => settled(play(el, [{ opacity: 1, scale: '1' }, { opacity: 0, scale: '0.96' }], MOTION.fast - 40, { easing: MOTION.exit, fill: 'forwards' }))

/** A screen's content changed state in place (looking for glasses → ready): its children cross-fade in. */
export function contentIn(box: El): void {
  if (!box || !motionOn()) return
  for (const c of Array.from(box.children)) fadeIn(c, MOTION.fast)
}

// ── layers: the ⋯ menu, confirm sheets ──────────────────────────────────────────

/**
 * A dimmed backdrop fades in and the panel slides up from the bottom edge. When it opens from another layer
 * (Delete in the ⋯ menu opens its confirm), the dim is handed over instead of fading twice: the new one is
 * there at once, the leaving layer's dim goes at once, and the leaving panel slides down over the new one
 * rising behind it, so only the panels move.
 */
export function layerIn(backdrop: El, panel: El): void {
  const layer = backdrop?.parentElement
  const others = layer ? Array.from(document.querySelectorAll<HTMLElement>('.ui-menu-layer')).filter(l => l !== layer) : []
  if (others.length) {
    for (const o of others) {
      if (o.style.pointerEvents !== 'none') continue // still open: its dim stays under ours
      o.style.zIndex = '31' // the leaving panel slides down on top, undimmed
      const dim = o.querySelector<HTMLElement>('.ui-menu-backdrop')
      dim?.getAnimations().forEach(a => a.cancel())
      if (dim) dim.style.visibility = 'hidden'
    }
    play(panel, [{ translate: '0 100%' }, { translate: '0 0' }], MOTION.slow, { delay: 60 })
    return
  }
  fadeIn(backdrop, MOTION.base)
  play(panel, [{ translate: '0 100%' }, { translate: '0 0' }], MOTION.slow)
}

/** The panel slides back down and the backdrop fades, then the layer is removed. It stops taking taps at once,
 *  so whatever is under it works while it leaves. */
export function layerOut(layer: HTMLElement, backdrop: El, panel: El): Promise<void> {
  if (!motionOn()) return Promise.resolve(void layer.remove())
  layer.style.pointerEvents = 'none'
  const a = play(panel, [{ translate: '0 0' }, { translate: '0 100%' }], MOTION.fast + 40, { easing: MOTION.exit, fill: 'forwards' })
  play(backdrop, [{ opacity: 1 }, { opacity: 0 }], MOTION.fast + 40, { easing: 'linear', fill: 'forwards' })
  return settled(a).then(() => layer.remove())
}

// ── toasts ────────────────────────────────────────────────────────────────────────

/** A toast slides up and fades in from the bottom (after `delay`, e.g. once what it replaces has faded). */
export const toastIn = (el: El, delay = 0) => play(el, [{ opacity: 0, translate: '0 16px' }, { opacity: 1, translate: '0 0' }], MOTION.base, { delay })

/** Something a toast takes the place of (Settings' Save as my default / Reset all row) fades out first, so
 *  the two never show through each other. It stays visible while it fades; its own CSS hides it after. */
export const fadeAway = (el: El) => play(el, [{ opacity: 1, visibility: 'visible' }, { opacity: 0, visibility: 'visible' }], MOTION.fast, { easing: MOTION.exit })

/** A toast slides down and fades out, then `done` (e.g. set hidden). */
export function toastOut(el: HTMLElement, done: () => void): void {
  const a = play(el, [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 12px' }], MOTION.fast, { easing: MOTION.exit, fill: 'forwards' })
  void settled(a).then(() => {
    done()
    a?.cancel() // drop the held end frame so the next show starts clean
  })
}

// ── folds (expand / collapse) ───────────────────────────────────────────────────────

/** An element's box with nothing in it: where a fold grows from and shrinks to (margins and padding too, so
 *  nothing jumps at either end). Measured as a border box, since that's what the animation sets. */
function boxFrames(el: HTMLElement): [Keyframe, Keyframe] {
  const cs = getComputedStyle(el)
  const h = el.getBoundingClientRect().height
  const zero = { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0 }
  const full = { height: `${h}px`, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, marginTop: cs.marginTop, marginBottom: cs.marginBottom, opacity: 1 }
  return [zero, full]
}

/** While a fold moves: clip what's inside, and size by the border box. Returns the undo. */
function hold(el: HTMLElement): () => void {
  const { overflow, boxSizing } = el.style
  el.style.overflow = 'hidden'
  el.style.boxSizing = 'border-box'
  return () => {
    el.style.overflow = overflow
    el.style.boxSizing = boxSizing
  }
}

/** Grow an element that just appeared from nothing to its size, fading it in. */
export function expand(el: HTMLElement | null | undefined): Animation | null {
  if (!el || !motionOn() || !el.getBoundingClientRect().height) return null
  const [zero, full] = boxFrames(el)
  const undo = hold(el)
  const a = play(el, [zero, full], MOTION.base)
  void settled(a).then(undo)
  return a
}

/** Shrink an element to nothing, fading it; resolves when done, so the caller can hide or remove it. */
export function collapse(el: HTMLElement | null | undefined): Promise<void> {
  if (!el || !motionOn() || !el.getBoundingClientRect().height) return Promise.resolve()
  const [zero, full] = boxFrames(el)
  const undo = hold(el)
  const a = play(el, [full, zero], MOTION.fast, { easing: MOTION.exit, fill: 'forwards' })
  return settled(a).then(() => {
    undo()
    a?.cancel()
  })
}

/**
 * Every <details> under `root` opens and closes smoothly: its content grows from 0 (or, when the content is a
 * floating popover, position absolute, it pops from its anchor) and shrinks back before it closes. One
 * delegated listener, so folds drawn later (review topics, settings groups, More about privacy) get it too.
 * Setting `.open` in code stays instant.
 */
export function installFolds(root: HTMLElement): void {
  root.addEventListener('click', e => {
    const summary = (e.target as Element | null)?.closest?.('summary')
    const d = summary?.parentElement
    if (!summary || !(d instanceof HTMLDetailsElement) || !root.contains(d) || !motionOn()) return
    const parts = Array.from(d.children).filter((c): c is HTMLElement => c !== summary && c instanceof HTMLElement)
    const floating = (c: HTMLElement) => getComputedStyle(c).position === 'absolute'
    e.preventDefault()
    if (!d.open || d.dataset.fold === 'closing') {
      // Open (or reopen one on its way closed).
      delete d.dataset.fold
      for (const c of parts) c.getAnimations().forEach(a => a.cancel())
      d.open = true
      for (const c of parts) void (floating(c) ? popIn(c) : expand(c))
      return
    }
    d.dataset.fold = 'closing'
    void Promise.all(parts.map(c => (floating(c) ? popOut(c) : collapse(c)))).then(() => {
      if (d.dataset.fold !== 'closing') return // reopened meanwhile
      delete d.dataset.fold
      d.open = false
      for (const c of parts) c.getAnimations().forEach(a => a.cancel())
    })
  })
}

// ── screens ───────────────────────────────────────────────────────────────────────

export type Transition = { kind: 'none' } | { kind: 'forward' } | { kind: 'back' } | { kind: 'step'; dir: 1 | -1 }

/** A pitch's path, in order (the stepper). */
const STEPS = ['material', 'outline', 'start']
const pathOf = (hash: string) => hash.replace(/^#\/?/, '').split('?')[0].replace(/\/+$/, '')

/**
 * How the screen for `to` comes in, coming from `from` (null: the first screen). `previous` is the screen before
 * `from` (going there again is Back). The same screen with another query is a redraw: no motion.
 */
export function transitionFor(from: string | null, to: string, previous: string | null = null): Transition {
  if (from === null) return { kind: 'forward' }
  const a = pathOf(from)
  const b = pathOf(to)
  if (a === b) return { kind: 'none' }
  const pa = a.split('/')
  const pb = b.split('/')
  if (pa[0] === 'talk' && pb[0] === 'talk' && pa[1] === pb[1] && pa.length <= 3 && pb.length <= 3) {
    const i = STEPS.indexOf(pa[2] ?? 'material')
    const j = STEPS.indexOf(pb[2] ?? 'material')
    if (i >= 0 && j >= 0) return i === j ? { kind: 'none' } : { kind: 'step', dir: j > i ? 1 : -1 }
  }
  if (previous !== null && pathOf(previous) === b) return { kind: 'back' }
  // Up the tree is back too: a pitch → Home, a pitch's file → its Deck.
  if ((b === '' && a !== 'setup' && a !== 'probe') || a.startsWith(`${b}/`)) return { kind: 'back' }
  if (pa[0] === 'talk' && pb[0] === 'talk' && pa[1] === pb[1] && pb.length < pa.length) return { kind: 'back' }
  return { kind: 'forward' }
}

/**
 * Screen changes for the app's main area. Call `route(location.hash)` at the start of every route: on a real
 * navigation the next screen drawn into `main` comes in (the top fades in, the sheet slides up); a redraw of
 * the screen already showing (polling, a refresh after a save) is left alone.
 */
export function screenMotion(main: HTMLElement) {
  let current: string | null = null
  const trail: string[] = []
  let pending: { t: Transition; at: number; from: ScreenSnap } | null = null
  if (typeof MutationObserver !== 'undefined')
    new MutationObserver(() => {
      if (!pending) return
      const screen = main.firstElementChild
      if (!screen) return
      const { t, at, from } = pending
      pending = null
      // A screen that took very long to load just appears.
      if (Date.now() - at < 6000) enterScreen(screen, t, from)
    }).observe(main, { childList: true })
  return {
    route(hash: string) {
      if (hash === current) return // a redraw of this screen (a navigation still waiting for its data stays pending)
      const prev = trail.length >= 2 ? trail[trail.length - 2] : null
      const t = transitionFor(current, hash, prev)
      if (prev !== null && pathOf(prev) === pathOf(hash)) trail.pop()
      else trail.push(hash)
      if (trail.length > 40) trail.shift()
      trail[trail.length - 1] = hash
      current = hash
      // What the screen that's leaving looks like (it's still drawn: the next one waits for its data).
      pending = t.kind === 'none' ? null : { t, at: Date.now(), from: snapScreen(main, t) }
    },
  }
}

const isSheet = (el: Element) => el.classList.contains('ui-sheet')

// ── what the leaving screen looked like (for things that carry over: the top bar's icons, the stepper) ──

type Box = { x: number; y: number; w: number; h: number }
type StepLook = { bar: Box; barBg: string; barGlow: string; label: Box; size: number; color: string; current: boolean; short: boolean }
/** The leaving screen: which top bar icons it had, and where its stepper's bars and labels were. */
export type ScreenSnap = { bar: Set<string> | null; steps: StepLook[] | null } | null

/** The top bar's controls by what they are (the back chevron, ⚙, the ⋯ menu with or without its dot). */
function barItems(bar: Element): Array<[Element, string]> {
  const first = bar.firstElementChild
  const items: Array<[Element, string]> = []
  if (first?.classList.contains('ui-icon')) items.push([first, 'back'])
  for (const el of Array.from(bar.querySelector('.ui-topbar-actions')?.children ?? []))
    items.push([el, el.getAttribute('aria-haspopup') ? `menu${el.classList.contains('hm-has-dot') ? '.dot' : ''}` : (el.getAttribute('aria-label') ?? el.textContent ?? '')])
  return items
}

/** The stepper's bars and labels, relative to its list (so a title of another height or a scroll doesn't count). */
function stepLooks(root: ParentNode): StepLook[] | null {
  const ol = root.querySelector('.ui-stepper ol')
  if (!ol) return null
  const o = ol.getBoundingClientRect()
  const box = (el: Element): Box => {
    const r = el.getBoundingClientRect()
    return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height }
  }
  const looks: StepLook[] = []
  for (const a of Array.from(ol.querySelectorAll('a.ui-step'))) {
    const bar = a.querySelector('.ui-step-bar')
    const label = a.querySelector('.ui-step-label')
    if (!bar || !label) return null
    const b = getComputedStyle(bar)
    const l = getComputedStyle(label)
    looks.push({
      bar: box(bar),
      barBg: b.backgroundColor,
      barGlow: b.boxShadow,
      label: box(label),
      size: parseFloat(l.fontSize) || 13,
      color: l.color,
      current: a.classList.contains('current'),
      short: !!label.querySelector('.ui-step-short'),
    })
  }
  return looks
}

function snapScreen(main: Element, t: Transition): ScreenSnap {
  if (!motionOn()) return null
  const old = main.firstElementChild
  if (!old) return null
  const bar = old.querySelector(':scope > .ui-topbar')
  return { bar: bar ? new Set(barItems(bar).map(([, k]) => k)) : null, steps: t.kind === 'step' ? stepLooks(old) : null }
}

/** A label whose words change ("Learned" ↔ "What it learned 1"). */
const swaps = (o: StepLook, n: StepLook) => n.short && o.current !== n.current

/**
 * How far into a step change (in the animation's eased progress, 0 to 1) label `i`'s neighbours have moved
 * clear of the spot it lands on. A gliding label's left edge and scale go linearly in progress from its old
 * look to its new one (it scales about its left edge), so this walks that path back from the end.
 */
function clearAt(i: number, before: StepLook[], now: StepLook[]): number {
  const land = now[i].label
  let p = 0
  for (const j of [i - 1, i + 1]) {
    const o = before[j]
    const n = now[j]
    if (!o || !n || swaps(o, n)) continue // a swapped neighbour doesn't travel
    for (let q = 1; q >= 0; q -= 0.05) {
      const x = n.label.x + (o.label.x - n.label.x) * (1 - q)
      const w = n.label.w * (o.size / n.size + (1 - o.size / n.size) * q)
      if (x < land.x + land.w + 4 && x + w > land.x - 4) {
        p = Math.max(p, q + 0.05)
        break
      }
    }
  }
  return p
}

/** The stepper after a step change: each bar and label glides from where it was (the green bar slides to the
 *  new step and grows; the old step's label shrinks back to small and muted). */
function stepperIn(screen: Element, before: StepLook[] | null | undefined) {
  const now = stepLooks(screen)
  const anchors = Array.from(screen.querySelectorAll('.ui-stepper a.ui-step'))
  if (!before || !now || before.length !== now.length || anchors.length !== now.length) return
  now.forEach((n, i) => {
    const o = before[i]
    const bar = anchors[i].querySelector('.ui-step-bar')
    const label = anchors[i].querySelector('.ui-step-label')
    if (n.bar.w > 0 && n.bar.h > 0) {
      const dy = o.bar.y + o.bar.h / 2 - (n.bar.y + n.bar.h / 2)
      play(
        bar,
        [
          { transformOrigin: '0 50%', transform: `translate(${o.bar.x - n.bar.x}px, ${dy}px) scale(${o.bar.w / n.bar.w}, ${o.bar.h / n.bar.h})`, backgroundColor: o.barBg, boxShadow: o.barGlow },
          { transformOrigin: '0 50%', transform: 'none', backgroundColor: n.barBg, boxShadow: n.barGlow },
        ],
        MOTION.base,
      )
    }
    // A label whose words change doesn't travel: the old words can't morph into the new ones, and the longer
    // one sliding over from the old column would run into its neighbour (at 320 px its badge landed on
    // "Start"). It fades in where it ends up, once the neighbours gliding past have cleared that spot (the
    // offset is in eased progress, so even 0.8 starts the fade about a quarter of the way in), while the bars
    // glide.
    if (swaps(o, n)) {
      const hold = Math.min(0.85, Math.max(0.2, clearAt(i, before, now)))
      play(label, [{ opacity: 0, color: o.color }, { opacity: 0, offset: hold }, { opacity: 1, color: n.color }], MOTION.base)
    }
    // The others glide and resize from their left edge and vertical middle (like the bars), so the text's
    // baseline slides straight across instead of jumping on the first frame.
    else if (o.size !== n.size || o.label.x !== n.label.x || o.color !== n.color) {
      const dy = o.label.y + o.label.h / 2 - (n.label.y + n.label.h / 2)
      play(
        label,
        [
          { transformOrigin: '0 50%', transform: `translate(${o.label.x - n.label.x}px, ${dy}px) scale(${o.size / n.size})`, color: o.color },
          { transformOrigin: '0 50%', transform: 'none', color: n.color },
        ],
        MOTION.base,
      )
    }
  })
}

/** The top bar on a real navigation stays put, except controls the last screen didn't have (a pitch's back
 *  and ⚙ coming from Home, the ⋯ gaining its dot): those fade in with the screen instead of popping. */
function topBarIn(bar: Element, before: Set<string> | null | undefined) {
  for (const [el, key] of barItems(bar)) if (!before?.has(key)) fadeIn(el, MOTION.base)
}

/** A screen comes in. `from` is what the leaving screen looked like (screenMotion records it). */
export function enterScreen(screen: Element, t: Transition, from: ScreenSnap = null): void {
  if (!motionOn() || t.kind === 'none') return
  if (!screen.classList.contains('ui-screen')) return void riseIn(screen, 10)
  const back = t.kind === 'back'
  // Inside a pitch the top bar and title stay put; the stepper's bars glide to the new step and the step's
  // content changes.
  if (t.kind === 'step') {
    heroWait(screen, () => {
      stepperIn(screen, from?.steps)
      for (const el of Array.from(screen.children)) {
        if (el.classList.contains('hm-body')) bodyIn(el, t)
        else if (el.classList.contains('hm-flash') || el.classList.contains('ph-donebar')) fadeIn(el, MOTION.base, 40)
      }
    })
    return
  }
  heroWait(screen, () => {
    for (const el of Array.from(screen.children)) {
      if (el.classList.contains('ui-topbar')) topBarIn(el, from?.bar)
      else if (isSheet(el)) sheetIn(el, back ? 16 : MOTION.rise, back ? MOTION.base : MOTION.slow)
      else if (el.classList.contains('hm-body')) bodyIn(el, t)
      else if (el.classList.contains('ph-donebar')) riseIn(el, 8, MOTION.base, 60)
      else if (el.classList.contains('hm-pitch-head') || el.classList.contains('hm-flash')) riseIn(el, back ? 4 : 8)
      else fadeIn(el, back ? MOTION.base : MOTION.slow) // the hero and its status: a plain fade
    }
  })
}

/** A pitch step's body: its own sheet slides up; everything else fades in (sideways between steps). */
function bodyIn(body: Element, t: Transition) {
  const parts = (kids: Element[]) =>
    heroWait(body, () => {
      for (const el of kids) {
        if (isSheet(el)) sheetIn(el, t.kind === 'back' ? 16 : 24, MOTION.slow)
        else if (t.kind === 'step') slideIn(el, t.dir)
        else riseIn(el, t.kind === 'back' ? 4 : 10)
      }
    })
  if (body.childElementCount) return parts(Array.from(body.children))
  // The step loads its content after the shell is drawn (Deck, Team, Settings): bring it in when it lands.
  if (typeof MutationObserver === 'undefined') return
  const mo = new MutationObserver(() => {
    if (!body.childElementCount) return
    mo.disconnect()
    clearTimeout(timer)
    parts(Array.from(body.children))
  })
  mo.observe(body, { childList: true })
  const timer = setTimeout(() => mo.disconnect(), 4000)
}

/** A fold's chevron, drawn again already turned: turn it from closed to open (› to ⌄). */
export const turn = (chev: El) => play(chev, [{ transform: 'rotate(0deg)' }, { transform: 'rotate(90deg)' }], MOTION.base)
