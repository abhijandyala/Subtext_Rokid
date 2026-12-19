// The glasses hero: Rokid-style smart glasses in 3D, turning slowly at the top of a screen, with "Subtext"
// on the right arm. Built in code with three.js, loaded lazily on first use. One pose ('held', the Connect
// screen) shows them held up by a hand and gently bobbing instead: the hand is the W3C Immersive Web
// generic hand (@webxr-input-profiles/assets, MIT), a skinned glTF fetched only when a held hero appears.
//
// One WebGL context for the whole page: every hero is a plain 2D canvas, and a shared offscreen renderer
// draws the model and copies each hero's frame in. Screens are re-rendered often, so heroes that leave the
// DOM are dropped, and the renderer is disposed once none are left. Until the 3D model is ready the hero shows
// only its glow, then the model fades in; an SVG drawing of the glasses stands in only when the 3D can't come
// (no WebGL, three.js failed to load) or is very late (FLAT_AFTER_MS).
//
// Two optional settings around the glasses: scene 'laptop' puts a laptop (built in code) behind them, its
// screen showing the Connect QR or "Not connected"; backdrop 'wordmark' sets a big "Subtext" in Unbounded
// (the one display face, self-hosted, one weight) behind them.
import unbounded700 from '@fontsource/unbounded/files/unbounded-latin-700-normal.woff2?url'
import { ensureUiStyles, pill } from './ui'
// Only the URL is bundled here; the file is fetched when a 'held' hero first draws.
import handGlbUrl from '@webxr-input-profiles/assets/dist/profiles/generic-hand/left.glb?url'

export interface HeroOptions {
  /** 'large' (about 220 px tall, full width: front-door screens) or 'small' (about 64 px: dense working screens). */
  size?: 'large' | 'small'
  /** The state the glasses (or laptop) are in: ok (green), warn (amber), off (grey). With statusLabel it shows as
   * one pill centred under the glasses ("Laptop offline"); without, it's only in the hero's accessible name. */
  status?: 'ok' | 'warn' | 'off' | null
  /** The pill's text (e.g. "Glasses ready · 78%"), and the hero's accessible name. */
  statusLabel?: string
  /** Move (default true): turn slowly, or bob gently when held. Reduced motion always shows a still view. */
  spin?: boolean
  /** 'spin' (default): the glasses alone, turning. 'held': a hand holds them up, and they bob instead of turning. */
  pose?: 'spin' | 'held'
  /** The cue in the right lens is lit (default: unless status is 'off'). false: glasses that aren't connected, the display dimmed. */
  display?: boolean
  /** 'laptop': a laptop sits behind the glasses (Connect, and the laptop errors). The glasses stay in front
   * (held by the hand with pose 'held'; floating and gently swaying otherwise); the laptop stays still. */
  scene?: 'laptop' | null
  /** What the laptop's screen shows: 'connect' (default: the Subtext QR, "Scan with your phone"), 'offline'
   * (dimmed, a no-Wi-Fi mark, "Not connected") or 'expired' (a dimmed QR crossed out in amber, "Link expired").
   * Only with scene 'laptop'. */
  laptopScreen?: LaptopScreen
  /** 'wordmark': a large, quiet "Subtext" in the display face behind the glasses (Home, first time). */
  backdrop?: 'wordmark' | null
}

type Three = typeof import('three')
/** What the laptop's screen shows (scene 'laptop'). */
export type LaptopScreen = 'connect' | 'offline' | 'expired'

interface Engine {
  T: Three
  renderer: import('three').WebGLRenderer
  scene: import('three').Scene
  camera: import('three').PerspectiveCamera
  pivot: import('three').Group
  model: import('three').Group
  /** The waveguide cue's material (dimmed for glasses that aren't connected). */
  hud: import('three').MeshBasicMaterial
  /** The hologram floating beside the glasses (large, turning heroes only). */
  holo: import('three').Mesh
  /** Lights only the held pose uses: [a cool rim along the top of the frame, a green back light]. The laptop
   * scene keeps the rim; its screen's own light stands in for the green one. */
  heldLights: import('three').Light[]
  /** The hand for 'held' heroes: loaded on first need, parented to the glasses' 'grip-right' anchor. */
  hand: { state: 'idle' | 'loading' | 'ready' | 'failed'; rig: import('three').Object3D | null }
  /** The laptop for scene 'laptop' heroes: built on first need (in code, no files), hidden otherwise. */
  laptop: Laptop | null
  anisotropy: number
  dispose(): void
}

interface Hero {
  el: HTMLElement
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D | null
  spin: boolean
  pose: 'spin' | 'held'
  display: boolean
  /** Show the hologram beside the glasses: large heroes that turn alone (no hand, laptop or wordmark behind). */
  holo: boolean
  scene: 'laptop' | null
  laptopScreen: LaptopScreen
  visible: boolean
  /** Has been in the document at least once (a hero is made before render() attaches it). */
  seen: boolean
  born: number
  drawn: boolean
  io: IntersectionObserver | null
}

const BOB_MS = 3600 // one slow float up and down
const BOB_AMP = 0.42 // model units (cm): about 5 px each way on a large hero
/** No 3D frame after this long (a slow phone, a busy design canvas): show the drawing until it comes. */
const FLAT_AFTER_MS = 6500
const FLAT_AFTER_SNAPSHOT_MS = 30000
const STILL_ANGLE = 0.62 // a three-quarter view: the front, the camera and the right temple's "Subtext" toward the viewer
const heroes = new Set<Hero>()
let engine: Engine | null = null
let loading: Promise<Engine | null> | null = null
let retries = 0
let raf = 0
let sweeper: MutationObserver | null = null
let snapshot = false
/** three.js or WebGL can't load here: the heroes keep their drawings. */
let broken = false

/**
 * Snapshot mode: each hero draws one still three-quarter frame, then the WebGL context is given back until
 * a new hero needs drawing. For pages that run many documents at once (the design canvas's frames), where
 * the browser caps live WebGL contexts and would otherwise drop the oldest ones over and over.
 */
export function heroSnapshots(on = true): void {
  snapshot = on
}

/** Lab only (glasses-lab.html, not shipped): hold the still view at this angle instead of the three-quarter one. */
let labAngle: number | null = null
let labHolo = 1
export function heroLabAngle(a: number | null, holo = 1): void {
  labAngle = a
  labHolo = holo
}

const reducedMotion = () => {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/**
 * The 3D glasses, centred. Put it at the top of front-door screens (size 'large': Connect, Home, New pitch,
 * Start, Ready/standby, Review summary, Live with no cue) and as a small mark on dense screens ('small').
 */
export function glassesHero(opts: HeroOptions = {}): HTMLElement {
  ensureUiStyles()
  const size = opts.size ?? 'large'
  const status = opts.status ?? null
  const statusText = opts.statusLabel ?? (status === 'ok' ? 'Glasses ready' : status === 'warn' ? 'Glasses need attention' : status === 'off' ? 'Glasses not connected' : '')
  const scene = opts.scene === 'laptop' ? 'laptop' : null
  const laptopScreen: LaptopScreen = opts.laptopScreen === 'offline' || opts.laptopScreen === 'expired' ? opts.laptopScreen : 'connect'
  const wordmark = opts.backdrop === 'wordmark' && size === 'large'
  // One pill under the glasses (large heroes, when there's a label to show): the screen's status.
  const showPill = !!(status && opts.statusLabel && size === 'large')
  const canvas = document.createElement('canvas')
  canvas.className = 'ui-hero-canvas'
  canvas.setAttribute('aria-hidden', 'true')
  const el = document.createElement('div')
  const pose = opts.pose ?? 'spin'
  // Until its first 3D frame is drawn a hero shows just its glow; the canvas then fades in. The SVG drawing
  // (--flat) shows only if the 3D can't load, or hasn't drawn after FLAT_AFTER_MS.
  el.className = [
    'ui-hero',
    `ui-hero--${size}`,
    pose === 'held' && 'ui-hero--held',
    scene && 'ui-hero--laptop',
    wordmark && 'ui-hero--wordmark',
    showPill && 'ui-hero--pill',
    broken && 'ui-hero--flat',
  ]
    .filter(Boolean)
    .join(' ')
  el.setAttribute('role', 'img')
  const what = scene
    ? laptopScreen === 'offline'
      ? 'Subtext glasses in front of a laptop that isn’t connected'
      : laptopScreen === 'expired'
        ? 'Subtext glasses in front of a laptop whose setup link has expired'
        : 'Subtext glasses in front of your laptop'
    : 'Subtext glasses'
  el.setAttribute('aria-label', statusText ? `${what} · ${statusText}` : what)
  const glow = document.createElement('div')
  glow.className = 'ui-hero-glow'
  if (wordmark) el.appendChild(wordmarkSvg())
  el.append(glow, fallbackSvg(scene ? laptopScreen : null), canvas)
  if (showPill) {
    const row = document.createElement('div')
    row.className = 'ui-hero-pill'
    row.setAttribute('aria-hidden', 'true') // the hero's label says it already
    row.appendChild(pill(opts.statusLabel!, status!))
    el.appendChild(row)
  }

  const hero: Hero = {
    el,
    canvas,
    ctx: null,
    spin: opts.spin !== false,
    pose,
    display: opts.display ?? status !== 'off',
    holo: size === 'large' && pose === 'spin' && !scene && !wordmark,
    scene,
    laptopScreen,
    visible: true,
    seen: false,
    born: performance.now(),
    drawn: false,
    io: null,
  }
  if (typeof IntersectionObserver !== 'undefined') {
    hero.io = new IntersectionObserver(entries => {
      for (const e of entries) hero.visible = e.isIntersecting
      kick()
    })
    hero.io.observe(el)
  }
  // The 3D model is already up (a screen redrawn by a poll): show this hero's first frame at once, without
  // the fade, so a redraw doesn't blink the glasses (and never shows the drawing). The angle follows the
  // clock, so the turn carries on.
  if (engine && (pose === 'spin' || engine.hand.state === 'ready')) el.classList.add('ui-hero--instant')
  heroes.add(hero)
  if (!broken)
    setTimeout(
      () => {
        if (!hero.drawn && hero.el.isConnected) hero.el.classList.add('ui-hero--flat')
      },
      snapshot ? FLAT_AFTER_SNAPSHOT_MS : FLAT_AFTER_MS,
    )
  watchRemovals()
  // Starts three.js loading (unless the page is hidden: then on its return).
  kick()
  return el
}

// -- the loop -----------------------------------------------------------------

const still = () => snapshot || reducedMotion()

function kick() {
  if (raf || document.hidden) return
  if (![...heroes].some(h => h.visible && (!h.drawn || (h.spin && !still())))) {
    // Snapshot mode: nothing on screen needs drawing (all drawn, or out of view), so give the context back.
    if (snapshot && engine) {
      const e = engine
      engine = null
      e.dispose()
    }
    return
  }
  // No renderer (snapshot mode gave it back after the last drawing, or the context was lost): build one again.
  if (!engine) return void (!loading && !broken && loadEngine().then(e => e && kick()))
  raf = requestAnimationFrame(tick)
}

function tick(now: number) {
  raf = 0
  sweep()
  const e = engine
  if (!e || document.hidden) return
  const stillNow = still()
  let more = false
  let waiting = false // a held hero waiting for its hand (its load kicks the loop again)
  for (const h of heroes) {
    if (!h.visible || !h.el.isConnected) continue
    const moving = h.spin && !stillNow
    if (h.drawn && !moving) continue
    if (h.pose === 'held' && !handSettled(e)) {
      waiting = true
      continue
    }
    const done = draw(e, h, moving ? now : null)
    if (done === true) h.drawn = true
    // Not laid out yet (zero size): leave it; the observers kick the loop when it shows.
    if (moving || (!h.drawn && done !== 'unsized')) more = true
  }
  if (more) raf = requestAnimationFrame(tick)
  else if (snapshot && engine === e && !waiting) {
    // Every hero on screen has its frame (kept in its own 2D canvas): free the context.
    engine = null
    e.dispose()
  }
}

/** Draw one hero's frame on the shared renderer and copy it into the hero's own canvas (now: null = still). */
function draw(e: Engine, h: Hero, now: number | null): boolean | 'unsized' {
  // The canvas's own box: a hero with a pill keeps a strip at its bottom for it.
  const w = h.canvas.clientWidth
  const ht = h.canvas.clientHeight
  if (!w || !ht) return 'unsized'
  // Render in device pixels (up to 3x, a phone's screen), and at least 2x for snapshots: the design canvas
  // scales its frames, and a 1x still looks soft there.
  const dpr = Math.min(3, Math.max(snapshot ? 2 : 1, window.devicePixelRatio || 1))
  const pw = Math.round(w * dpr)
  const ph = Math.round(ht * dpr)
  if (h.canvas.width !== pw || h.canvas.height !== ph) {
    h.canvas.width = pw
    h.canvas.height = ph
    h.ctx = null
  }
  h.ctx ??= h.canvas.getContext('2d')
  if (!h.ctx) return false
  const r = e.renderer
  const src = r.domElement
  // Grow the shared drawing buffer to fit the largest hero; each hero uses its bottom-left corner.
  if (src.width < pw || src.height < ph) r.setSize(Math.max(src.width, pw), Math.max(src.height, ph), false)
  r.setViewport(0, 0, pw, ph)
  r.setScissor(0, 0, pw, ph)
  r.setScissorTest(true)
  const lap = h.scene === 'laptop' ? laptopFor(e) : null
  let lit = 0 // how far on the hologram is, 0 to 1
  if (e.laptop) e.laptop.show(lap ? h.laptopScreen : null)
  if (lap) laptopPose(e, h.pose, pw / ph, now)
  else if (h.pose === 'held') holdPose(e, pw / ph, now)
  else {
    const holo = h.holo && h.display
    frame(e, pw / ph, holo)
    const at = now === null ? { angle: labAngle ?? STILL_ANGLE, holo: labHolo } : turnAt(now)
    // With the hologram out in front, the glasses turn about a point nearer their front, so the pair of
    // them (frame and hologram) stays in the middle of the view.
    // (Only as far as the held views need: edge-on, the arms would swing out of the picture.)
    e.pivot.position.set(holo ? -HOLO.lead * 0.64 * Math.tanh(Math.sin(at.angle) / 0.5) : 0, 0, 0)
    e.pivot.rotation.set(0, at.angle, 0)
    if (e.hand.rig) e.hand.rig.visible = false
    lit = holo ? at.holo : 0
  }
  e.heldLights.forEach((l, i) => (l.visible = lap ? i === 0 : h.pose === 'held'))
  e.hud.opacity = h.display ? 1 : 0.15
  // The hologram: only where there's room, only while the display is on, and only while the glasses hold
  // still. It comes on rising a little into place, and drifts while it's lit.
  e.holo.visible = lit > 0.01
  if (e.holo.visible) {
    const t = now === null ? 0 : now / 1000
    e.holo.position.y = HOLO.at[1] - 0.35 * (1 - lit) + (now === null ? 0 : 0.08 * Math.sin(t * 0.9))
    e.holo.scale.setScalar(0.94 + 0.06 * lit)
    ;(e.holo.material as import('three').MeshBasicMaterial).opacity = lit * (now === null ? 0.95 : 0.9 + 0.06 * Math.sin(t * 2.3))
  }
  r.render(e.scene, e.camera)
  // A lost context draws nothing: keep the hero's last frame (or its drawing) rather than copy in a blank.
  if (r.getContext().isContextLost()) return false
  h.ctx.clearRect(0, 0, pw, ph)
  h.ctx.drawImage(src, 0, src.height - ph, pw, ph, 0, 0, pw, ph)
  if (!h.drawn) h.el.classList.add('ui-hero--3d')
  retries = 0
  return true
}

/**
 * The motion. The glasses don't spin on and on: they hold at one three-quarter view with the hologram lit in
 * front of them, the hologram goes off, they turn, and they hold at the other three-quarter view with it lit
 * again. Always turning the same way: the first turn swings across the front, the second goes round the
 * back, so over one cycle you see the whole frame.
 *
 * One shared clock, so a screen redrawn by a poll carries on where the last left off; it resets once no
 * hero is left.
 */
const OTHER_ANGLE = -0.66
const HOLD_MS = 5200
const TURNS = [
  { from: STILL_ANGLE, to: OTHER_ANGLE, ms: 2300 }, // across the front
  { from: OTHER_ANGLE, to: STILL_ANGLE - 2 * Math.PI, ms: 4200 }, // round the back
]
const HOLO_ON_MS = 650
const HOLO_OFF_MS = 420
let turn: { at: number; t: number } | null = null
function turnAt(now: number): { angle: number; holo: number } {
  turn ??= { at: now, t: 0 }
  // Capped, so a pause (a hidden page, a dropped frame) doesn't jump the glasses round.
  turn.t += Math.min(100, Math.max(0, now - turn.at))
  turn.at = now
  const cycle = TURNS.reduce((sum, m) => sum + HOLD_MS + m.ms, 0)
  let t = turn.t % cycle
  for (const m of TURNS) {
    if (t < HOLD_MS) {
      // Holding: the hologram comes on, stays, and goes off just before the turn. A slow sway keeps it alive.
      const holo = Math.min(smooth(0, HOLO_ON_MS, t), 1 - smooth(HOLD_MS - HOLO_OFF_MS, HOLD_MS, t))
      const settle = Math.sin((t / HOLD_MS) * Math.PI)
      return { angle: m.from + 0.035 * settle * Math.sign(m.from), holo }
    }
    t -= HOLD_MS
    if (t < m.ms) {
      const k = t / m.ms
      const ease = k * k * k * (k * (6 * k - 15) + 10)
      return { angle: m.from + (m.to - m.from) * ease, holo: 0 }
    }
    t -= m.ms
  }
  return { angle: STILL_ANGLE, holo: 0 }
}

/** Fit the turning glasses (SWEEP_R in plan, HALF_H tall) in the view at every angle, a little from above. */
function frame(e: Engine, aspect: number, holo = false) {
  const cam = e.camera
  const half = Math.tan((cam.fov * Math.PI) / 360)
  // A point at radius R turning toward the camera stays inside the frustum when d > R * sqrt(1 + k^2) / k.
  const fit = (r: number, k: number) => (r * Math.sqrt(1 + k * k)) / k
  // With the hologram above them the glasses sit a little lower and smaller, so it has the room.
  const dist = (holo ? 1.14 : 1.04) * Math.max(fit(SWEEP_R, half * aspect), fit(HALF_H, half))
  cam.aspect = aspect
  cam.position.set(0, dist * 0.2, dist)
  cam.lookAt(0, holo ? 1.15 : -0.35, 0)
  cam.updateProjectionMatrix()
}

/**
 * The held pose: the glasses a little turned (the "Subtext" temple toward the viewer), held up by the hand,
 * floating up and down with a slight sway. now: null = the still frame (snapshots, reduced motion).
 */
function holdPose(e: Engine, aspect: number, now: number | null) {
  const ph = now === null ? 0 : (now / BOB_MS) * Math.PI * 2
  e.pivot.position.set(0, Math.sin(ph) * BOB_AMP, 0)
  e.pivot.rotation.set(HELD.pitch + 0.018 * Math.sin(ph - 0.6), HELD.yaw + 0.02 * Math.sin(ph * 0.5), HELD.roll + 0.03 * Math.sin(ph + 1.1))
  if (e.hand.rig) e.hand.rig.visible = true
  const cam = e.camera
  const half = Math.tan((cam.fov * Math.PI) / 360)
  // Fit HELD.width across and HELD.height down, whichever needs the camera further back.
  const dist = Math.max(HELD.width / 2 / (half * aspect), HELD.height / 2 / half)
  cam.aspect = aspect
  cam.position.set(HELD.look[0], HELD.look[1] + dist * 0.16, dist)
  cam.lookAt(...HELD.look)
  cam.updateProjectionMatrix()
}

/** Is this engine's hand ready (or given up on)? Starts loading it on first ask. */
function handSettled(e: Engine): boolean {
  if (e.hand.state === 'idle') {
    e.hand.state = 'loading'
    buildHand(e.T)
      .then(rig => {
        if (engine !== e) return disposeTree(rig) // the engine went (snapshot handback, lost context)
        const grip = e.model.getObjectByName('grip-right')
        if (!grip) throw new Error('no grip anchor')
        grip.add(rig)
        e.hand.rig = rig
        e.hand.state = 'ready'
      })
      .catch(err => {
        console.warn('[hero] hand unavailable, holding the glasses without it', err)
        e.hand.state = 'failed'
      })
      .finally(() => kick())
  }
  return e.hand.state === 'ready' || e.hand.state === 'failed'
}

// -- lifetime -----------------------------------------------------------------

/** Drop heroes that have left the page (or never arrived); dispose the renderer once none are left. */
function sweep() {
  const now = performance.now()
  for (const h of heroes) {
    if (h.el.isConnected) h.seen = true
    else if (h.seen || now - h.born > 5000) {
      h.io?.disconnect()
      heroes.delete(h)
    }
  }
  if (heroes.size === 0) {
    sweeper?.disconnect()
    sweeper = null
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    engine?.dispose()
    engine = null
    turn = null
  }
}

function watchRemovals() {
  if (sweeper || typeof MutationObserver === 'undefined') return
  sweeper = new MutationObserver(() => {
    if ([...heroes].some(h => (h.seen && !h.el.isConnected) || (!h.seen && h.el.isConnected))) sweep()
    kick()
  })
  sweeper.observe(document.body, { childList: true, subtree: true })
}

if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      // Snapshot mode: a hidden frame can't draw, so it shouldn't hold a context (or a slot) meanwhile.
      if (snapshot && engine) {
        const e = engine
        engine = null
        e.dispose()
      }
    } else kick()
  })

// -- the engine (three.js, lazily) ----------------------------------------------

function loadEngine(): Promise<Engine | null> {
  if (engine) return Promise.resolve(engine)
  if (loading) return loading
  loading = gpuSlot()
    .then(release =>
      build(release).catch(err => {
        release()
        throw err
      }),
    )
    .catch(err => {
      console.warn('[hero] 3D glasses unavailable, showing the drawing', err)
      broken = true
      for (const h of heroes) if (!h.drawn) h.el.classList.add('ui-hero--flat')
      return null
    })
    .then(e => {
      loading = null
      // Every hero may have gone while three.js loaded (or, in snapshot mode, the frame was hidden meanwhile).
      if (e && (heroes.size === 0 || (snapshot && document.hidden))) {
        e.dispose()
        return null
      }
      engine = e
      return e
    })
  return loading
}

/**
 * Snapshot mode only (the design canvas): wait for one of a few WebGL "slots" shared by every frame on the
 * page, so the frames take turns drawing instead of all opening a context at once and pushing each other's
 * out (the browser keeps ~16). The slots live on the top window (frames are same-origin); a frame that goes
 * away, or holds one too long, gives its slot back. Elsewhere: no wait.
 */
const SLOTS = 4
type SlotPool = { free: number; wait: (() => void)[] }
type SlotHost = Window & { __subtextHeroSlots?: SlotPool }
function gpuSlot(): Promise<() => void> {
  if (!snapshot) return Promise.resolve(() => {})
  let host: SlotHost
  try {
    host = window.top ?? window
    void host.document // throws if cross-origin
  } catch {
    host = window
  }
  const pool = (host.__subtextHeroSlots ??= { free: SLOTS, wait: [] })
  // Hand free slots to waiting frames (one torn down without its pagehide may throw: skip it).
  const next = () => {
    while (pool.free > 0 && pool.wait.length) {
      try {
        pool.wait.shift()!()
      } catch {
        /* a frame torn down mid-call */
      }
    }
  }
  return new Promise(resolve => {
    // This frame leaving while it waits: drop out of the queue.
    const leave = () => {
      const i = pool.wait.indexOf(take)
      if (i >= 0) pool.wait.splice(i, 1)
    }
    function take() {
      removeEventListener('pagehide', leave)
      pool.free--
      let held = true
      const release = () => {
        if (!held) return
        held = false
        host.clearTimeout(cap)
        removeEventListener('pagehide', release)
        pool.free++
        next()
      }
      // The timer runs on the top window, so a slot comes back even if this frame dies holding it.
      const cap = host.setTimeout(release, 15000)
      addEventListener('pagehide', release)
      resolve(release)
    }
    addEventListener('pagehide', leave)
    if (pool.free > 0) take()
    else pool.wait.push(take)
  })
}

async function build(release: () => void): Promise<Engine> {
  // Probe for WebGL, then give the probe's context straight back: browsers cap live contexts per page (the
  // design canvas runs many frames at once), so this must not hold a second one next to the renderer's.
  const probe = document.createElement('canvas')
  const gl = probe.getContext('webgl2') ?? probe.getContext('webgl')
  if (!gl) throw new Error('no WebGL')
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  const T = await import('three')
  await fontReady()

  // Pixel ratio stays 1: draw() sizes the drawing buffer in device pixels itself (CSS size x devicePixelRatio).
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  renderer.setPixelRatio(1)
  renderer.setSize(2, 2, false)
  renderer.setClearColor(0x000000, 0)
  renderer.outputColorSpace = T.SRGBColorSpace
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.0

  const scene = new T.Scene()
  const env = studioEnvironment(T, renderer)
  scene.environment = env
  scene.environmentIntensity = 1

  // A product-shot rig: soft key from the front left, two cool rims from behind so the black frame's edges
  // read on the black page, and a little green from below (the page's glow, bouncing onto the frame).
  const key = new T.DirectionalLight(0xffffff, 1.4)
  key.position.set(-6, 9, 10)
  const rimL = new T.DirectionalLight(0xe8fff1, 2.6)
  rimL.position.set(-9, 5, -10)
  const rimR = new T.DirectionalLight(0xe8fff1, 1.8)
  rimR.position.set(10, 4, -8)
  const glow = new T.PointLight(0x4dff88, 14, 28, 1.6)
  glow.position.set(0, -6, 2)
  scene.add(new T.HemisphereLight(0xe4ece7, 0x050806, 0.35), key, rimL, rimR, glow)
  // The held pose: a cool light from above and behind that traces the top of the frame and the rims against
  // the black page, and a green light behind the glasses (the page's glow, now behind them, not a floor).
  const top = new T.DirectionalLight(0xdfffea, 3.2)
  top.position.set(2, 12, -7)
  const back = new T.PointLight(0x4dff88, 7, 30, 1.4)
  back.position.set(-1, 1, -9)
  const heldLights = [top, back]
  scene.add(top, back)

  const pivot = new T.Group()
  pivot.name = 'pivot'
  const model = glassesModel(T, renderer.capabilities.getMaxAnisotropy())
  model.position.z = MODEL_CENTER_Z // turn about the middle of the glasses, not the front
  pivot.add(model)
  scene.add(pivot)
  const holo = hologram(T, renderer.capabilities.getMaxAnisotropy())
  pivot.add(holo)

  const camera = new T.PerspectiveCamera(28, 1.6, 1, 200)

  const canvas = renderer.domElement
  canvas.addEventListener('webglcontextlost', ev => {
    ev.preventDefault()
    // Heroes keep their last frame (it's in their own 2D canvas), or their glow (or drawing) if they had none yet.
    // Build a new renderer a little later (a phone back from the background, a browser short of contexts);
    // a few times in a row at most, with longer waits (any good frame resets the count).
    if (engine?.renderer === renderer) {
      engine.dispose()
      engine = null
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      if (retries < 5) setTimeout(() => heroes.size && void loadEngine().then(() => kick()), 1200 * 2 ** retries++)
    }
  })

  const eng: Engine = {
    T,
    renderer,
    scene,
    camera,
    pivot,
    model,
    hud: (model.getObjectByName('waveguide') as import('three').Mesh).material as import('three').MeshBasicMaterial,
    holo,
    heldLights,
    hand: { state: 'idle', rig: null },
    laptop: null,
    anisotropy: renderer.capabilities.getMaxAnisotropy(),
    dispose() {
      scene.traverse(o => disposeObject(o))
      eng.laptop?.dispose()
      env.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      release()
    },
  }
  return eng
}

/**
 * The reflections: a black studio with a big softbox overhead, a tall strip light each side and a dim card
 * in front, baked once into a PMREM map. Glossy black plastic is mostly what it reflects, so these shapes
 * are what make the frame look like a product shot rather than a flat silhouette.
 */
function studioEnvironment(T: Three, renderer: import('three').WebGLRenderer) {
  const room = new T.Scene()
  const walls = new T.Mesh(new T.BoxGeometry(40, 40, 40), new T.MeshBasicMaterial({ color: 0x262928, side: T.BackSide }))
  room.add(walls)
  const panel = (w: number, h: number, intensity: number, pos: [number, number, number], color = 0xffffff) => {
    const m = new T.MeshBasicMaterial({ color, side: T.DoubleSide })
    m.color.multiplyScalar(intensity)
    const p = new T.Mesh(new T.PlaneGeometry(w, h), m)
    p.position.set(...pos)
    p.lookAt(0, 0, 0)
    room.add(p)
  }
  panel(16, 8, 5, [0, 15, 2]) // overhead softbox
  panel(3, 14, 9, [-14, 2, 7]) // key strip, front left
  panel(2.2, 14, 3.2, [15, 3, -4], 0xd6e8dd) // strip, right (soft: it lands on the far lens as a streak)
  panel(2.2, 12, 5, [-6, 4, -15]) // kicker behind
  panel(1.4, 12, 3, [6, 0, 15]) // a narrow strip in front: one clean streak across each lens
  panel(26, 6, 0.32, [0, 4.5, 14]) // a wide soft card just above the camera: a sheen on the glossy front
  panel(22, 0.9, 7, [0, 12, 8]) // a long thin strip high in front: the top bar's highlight
  panel(18, 6, 0.9, [0, -15, 0], 0x4dff88) // the green glow below
  const pmrem = new T.PMREMGenerator(renderer)
  const tex = pmrem.fromScene(room, 0.02).texture
  room.traverse(o => disposeObject(o))
  pmrem.dispose()
  return tex
}

function disposeObject(o: import('three').Object3D) {
  const m = o as import('three').Mesh
  m.geometry?.dispose()
  ;(o as import('three').SkinnedMesh).skeleton?.dispose() // its bone texture
  const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
  for (const mat of mats) {
    for (const v of Object.values(mat)) if (v && typeof v === 'object' && 'isTexture' in v) (v as import('three').Texture).dispose()
    mat.dispose()
  }
}

function disposeTree(o: import('three').Object3D) {
  o.traverse(c => disposeObject(c))
}

async function fontReady() {
  try {
    await Promise.race([document.fonts.load('600 80px "Inter Variable"'), new Promise(r => setTimeout(r, 600))])
  } catch {
    /* system font then */
  }
}

// -- the model ----------------------------------------------------------------
// Modelled on Rokid Glasses (2025): a black, softly rectangular front with a solid keyhole bridge and a
// little face-form wrap; thick temples that house the electronics near the hinge, slimming toward the ear
// and bending down; a camera in a top corner; clear lenses with a faint green waveguide
// display in the right one.
//
// Units are about a centimetre (the front is ~14 cm wide, the temples ~14.5 cm long). The front faces +z
// (the camera at angle 0); the temples run back along -z. The wearer's right is -x, so the right temple
// (with "Subtext" on its outside) is on the -x side.
//
// glassesModel() returns a Group of named parts, for anything that poses the glasses (a hand holding them):
//   'front', 'lens-right', 'lens-left', 'waveguide', 'temple-right', 'temple-left', 'hinge-right',
//   'hinge-left', 'nose-pads', 'camera', 'label', 'label-maker', 'grating-right', 'grating-left' and two empty anchors, 'grip-right' / 'grip-left': a point
//   on the outer face of each temple, RIGHT_TEMPLE_GRIP_T along it (the straight part behind the hinge).
//   'grip-right' is oriented +x toward the front of the glasses along the temple, +y up, +z out of the
//   temple's outer face ('grip-left' is its mirror: +x toward the ear). Parent a hand to 'grip-right' and
//   it follows the glasses however they move. The temple there is TEMPLE_GRIP_SIZE wide (x) and tall (y).

const HALF_W = 7.2 // half the front's width, at the endpieces' outer faces
const TOP = 2.36 // the endpieces' top edge (the brow arches a hair above it)
const BOTTOM = -2.44 // the rims' lowest point
const DEPTH = 0.6 // the front's thickness, face to face
const EDGE = 0.16 // every edge of the front is rounded by this radius
const WRAP = 0.011 // face-form wrap: the front curves back by WRAP * x^2
/** The temple at the hinge: a tall slab, as tall as the endpiece it carries on from, its top edge level with the front's. */
const TEMPLE_H = 1.5
const TEMPLE_W = 0.8
const ARM_Y = TOP - TEMPLE_H / 2 // the temple's centre line where it meets the front
/** Where along the temple curve the hinge seam is (under a centimetre behind the front). */
const HINGE_T = 0.055
/** A hairline seam across the temple where the touch panel ends, just before the underside steps up. */
const SEAM_T = 0.445
/** The underside steps up between these, from the slab that holds the electronics to the slim ear piece. */
const STEP_T: [number, number] = [0.5, 0.64]
/** Where along each temple (0 hinge .. 1 ear tip) the grip anchors sit: the straight part behind the hinge. */
export const RIGHT_TEMPLE_GRIP_T = 0.4
/** The temple's thickness (across, x) and height (y) at the grip, in model units (about cm). */
export const TEMPLE_GRIP_SIZE = { width: 0.78, height: 1.45 }
/** Model z of the glasses' middle (front ~+0.4, ear tips ~-14.6): the model sits this far forward in the pivot. */
const MODEL_CENTER_Z = 7.0
/** Radius the turning glasses sweep in plan (x/z) about the pivot, and their half-height, for framing. */
const SWEEP_R = 10.4
const HALF_H = 4.4

const wrapZ = (x: number) => -WRAP * x * x
/** The y-rotation that makes a flat part face straight out of the wrapped front at x. */
const wrapAngle = (x: number) => Math.atan(2 * WRAP * x)
const smooth = (a: number, b: number, t: number) => {
  const k = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return k * k * (3 - 2 * k)
}

// -- small mesh builder ------------------------------------------------------------
// Every surface of the glasses is built vertex by vertex with its exact normal (no normals guessed from
// triangles), so curved edges shade as smooth curves and flat faces as flat: no facets at any size.

type P2 = [number, number]
type Piece = P2 | [P2, P2, P2]
interface Loop {
  p: P2[]
  /** Unit normals pointing out of the loop. */
  n: P2[]
}

function meshBuilder() {
  const pos: number[] = []
  const nor: number[] = []
  const idx: number[] = []
  const v = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
    pos.push(x, y, z)
    nor.push(nx, ny, nz)
    return pos.length / 3 - 1
  }
  /** A triangle, wound to face the way its vertices' normals point. */
  const tri = (a: number, b: number, c: number) => {
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2]
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az
    const wx = pos[c * 3] - ax, wy = pos[c * 3 + 1] - ay, wz = pos[c * 3 + 2] - az
    const gx = uy * wz - uz * wy, gy = uz * wx - ux * wz, gz = ux * wy - uy * wx
    const sx = nor[a * 3] + nor[b * 3] + nor[c * 3]
    const sy = nor[a * 3 + 1] + nor[b * 3 + 1] + nor[c * 3 + 1]
    const sz = nor[a * 3 + 2] + nor[b * 3 + 2] + nor[c * 3 + 2]
    if (gx * sx + gy * sy + gz * sz < 0) idx.push(a, c, b)
    else idx.push(a, b, c)
  }
  /** Two triangles between the edges a-b and c-d. */
  const quad = (a: number, b: number, c: number, d: number) => {
    tri(a, b, c)
    tri(c, b, d)
  }
  const geometry = (T: Three) => {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
    g.setAttribute('normal', new T.Float32BufferAttribute(nor, 3))
    g.setIndex(idx)
    return g
  }
  return { v, tri, quad, geometry }
}
type MeshBuilder = ReturnType<typeof meshBuilder>

/** Lines and cubic béziers from `start`, as closely spaced points. */
function trace(start: P2, pieces: Piece[]): P2[] {
  const out: P2[] = [start]
  let p = start
  for (const piece of pieces) {
    if (typeof piece[0] === 'number') {
      const q = piece as P2
      const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 0.02))
      for (let i = 1; i <= n; i++) out.push([p[0] + ((q[0] - p[0]) * i) / n, p[1] + ((q[1] - p[1]) * i) / n])
      p = q
    } else {
      const [a, b, q] = piece as [P2, P2, P2]
      for (let i = 1; i <= 96; i++) {
        const t = i / 96
        const s = 1 - t
        out.push([
          s * s * s * p[0] + 3 * s * s * t * a[0] + 3 * s * t * t * b[0] + t * t * t * q[0],
          s * s * s * p[1] + 3 * s * s * t * a[1] + 3 * s * t * t * b[1] + t * t * t * q[1],
        ])
      }
      p = q
    }
  }
  return out
}

/** A closed outline as evenly spaced points (about `step` apart), counter-clockwise, each with its outward normal. */
function loopOf(points: P2[], step: number): Loop {
  const pts = points.slice()
  const first = pts[0]
  const last = pts[pts.length - 1]
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6) pts.pop()
  let area = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    area += a[0] * b[1] - b[0] * a[1]
  }
  if (area < 0) pts.reverse()
  const cum = [0]
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]))
  }
  const total = cum[pts.length]
  const count = Math.max(8, Math.round(total / step))
  const p: P2[] = []
  let seg = 0
  for (let i = 0; i < count; i++) {
    const d = (i / count) * total
    while (cum[seg + 1] < d) seg++
    const a = pts[seg]
    const b = pts[(seg + 1) % pts.length]
    const f = (d - cum[seg]) / Math.max(1e-9, cum[seg + 1] - cum[seg])
    p.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f])
  }
  // Normals from the points two either side: a wider base hides the last trace of a joint between pieces.
  const n: P2[] = p.map((_, i) => {
    const a = p[(i - 2 + count) % count]
    const b = p[(i + 2) % count]
    const tx = b[0] - a[0]
    const ty = b[1] - a[1]
    const l = Math.hypot(tx, ty) || 1
    return [ty / l, -tx / l]
  })
  return { p, n }
}

// -- the shape ------------------------------------------------------------------------
// Drawn after a 360-degree video of the real Rokid Glasses: a thick, glossy, Wayfarer-like front. Each lens
// is a rounded square, wider at the top and leaning away from the nose below; the bridge is deep, its top
// dipping a little under the brow; the rims are about half a centimetre thick all round. At each top outer
// corner a square endpiece stands out past the rim, as tall as the temple, which carries straight back from
// it. The camera is a small dark lens in the face of the wearer's left endpiece.

/** The front's outline. Right half (+x) from the top of the bridge round to its underside, then mirrored. */
function frontOutline(): P2[] {
  const W = HALF_W
  const E = TOP - TEMPLE_H // the endpiece's underside
  const half = trace(
    [0, 1.95],
    [
      [[0.5, 1.95], [0.85, 2.3], [1.45, 2.38]], // up out of the bridge's dip
      [[2.6, 2.52], [4.7, 2.5], [5.9, 2.42]], // the brow, barely arched
      [W - 0.2, TOP],
      [[W - 0.08, TOP], [W, TOP - 0.08], [W, TOP - 0.2]], // the endpiece's top outer corner, nearly square
      [W, E + 0.2],
      [[W, E + 0.08], [W - 0.08, E], [W - 0.2, E]], // and its lower one
      [W - 0.3, E],
      [[6.75, E], [6.63, E - 0.2], [6.55, E - 0.6]], // a fillet down into the rim
      [6.42, -0.4],
      [[6.2, -1.5], [5.35, BOTTOM], [4.0, BOTTOM]], // the round lower outer corner
      [2.9, BOTTOM],
      [[1.9, BOTTOM], [1.1, -1.95], [0.86, -1.0]], // up beside the nose, leaning in
      [[0.66, -0.2], [0.62, 0.8], [0, 0.8]], // into the underside of the bridge
    ],
  )
  const mirrored = half
    .slice(1, -1)
    .reverse()
    .map(([x, y]): P2 => [-x, y])
  return [...half, ...mirrored]
}

/** One lens opening (side -1 or +1 of the bridge): a rounded square, wider at the top, leaning in below. */
function lensOutline(side: number): P2[] {
  return trace(
    [1.02, 0.9],
    [
      [[0.94, 1.45], [1.4, 1.86], [1.95, 1.87]],
      [[3.2, 1.92], [4.5, 1.97], [5.3, 1.95]],
      [[5.8, 1.94], [6.075, 1.66], [6.02, 1.15]],
      [5.86, -0.35],
      [[5.75, -1.4], [4.95, -1.98], [3.95, -1.98]],
      [3.0, -1.98],
      [[2.1, -1.98], [1.38, -1.55], [1.26, -0.75]],
      [1.02, 0.9],
    ],
  ).map(([x, y]): P2 => [x * side, y])
}

/** A vertex on the front after its face-form wrap (the wrap shears z by x, so the normal tips with it). */
function bent(m: MeshBuilder, x: number, y: number, z: number, nx: number, ny: number, nz: number) {
  const bx = nx + 2 * WRAP * x * nz
  const l = Math.hypot(bx, ny, nz) || 1
  return m.v(x, y, z + wrapZ(x), bx / l, ny / l, nz / l)
}

/**
 * The front: one moulded piece. Each outline (the outside, and each lens opening) becomes a wall whose
 * front and back edges are quarter-rounds of radius EDGE, and the flat faces between them are filled.
 */
function frontGeometry(T: Three) {
  const m = meshBuilder()
  const zf = DEPTH / 2
  const B = 8 // steps in each quarter-round
  const wall = (c: Loop, out: 1 | -1) => {
    const N = c.p.length
    const rings: number[][] = []
    for (let j = 0; j <= 2 * B + 1; j++) {
      const front = j <= B
      const th = front ? (j / B) * (Math.PI / 2) : Math.PI / 2 + ((j - B - 1) / B) * (Math.PI / 2)
      const inset = EDGE * (1 - Math.sin(th))
      const z = front ? zf - EDGE * (1 - Math.cos(th)) : -zf + EDGE * (1 + Math.cos(th))
      const ring: number[] = []
      for (let i = 0; i < N; i++) {
        // Out of the material: away from the frame's outline, into a lens opening.
        const nx = c.n[i][0] * out
        const ny = c.n[i][1] * out
        ring.push(bent(m, c.p[i][0] - nx * inset, c.p[i][1] - ny * inset, z, nx * Math.sin(th), ny * Math.sin(th), Math.cos(th)))
      }
      rings.push(ring)
    }
    for (let j = 0; j < rings.length - 1; j++)
      for (let i = 0; i < N; i++) m.quad(rings[j][i], rings[j][(i + 1) % N], rings[j + 1][i], rings[j + 1][(i + 1) % N])
    // The first and last rings lie in the flat faces (their normals point straight out of them).
    return { c, out, front: rings[0], back: rings[rings.length - 1] }
  }
  const walls = [wall(loopOf(frontOutline(), 0.045), 1), ...[-1, 1].map(side => wall(loopOf(lensOutline(side), 0.045), -1))]
  // The flat faces: the area between the walls' inner edges.
  const edge = (w: (typeof walls)[number]) => w.c.p.map((p, i) => new T.Vector2(p[0] - w.c.n[i][0] * w.out * EDGE, p[1] - w.c.n[i][1] * w.out * EDGE))
  const faces = T.ShapeUtils.triangulateShape(edge(walls[0]), walls.slice(1).map(edge))
  const frontIds = walls.flatMap(w => w.front)
  const backIds = walls.flatMap(w => w.back)
  for (const [a, b, c] of faces) {
    m.tri(frontIds[a], frontIds[b], frontIds[c])
    m.tri(backIds[a], backIds[b], backIds[c])
  }
  return m.geometry(T)
}

/** A lens: rings of points from its middle out to its edge (tucked under the rim), its surface gently domed. */
function lensGeometry(T: Three, side: number) {
  const m = meshBuilder()
  const c = loopOf(lensOutline(side), 0.09)
  const N = c.p.length
  let cx = 0
  let cy = 0
  for (const p of c.p) {
    cx += p[0] / N
    cy += p[1] / N
  }
  const vert = (x: number, y: number) => {
    const nx = (x - cx) * 0.08 + 2 * WRAP * x
    const ny = (y - cy) * 0.08
    const l = Math.hypot(nx, ny, 1)
    return m.v(x, y, wrapZ(x), nx / l, ny / l, 1 / l)
  }
  const centre = vert(cx, cy)
  const K = 10
  let prev: number[] = []
  for (let k = 1; k <= K; k++) {
    const f = k / K
    const ring = c.p.map((p, i) => vert(cx + (p[0] + c.n[i][0] * 0.07 - cx) * f, cy + (p[1] + c.n[i][1] * 0.07 - cy) * f))
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N
      if (k === 1) m.tri(centre, ring[i], ring[j])
      else m.quad(prev[i], prev[j], ring[i], ring[j])
    }
    prev = ring
  }
  return m.geometry(T)
}

function glassesModel(T: Three, anisotropy: number) {
  const g = new T.Group()
  g.name = 'glasses'

  // Glossy black all over (the temples a touch softer than the front), bright metal only at the hinges and the pads' arms.
  const frameMat = new T.MeshPhysicalMaterial({ color: 0x101212, roughness: 0.22, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05, specularIntensity: 0.85 })
  const templeMat = new T.MeshPhysicalMaterial({ color: 0x0f1111, roughness: 0.27, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.09, specularIntensity: 0.8 })
  // Lenses in two layers: a whisper of tint (normal blending), then the reflections alone, added on top
  // (a black base with additive blending leaves only the clear-coat and coating sheen). Clear glass on a
  // black page is mostly reflection, and this keeps it at full strength.
  const tintMat = new T.MeshBasicMaterial({ color: 0x0a1511, transparent: true, opacity: 0.14, depthWrite: false, side: T.DoubleSide })
  const shineMat = new T.MeshPhysicalMaterial({
    color: 0x000000,
    metalness: 0,
    roughness: 0.04,
    specularIntensity: 1,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    iridescence: 0.6, // the anti-reflective coating's green-violet sheen
    iridescenceIOR: 1.3,
    iridescenceThicknessRange: [180, 420],
    envMapIntensity: 1.1,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
  })

  g.add(named(new T.Mesh(frontGeometry(T), frameMat), 'front'))

  for (const side of [-1, 1]) {
    const geo = lensGeometry(T, side)
    const lens = new T.Group()
    lens.name = side < 0 ? 'lens-right' : 'lens-left'
    const tint = new T.Mesh(geo, tintMat)
    const shine = new T.Mesh(geo, shineMat)
    tint.renderOrder = 1
    shine.renderOrder = 3
    lens.add(tint, shine)
    g.add(lens)
  }

  // The display: its status line, lit green, high in the right lens toward the nose (where the photo's sits).
  const hudX = -2.95
  const hud = new T.Mesh(
    new T.PlaneGeometry(2.7, 0.675),
    new T.MeshBasicMaterial({ map: hudTexture(T, anisotropy), transparent: true, depthWrite: false, blending: T.AdditiveBlending, toneMapped: false }),
  )
  hud.position.set(hudX, 1.42, wrapZ(hudX) + 0.04)
  hud.rotation.y = wrapAngle(hudX)
  hud.renderOrder = 2
  g.add(named(hud, 'waveguide'))
  // The same line facing the wearer (sharing the material, so it dims with it): from behind it reads the
  // right way round instead of mirrored.
  const hudBack = new T.Mesh(hud.geometry, hud.material)
  hudBack.position.set(hudX, 1.42, wrapZ(hudX) - 0.04)
  hudBack.rotation.y = wrapAngle(hudX) + Math.PI
  hudBack.renderOrder = 2
  g.add(hudBack)

  // The waveguides: a faint rectangular window in the middle of each lens, where the display's light comes
  // out. On the real glasses it shows only as a slight sheen, so it is barely there.
  const gratingMat = new T.MeshBasicMaterial({ color: 0x070c09, transparent: true, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide, toneMapped: false })
  for (const side of [-1, 1]) {
    const x = side * 3.42
    const grating = new T.Mesh(roundedPlane(T, 1.85, 1.4, 0.07), gratingMat)
    grating.name = side < 0 ? 'grating-right' : 'grating-left'
    grating.position.set(x, -0.08, wrapZ(x) + 0.02)
    grating.rotation.y = wrapAngle(x)
    grating.renderOrder = 2
    g.add(grating)
  }

  // Temples: the endpiece carries back as a short housing (part of the front), then a hairline hinge seam,
  // then the long temple to the ear, itself in two pieces either side of the touch panel's seam.
  const hingeMat = new T.MeshStandardMaterial({ color: 0xc4c9c6, metalness: 1, roughness: 0.3 })
  for (const side of [-1, 1]) {
    const path = templeCurve(T, side)
    const housing = sweepBar(T, path, 0, HINGE_T, 8, templeSection, 0.17, 0.1, 0.035)
    const slab = sweepBar(T, path, HINGE_T + 0.004, SEAM_T, 70, templeSection, 0.17, 0.035, 0.028)
    const ear = sweepBar(T, path, SEAM_T + 0.0022, 1, 130, templeSection, 0.17, 0.028, 0.3)
    g.add(named(new T.Mesh(housing, frameMat), side < 0 ? 'hinge-right' : 'hinge-left'))
    const temple = new T.Group()
    temple.name = side < 0 ? 'temple-right' : 'temple-left'
    temple.add(new T.Mesh(slab, templeMat), new T.Mesh(ear, templeMat))
    g.add(temple)
    g.add(gripAnchor(T, path, side))
    // The hinge: two bright metal barrels on the inside of the seam.
    const at = path.getPointAt(HINGE_T)
    for (const dy of [-0.34, 0.34]) {
      const barrel = new T.Mesh(new T.CylinderGeometry(0.07, 0.07, 0.34, 28), hingeMat)
      barrel.position.set(at.x - side * (TEMPLE_W / 2 - 0.005), at.y + dy, at.z)
      g.add(barrel)
    }
  }

  // The display engine: a small ribbed metal block inside the right endpiece, seen through the lens.
  const engine = new T.Group()
  engine.name = 'engine'
  const engineX = -(HALF_W - TEMPLE_W - 0.2)
  const engineZ = wrapZ(HALF_W) - 1.0
  const block = new T.Mesh(new T.BoxGeometry(0.4, 0.5, 1.0), new T.MeshStandardMaterial({ color: 0xb9bebb, metalness: 1, roughness: 0.32 }))
  block.position.set(engineX, ARM_Y - 0.12, engineZ)
  engine.add(block)
  const ribMat = new T.MeshStandardMaterial({ color: 0x4a4f4c, metalness: 1, roughness: 0.5 })
  for (let i = 0; i < 5; i++) {
    const rib = new T.Mesh(new T.BoxGeometry(0.42, 0.52, 0.03), ribMat)
    rib.position.set(engineX, ARM_Y - 0.12, engineZ - 0.36 + i * 0.18)
    engine.add(rib)
  }
  g.add(engine)

  // Nose pads: clear silicone ovals, each with its dark mounting clip showing through, on a wire arm that
  // loops down and back from the rim beside the nose.
  const pads = new T.Group()
  pads.name = 'nose-pads'
  const padMat = new T.MeshPhysicalMaterial({ color: 0xeef3f1, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.04, transparent: true, opacity: 0.2, depthWrite: false, envMapIntensity: 2.4 })
  // The same shape seen from inside: its far wall, a little whiter, gives the pad a visible thickness.
  const padBackMat = new T.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.2, clearcoat: 1, transparent: true, opacity: 0.14, depthWrite: false, side: T.BackSide, envMapIntensity: 1.4 })
  const clipMat = new T.MeshStandardMaterial({ color: 0x1b1e1d, metalness: 0.9, roughness: 0.4 })
  const wireMat = new T.MeshStandardMaterial({ color: 0x3c4140, metalness: 1, roughness: 0.3 })
  const rimMat = new T.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.1, clearcoat: 1, transparent: true, opacity: 0.42, depthWrite: false, envMapIntensity: 2.2 })
  const padGeo = new T.SphereGeometry(1, 48, 32)
  for (const side of [-1, 1]) {
    const pad = new T.Group()
    pad.position.set(side * 1.02, -0.88, -1.0)
    pad.rotation.set(0.18, side * 0.72, side * -0.32)
    const shell = new T.Mesh(padGeo, padMat)
    const back = new T.Mesh(padGeo, padBackMat)
    // A teardrop: fuller below, flat in depth.
    for (const m of [shell, back]) m.scale.set(0.3, 0.55, 0.12)
    shell.renderOrder = 2
    back.renderOrder = 1
    // The clip moulded inside the pad: a small plate with a slot, and the box the wire sits in.
    const plate = new T.Mesh(new T.BoxGeometry(0.2, 0.36, 0.035), clipMat)
    plate.position.set(0, 0.02, 0)
    const box = new T.Mesh(new T.BoxGeometry(0.13, 0.17, 0.11), clipMat)
    box.position.set(0, 0.06, -0.07)
    const slot = new T.Mesh(new T.BoxGeometry(0.07, 0.2, 0.04), new T.MeshStandardMaterial({ color: 0x8b9290, metalness: 1, roughness: 0.3 }))
    slot.position.set(0, 0.0, 0.012)
    // The pad's thick edge, which is what catches the light on a clear pad.
    const rim = new T.Mesh(new T.TorusGeometry(1, 0.1, 12, 64), rimMat)
    rim.scale.set(0.28, 0.53, 0.5)
    rim.renderOrder = 2
    pad.add(back, plate, box, slot, rim, shell)
    // The wire: out of the rim, back, down in a loop and into the clip.
    const s2 = (v: number) => side * v
    const wire = new T.CatmullRomCurve3(
      [
        new T.Vector3(s2(0.6), 0.12, -0.18),
        new T.Vector3(s2(0.66), 0.14, -0.5),
        new T.Vector3(s2(0.8), -0.02, -0.82),
        new T.Vector3(s2(0.97), -0.3, -1.0),
        new T.Vector3(s2(1.08), -0.62, -1.12),
        new T.Vector3(s2(1.06), -0.8, -1.08),
      ],
      false,
      'centripetal',
    )
    pads.add(pad, new T.Mesh(new T.TubeGeometry(wire, 48, 0.032, 12, false), wireMat))
  }
  g.add(pads)

  // The camera, in the face of the wearer's left endpiece (+x), toward its top outer corner.
  g.add(cameraModule(T, HALF_W - 0.5, TOP - 0.56))

  // Printed on the outside of the temples, just behind the hinge: "Subtext" on the right, reading toward
  // the front, and the maker's own wordmark on the left, reading toward the ear (as on the real glasses).
  g.add(templeLabel(T, anisotropy, -1, 'Subtext', true, 5, 0.2))
  g.add(templeLabel(T, anisotropy, 1, 'Rokid', false, 6.2, 0.16))

  return g
}

function named<O extends import('three').Object3D>(o: O, name: string): O {
  o.name = name
  return o
}

/** A temple's centre line, from inside the endpiece straight back, then down behind the ear. */
function templeCurve(T: Three, side: number) {
  const x = (v: number) => side * v
  const cx = HALF_W - TEMPLE_W / 2 // the outer face flush with the endpiece's
  return new T.CatmullRomCurve3(
    [
      new T.Vector3(x(cx), ARM_Y, wrapZ(HALF_W) - 0.12),
      new T.Vector3(x(cx), ARM_Y, -4.2),
      new T.Vector3(x(cx + 0.02), ARM_Y, -8.6),
      new T.Vector3(x(cx), ARM_Y - 0.1, -11.0),
      new T.Vector3(x(cx - 0.06), ARM_Y - 0.85, -13.1),
      new T.Vector3(x(cx - 0.16), ARM_Y - 2.1, -14.5),
    ],
    false,
    'centripetal',
  )
}

/**
 * A temple's cross-section along it (0 hinge .. 1 tip): width (x), height (y), and how far its centre rises.
 * A tall slab for the first half (it holds the electronics), then the underside steps up to a slim ear
 * piece, which ends in a slightly fuller rounded tip. The top edge stays level throughout.
 */
function templeSection(t: number): [number, number, number] {
  const slim = smooth(0, STEP_T[0], t) // barely a taper along the slab
  const step = smooth(STEP_T[0], STEP_T[1], t)
  const tip = smooth(0.86, 0.985, t)
  const h = TEMPLE_H - 0.08 * slim - 0.7 * step + 0.1 * tip
  const w = TEMPLE_W - 0.04 * slim - 0.22 * step + 0.05 * tip
  return [w, h, (TEMPLE_H - h) / 2]
}

/**
 * Sweep a rounded-rectangle bar along part of a curve [t0, t1]: flat faces, corners of radius `corner`,
 * and each end closed by a face with its edge rounded by capStart / capEnd. Every normal is exact.
 */
function sweepBar(
  T: Three,
  curve: import('three').Curve<import('three').Vector3>,
  t0: number,
  t1: number,
  steps: number,
  section: (t: number) => [number, number, number],
  corner: number,
  capStart: number,
  capEnd: number,
) {
  type V3 = import('three').Vector3
  interface Ring {
    c: V3
    n: V3
    u: V3
    w: number
    h: number
    r: number
    /** How far round the end's rounded edge this ring is (0 on the bar itself, a quarter turn at the end face). */
    a: number
    dir: V3
  }
  const m = meshBuilder()
  const X = new T.Vector3(1, 0, 0)
  const K = 6 // steps round each corner
  const CAP = 6
  const station = (t: number): Ring => {
    const tg = curve.getTangentAt(t)
    const n = X.clone().addScaledVector(tg, -X.dot(tg)).normalize()
    const u = n.clone().cross(tg).normalize()
    const [w, h, dy] = section(t)
    return { c: curve.getPointAt(t).addScaledVector(u, dy), n, u, w, h, r: Math.min(corner, w / 2 - 0.01, h / 2 - 0.01), a: 0, dir: tg }
  }
  const cap = (s: Ring, dir: V3, rad0: number): Ring[] => {
    const rad = Math.min(rad0, s.w / 2 - 0.02, s.h / 2 - 0.02)
    const out: Ring[] = []
    for (let k = 1; k <= CAP; k++) {
      const a = (k / CAP) * (Math.PI / 2)
      const inset = rad * (1 - Math.cos(a))
      out.push({ c: s.c.clone().addScaledVector(dir, rad * Math.sin(a)), n: s.n, u: s.u, w: s.w - 2 * inset, h: s.h - 2 * inset, r: Math.max(s.r - inset, 0.004), a, dir })
    }
    return out
  }
  const bar: Ring[] = []
  for (let i = 0; i <= steps; i++) bar.push(station(t0 + ((t1 - t0) * i) / steps))
  const startDir = curve.getTangentAt(t0).negate()
  const endDir = curve.getTangentAt(t1)
  const all = [...cap(bar[0], startDir, capStart).reverse(), ...bar, ...cap(bar[bar.length - 1], endDir, capEnd)]
  const per = 4 * (K + 1)
  // Each ring's points, and at each the normal within the ring's own plane.
  const pts = all.map(r => {
    const ring: { p: V3; n: V3 }[] = []
    for (let q = 0; q < 4; q++) {
      const sx = q === 0 || q === 3 ? 1 : -1
      const sy = q < 2 ? 1 : -1
      for (let j = 0; j <= K; j++) {
        const ang = (q + j / K) * (Math.PI / 2)
        const px = sx * (r.w / 2 - r.r) + r.r * Math.cos(ang)
        const py = sy * (r.h / 2 - r.r) + r.r * Math.sin(ang)
        ring.push({
          p: r.c.clone().addScaledVector(r.n, px).addScaledVector(r.u, py),
          n: r.n.clone().multiplyScalar(Math.cos(ang)).addScaledVector(r.u, Math.sin(ang)),
        })
      }
    }
    return ring
  })
  const firstBar = CAP
  const lastBar = CAP + steps
  const along = new T.Vector3()
  const ids: number[][] = all.map((r, i) => {
    const onBar = i >= firstBar && i <= lastBar
    return pts[i].map(({ p, n }, j) => {
      const nn = n.clone()
      if (onBar) {
        // Where the section grows or shrinks along the bar (a taper, a step), the surface leans: tip the
        // normal by that slope, so the lean shades as a facet of its own instead of staying flat.
        along.copy(pts[Math.min(i + 1, lastBar)][j].p).sub(pts[Math.max(i - 1, firstBar)][j].p)
        const d = along.dot(r.dir)
        if (Math.abs(d) > 1e-9) nn.addScaledVector(r.dir, -n.dot(along) / d).normalize()
      } else {
        nn.multiplyScalar(Math.cos(r.a)).addScaledVector(r.dir, Math.sin(r.a))
      }
      return m.v(p.x, p.y, p.z, nn.x, nn.y, nn.z)
    })
  })
  for (let i = 0; i < ids.length - 1; i++) for (let j = 0; j < per; j++) m.quad(ids[i][j], ids[i][(j + 1) % per], ids[i + 1][j], ids[i + 1][(j + 1) % per])
  // The end faces: flat, facing along the bar.
  for (const [r, ring] of [
    [all[0], ids[0]],
    [all[all.length - 1], ids[ids.length - 1]],
  ] as [Ring, number[]][]) {
    const centre = m.v(r.c.x, r.c.y, r.c.z, r.dir.x, r.dir.y, r.dir.z)
    for (let j = 0; j < per; j++) m.tri(centre, ring[j], ring[(j + 1) % per])
  }
  return m.geometry(T)
}

/** An empty anchor on a temple for a hand to hold (see the note above glassesModel). */
function gripAnchor(T: Three, path: import('three').Curve<import('three').Vector3>, side: number) {
  const t = RIGHT_TEMPLE_GRIP_T
  const [w, , dy] = templeSection(t)
  const tg = path.getTangentAt(t) // toward the ear
  const out = new T.Vector3(side, 0, 0).addScaledVector(tg, -side * tg.x).normalize()
  // Right temple: +x toward the front. Left temple: mirrored, +x toward the ear. Both: +y up, +z out.
  const xAxis = side < 0 ? tg.clone().negate() : tg.clone()
  const yAxis = new T.Vector3().crossVectors(out, xAxis).normalize()
  const a = new T.Object3D()
  a.name = side < 0 ? 'grip-right' : 'grip-left'
  a.position.copy(path.getPointAt(t)).addScaledVector(yAxis, dy).addScaledVector(out, w / 2)
  a.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(xAxis, yAxis, out))
  return a
}

/** The camera: flush with the endpiece's face. A hairline ring, black glass, and a small coated lens deep in its middle. */
function cameraModule(T: Three, x: number, y: number) {
  const cam = new T.Group()
  cam.name = 'camera'
  cam.position.set(x, y, wrapZ(x) + DEPTH / 2)
  cam.rotation.y = wrapAngle(x)
  const disc = (r: number, mat: import('three').Material, z: number) => {
    const m = new T.Mesh(new T.CircleGeometry(r, 72), mat)
    m.position.z = z
    return m
  }
  const R = 0.3
  const ring = new T.MeshStandardMaterial({ color: 0x3b403f, metalness: 1, roughness: 0.4 })
  const glass = new T.MeshPhysicalMaterial({ color: 0x050607, roughness: 0.06, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.3 })
  const barrel = new T.MeshStandardMaterial({ color: 0x1c2022, metalness: 1, roughness: 0.42 })
  const lens = new T.MeshPhysicalMaterial({ color: 0x1a2430, roughness: 0.05, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.02, iridescence: 1, iridescenceIOR: 1.5, iridescenceThicknessRange: [240, 460], envMapIntensity: 1.6 })
  // The cover glass, very slightly domed so the light slides across it.
  const dome = new T.Mesh(new T.SphereGeometry(R - 0.035, 64, 20, 0, Math.PI * 2, 0, Math.PI / 2), glass)
  dome.rotation.x = Math.PI / 2
  dome.scale.set(1, 0.06, 1)
  dome.position.z = 0.004
  cam.add(disc(R, ring, 0.003), dome, disc(0.15, barrel, 0.022), disc(0.085, lens, 0.024))
  return cam
}

/** A flat rectangle with rounded corners, centred, facing +z. */
function roundedPlane(T: Three, w: number, h: number, r: number) {
  const sh = new T.Shape()
  const x = w / 2
  const y = h / 2
  sh.moveTo(-x + r, -y)
  sh.lineTo(x - r, -y)
  sh.quadraticCurveTo(x, -y, x, -y + r)
  sh.lineTo(x, y - r)
  sh.quadraticCurveTo(x, y, x - r, y)
  sh.lineTo(-x + r, y)
  sh.quadraticCurveTo(-x, y, -x, y - r)
  sh.lineTo(-x, -y + r)
  sh.quadraticCurveTo(-x, -y, -x + r, -y)
  return new T.ShapeGeometry(sh, 8)
}

/**
 * A word printed on the outside of a temple (side -1 the wearer's right, +1 the left), on the slab behind the
 * hinge, `t` along it. It reads the right way round from outside: toward the front on the right temple,
 * toward the ear on the left.
 */
function templeLabel(T: Three, anisotropy: number, side: number, text: string, dot: boolean, width: number, t: number) {
  const map = wordTexture(T, anisotropy, text, dot)
  const mat = new T.MeshStandardMaterial({
    map,
    transparent: true,
    roughness: 0.35,
    metalness: 0.7,
    emissive: 0xffffff,
    emissiveMap: map,
    emissiveIntensity: 0.22,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  })
  // Big enough to read on a phone (the word about a third as tall as the temple).
  const label = new T.Mesh(new T.PlaneGeometry(width, width / 8), mat)
  label.name = side < 0 ? 'label' : 'label-maker'
  const path = templeCurve(T, side)
  const [w, , dy] = templeSection(t)
  const tg = path.getTangentAt(t) // toward the ear
  const run = side < 0 ? tg.clone().negate() : tg.clone() // the way the text runs
  const out = new T.Vector3(side, 0, 0).addScaledVector(tg, -side * tg.x).normalize()
  const up = new T.Vector3().crossVectors(out, run).normalize()
  label.position.copy(path.getPointAt(t)).addScaledVector(up, dy + 0.04).addScaledVector(out, w / 2 + 0.006)
  label.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(run, up, out))
  return label
}

function wordTexture(T: Three, anisotropy: number, text: string, dot: boolean) {
  const c = document.createElement('canvas')
  c.width = 2048
  c.height = 256
  const ctx = c.getContext('2d')!
  ctx.font = '700 168px "Inter Variable", -apple-system, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const w = ctx.measureText(text).width
  const shift = dot ? 30 : 0
  ctx.fillStyle = '#c9cfcc'
  ctx.fillText(text, c.width / 2 + shift, c.height / 2 + 8)
  if (dot) {
    // The brand's green dot, before the word.
    ctx.fillStyle = '#4dff88'
    ctx.beginPath()
    ctx.arc(c.width / 2 + shift - w / 2 - 62, c.height / 2 + 4, 21, 0, Math.PI * 2)
    ctx.fill()
  }
  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = anisotropy
  return tex
}

/** The display's status line in the right lens: a link mark, a battery and "100%", lit green. */
function hudTexture(T: Three, anisotropy: number) {
  const c = document.createElement('canvas')
  c.width = 1024
  c.height = 256
  const ctx = c.getContext('2d')!
  const green = 'rgba(110,255,160,0.98)'
  ctx.shadowColor = 'rgba(77,255,136,0.9)'
  ctx.shadowBlur = 22
  ctx.strokeStyle = green
  ctx.fillStyle = green
  ctx.lineWidth = 13
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  // The link mark: a small crossed zigzag.
  ctx.beginPath()
  ctx.moveTo(150, 92)
  ctx.lineTo(214, 164)
  ctx.lineTo(182, 196)
  ctx.lineTo(182, 60)
  ctx.lineTo(214, 92)
  ctx.lineTo(150, 164)
  ctx.stroke()
  // The battery, full.
  ctx.beginPath()
  if (ctx.roundRect) ctx.roundRect(300, 78, 170, 100, 20)
  else ctx.rect(300, 78, 170, 100)
  ctx.stroke()
  ctx.beginPath()
  if (ctx.roundRect) ctx.roundRect(324, 102, 122, 52, 8)
  else ctx.rect(324, 102, 122, 52)
  ctx.fill()
  ctx.fillRect(482, 108, 12, 40)
  ctx.font = '600 124px "Inter Variable", -apple-system, system-ui, sans-serif'
  ctx.textBaseline = 'middle'
  ctx.fillText('100%', 540, 134)
  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = anisotropy
  return tex
}

// -- the hologram ---------------------------------------------------------------------
// What the glasses show, thrown out into the air in front of them like the display art in Rokid's photos: a
// row of outlined icons rising in an arc (the one in use larger, with a filled badge), a title, a line of
// small print and a clock, all in the display's green. One drawn texture on a plane that rides with the
// glasses, ahead of the lenses and above them, square to the way they face.

const HOLO = {
  size: [9.0, 5.0] as [number, number],
  /** In the turning group's space: well ahead of the front (which is at z = MODEL_CENTER_Z), a little above it. */
  at: [0, 5.0, 12.4] as [number, number, number],
  /** Leaning back a touch, toward the wearer. */
  turn: [-0.08, 0, 0] as [number, number, number],
  /** How far forward of the glasses' middle they turn about while the hologram is in use. */
  lead: 5.4,
}

function hologram(T: Three, anisotropy: number) {
  const mat = new T.MeshBasicMaterial({ map: holoTexture(T, anisotropy), transparent: true, depthWrite: false, blending: T.AdditiveBlending, toneMapped: false, side: T.DoubleSide })
  const mesh = new T.Mesh(new T.PlaneGeometry(...HOLO.size), mat)
  mesh.name = 'hologram'
  mesh.position.set(...HOLO.at)
  mesh.rotation.set(...HOLO.turn)
  mesh.renderOrder = 0
  return mesh
}

function holoTexture(T: Three, anisotropy: number) {
  const c = document.createElement('canvas')
  c.width = 1800
  c.height = 1000
  const ctx = c.getContext('2d')!
  const G = (a: number) => `rgba(96,255,146,${a})`
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.shadowColor = 'rgba(60,255,120,0.85)'
  ctx.shadowBlur = 26
  const stroke = (w: number, a: number, draw: () => void) => {
    ctx.lineWidth = w
    ctx.strokeStyle = G(a)
    ctx.beginPath()
    draw()
    ctx.stroke()
  }
  const line = (...p: number[]) => {
    ctx.moveTo(p[0], p[1])
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1])
  }
  const box = (x: number, y: number, w: number, h: number, r: number) => {
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r)
    else ctx.rect(x, y, w, h)
  }

  // The icons, climbing to the right. s is each one's half-size.
  // 1. A microphone: it listens.
  {
    const [x, y, s] = [250, 400, 62]
    stroke(8, 0.7, () => {
      box(x - 0.3 * s, y - 0.9 * s, 0.6 * s, 1.15 * s, 0.3 * s)
      ctx.moveTo(x - 0.62 * s, y - 0.05 * s)
      ctx.arc(x, y - 0.05 * s, 0.62 * s, Math.PI, 0, true)
      line(x, y + 0.57 * s, x, y + 0.95 * s)
      line(x - 0.34 * s, y + 0.95 * s, x + 0.34 * s, y + 0.95 * s)
    })
  }
  // 2. A stopwatch: it keeps your time.
  {
    const [x, y, s] = [500, 320, 78]
    stroke(8, 0.75, () => {
      ctx.moveTo(x + 0.72 * s, y + 0.12 * s)
      ctx.arc(x, y + 0.12 * s, 0.72 * s, 0, Math.PI * 2)
      line(x - 0.2 * s, y - 0.9 * s, x + 0.2 * s, y - 0.9 * s)
      line(x, y - 0.9 * s, x, y - 0.6 * s)
      line(x, y + 0.12 * s, x + 0.3 * s, y - 0.22 * s)
      line(x + 0.62 * s, y - 0.62 * s, x + 0.76 * s, y - 0.76 * s)
    })
  }
  // 3. A slide on its stand, the one in use: larger, brighter, with a filled badge on its corner.
  {
    const [x, y, s] = [830, 260, 128]
    stroke(11, 1, () => {
      box(x - 0.95 * s, y - 0.62 * s, 1.9 * s, 1.2 * s, 0.1 * s)
      line(x, y + 0.58 * s, x, y + 0.88 * s)
      line(x - 0.42 * s, y + 0.88 * s, x + 0.42 * s, y + 0.88 * s)
      line(x - 0.62 * s, y - 0.25 * s, x + 0.1 * s, y - 0.25 * s)
      line(x - 0.62 * s, y + 0.05 * s, x + 0.45 * s, y + 0.05 * s)
      line(x - 0.62 * s, y + 0.33 * s, x - 0.1 * s, y + 0.33 * s)
    })
    ctx.fillStyle = G(1)
    ctx.beginPath()
    box(x + 0.5 * s, y - 1.12 * s, 0.72 * s, 0.72 * s, 0.14 * s)
    ctx.fill()
    // The badge's mark, cut out of it: a "next" arrowhead.
    ctx.save()
    ctx.shadowBlur = 0
    ctx.globalCompositeOperation = 'destination-out'
    ctx.lineWidth = 13
    ctx.beginPath()
    line(x + 0.74 * s, y - 0.95 * s, x + 0.98 * s, y - 0.76 * s, x + 0.74 * s, y - 0.57 * s)
    ctx.stroke()
    ctx.restore()
  }
  // 4. A speech bubble with a question mark: a judge asks.
  {
    const [x, y, s] = [1170, 270, 92]
    stroke(8, 0.75, () => {
      box(x - 0.85 * s, y - 0.75 * s, 1.7 * s, 1.25 * s, 0.26 * s)
      line(x - 0.3 * s, y + 0.5 * s, x - 0.5 * s, y + 0.95 * s, x + 0.12 * s, y + 0.5 * s)
    })
    ctx.fillStyle = G(0.8)
    ctx.font = `600 ${Math.round(0.95 * s)}px "Inter Variable", -apple-system, system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('?', x, y - 0.1 * s)
  }
  // 5. A ticked circle: a number checked.
  {
    const [x, y, s] = [1470, 215, 86]
    stroke(8, 0.7, () => {
      ctx.moveTo(x + 0.78 * s, y)
      ctx.arc(x, y, 0.78 * s, 0, Math.PI * 2)
      line(x - 0.36 * s, y + 0.02 * s, x - 0.08 * s, y + 0.3 * s, x + 0.4 * s, y - 0.28 * s)
    })
  }

  // The title, the small print, the page dots and a clock.
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = G(1)
  ctx.font = '600 104px "Inter Variable", -apple-system, system-ui, sans-serif'
  ctx.fillText('Next point', 470, 600)
  ctx.shadowBlur = 14
  ctx.fillStyle = G(0.5)
  ctx.font = '500 46px "Inter Variable", -apple-system, system-ui, sans-serif'
  ctx.fillText('Pause, and your next line appears on the lens', 250, 700)
  ctx.fillStyle = G(0.45)
  for (const x of [610, 680]) {
    ctx.beginPath()
    ctx.arc(x, 800, 9, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.shadowBlur = 22
  ctx.fillStyle = G(1)
  ctx.beginPath()
  box(735, 765, 70, 70, 20)
  ctx.fill()
  ctx.save()
  ctx.shadowBlur = 0
  ctx.globalCompositeOperation = 'destination-out'
  for (const [dx, dy] of [[-13, -13], [13, -13], [-13, 13], [13, 13]]) {
    ctx.beginPath()
    ctx.arc(770 + dx, 800 + dy, 8.5, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
  ctx.fillStyle = G(0.75)
  ctx.font = '600 56px "Inter Variable", -apple-system, system-ui, sans-serif'
  ctx.fillText('2:41', 110, 930)

  // Fade the sheet out toward its edges, so the plane has no visible border.
  ctx.save()
  ctx.shadowBlur = 0
  ctx.globalCompositeOperation = 'destination-in'
  const fade = ctx.createRadialGradient(900, 500, 380, 900, 500, 1000)
  fade.addColorStop(0, 'rgba(0,0,0,1)')
  fade.addColorStop(1, 'rgba(0,0,0,0.55)')
  ctx.fillStyle = fade
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.restore()

  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = anisotropy
  return tex
}

// -- the laptop (scene 'laptop') -------------------------------------------------
// A thin space-grey laptop, built in code like the glasses: an aluminium base with a keyboard and trackpad
// (one drawn texture), a dark hinge, and a lid open about 108 degrees whose black glass carries a screen
// drawn into a CanvasTexture: the Connect QR, or "Not connected". It stands still behind the glasses (they
// stay the hero: the laptop sits further back, smaller and darker). Units are centimetres, like the glasses.

interface Laptop {
  group: import('three').Group
  /** Show it with this screen, or hide it (null). */
  show(screen: LaptopScreen | null): void
  dispose(): void
}

/**
 * The laptop scene's layout: where the laptop stands (its hinge, in world space; the glasses' pivot is the
 * origin), how it's turned, and the camera's framing (look-at point, the width and height it fits, and how
 * far above the look point the camera sits, as a fraction of its distance).
 */
const LAPTOP = {
  at: [2.0, -7.6, -44] as [number, number, number],
  yaw: -0.14,
  scale: 1,
  open: 0.31, // the lid leans back this far past upright (radians): open about 108 degrees
  look: [0.6, 3.0, -8] as [number, number, number],
  width: 31,
  height: 29,
  rise: 0.2,
}
const BASE = { w: 30.4, d: 21.4, t: 0.62, r: 1.1 }
const LID = { h: 20.6, t: 0.42 }
const SCREEN = { w: 28.4, h: 18.0, y: 10.55 } // the lit area, its centre y up the lid
const SCREEN_PX = { w: 2048, h: Math.round((2048 * 18.0) / 28.4) }

function laptopFor(e: Engine): Laptop {
  if (!e.laptop) {
    e.laptop = buildLaptop(e.T, e.anisotropy)
    e.scene.add(e.laptop.group)
  }
  return e.laptop
}

/** The glasses in front of the laptop: held by the hand and bobbing (pose 'held'), or floating with a slow sway. */
function laptopPose(e: Engine, pose: 'spin' | 'held', aspect: number, now: number | null) {
  const ph = now === null ? 0 : (now / BOB_MS) * Math.PI * 2
  e.pivot.position.set(0, Math.sin(ph) * BOB_AMP, 0)
  if (pose === 'held') {
    e.pivot.rotation.set(HELD.pitch + 0.018 * Math.sin(ph - 0.6), HELD.yaw + 0.02 * Math.sin(ph * 0.5), HELD.roll + 0.03 * Math.sin(ph + 1.1))
    if (e.hand.rig) e.hand.rig.visible = true
  } else {
    // No hand: a three-quarter view that drifts a little either way instead of turning right round.
    e.pivot.rotation.set(0.06 + 0.02 * Math.sin(ph - 0.6), STILL_ANGLE + 0.2 * Math.sin(ph * 0.5), 0.02 * Math.sin(ph + 1.1))
    if (e.hand.rig) e.hand.rig.visible = false
  }
  const cam = e.camera
  const half = Math.tan((cam.fov * Math.PI) / 360)
  const dist = Math.max(LAPTOP.width / 2 / (half * aspect), LAPTOP.height / 2 / half)
  cam.aspect = aspect
  cam.position.set(LAPTOP.look[0], LAPTOP.look[1] + dist * LAPTOP.rise, LAPTOP.look[2] + dist)
  cam.lookAt(...LAPTOP.look)
  cam.updateProjectionMatrix()
}

function buildLaptop(T: Three, anisotropy: number): Laptop {
  const group = new T.Group()
  group.name = 'laptop'
  group.position.set(...LAPTOP.at)
  group.rotation.y = LAPTOP.yaw
  group.scale.setScalar(LAPTOP.scale)
  group.visible = false

  // Bead-blasted space grey: metal, fairly rough, so the studio's softboxes show as soft sheens on its edges.
  const alu = new T.MeshPhysicalMaterial({ color: 0x434149, metalness: 1, roughness: 0.46, clearcoat: 0.2, clearcoatRoughness: 0.45, envMapIntensity: 0.7 })
  const dark = new T.MeshStandardMaterial({ color: 0x141618, metalness: 0.8, roughness: 0.45 })

  // The base: a rounded slab, its top face at y = 0, running from the hinge (z = 0) toward the viewer (+z).
  // A rounded slab in the x/y plane, t thick: its face at z = 0, the rest behind it (-z).
  const slab = (w: number, d: number, t: number, r: number, bevel: number) => {
    const s = new T.Shape()
    roundRect(s, -w / 2, 0, w, d, r)
    const g = new T.ExtrudeGeometry(s, { depth: t, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 5, curveSegments: 18 })
    g.deleteAttribute('uv')
    g.computeBoundingBox()
    g.translate(0, 0, -g.boundingBox!.max.z) // the face we want on top / in front at 0
    return g
  }
  const baseGeo = slab(BASE.w, BASE.d, BASE.t, BASE.r, 0.14)
  baseGeo.rotateX(-Math.PI / 2) // its face up (at y = 0), the slab below; the shape runs back from z = 0 to -d
  baseGeo.translate(0, 0, BASE.d) // ...moved to run from the hinge (z = 0) toward the viewer (+z)
  const base = new T.Mesh(baseGeo, alu)
  base.name = 'laptop-base'
  group.add(base)

  // Keyboard and trackpad, drawn, laid on the deck.
  const deck = new T.Mesh(
    new T.PlaneGeometry(BASE.w - 1.2, BASE.d - 0.8),
    new T.MeshStandardMaterial({ map: deckTexture(T, anisotropy), transparent: true, roughness: 0.75, metalness: 0, envMapIntensity: 0.12, polygonOffset: true, polygonOffsetFactor: -2 }),
  )
  deck.rotation.x = -Math.PI / 2
  deck.position.set(0, 0.004, BASE.d / 2 + 0.2)
  group.add(deck)

  // The hinge: a dark bar across the back of the deck.
  const hinge = new T.Mesh(new T.CylinderGeometry(0.42, 0.42, BASE.w - 5.6, 32), dark)
  hinge.rotation.z = Math.PI / 2
  hinge.position.set(0, 0.12, 0.62)
  group.add(hinge)

  // The lid: hinged at the back of the deck, leaning back; its inside (the screen side) faces +z.
  const lid = new T.Group()
  lid.name = 'laptop-lid'
  lid.position.set(0, 0.3, 0.62)
  lid.rotation.x = -LAPTOP.open
  const shell = slab(BASE.w, LID.h, LID.t, BASE.r, 0.1)
  lid.add(new T.Mesh(shell, alu))
  // Black glass over the whole inside, then the lit screen, then the glass's reflections on top.
  const glassShape = new T.Shape()
  roundRect(glassShape, -(BASE.w - 0.5) / 2, 0.25, BASE.w - 0.5, LID.h - 0.5, BASE.r - 0.25)
  const glassGeo = new T.ShapeGeometry(glassShape, 18)
  const glass = new T.Mesh(glassGeo, new T.MeshPhysicalMaterial({ color: 0x020303, roughness: 0.25, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05 }))
  glass.position.z = 0.012
  lid.add(glass)
  const textures: Partial<Record<LaptopScreen, import('three').Texture>> = {}
  const screenMat = new T.MeshBasicMaterial({ toneMapped: false })
  const screen = new T.Mesh(new T.PlaneGeometry(SCREEN.w, SCREEN.h), screenMat)
  screen.name = 'laptop-screen'
  screen.position.set(0, SCREEN.y, 0.024)
  lid.add(screen)
  const shine = new T.Mesh(
    glassGeo,
    new T.MeshPhysicalMaterial({ color: 0x000000, roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 0.55, transparent: true, blending: T.AdditiveBlending, depthWrite: false }),
  )
  shine.position.z = 0.036
  shine.renderOrder = 2
  lid.add(shine)
  group.add(lid)
  // The screen's light on the back of the glasses (green while it shows the QR): it sits just behind them,
  // well in front of the laptop, so it lights the glasses and not the deck.
  const spill = new T.PointLight(0x7dffb0, 0, 26, 1.5)
  spill.position.set(-3, 9.5, 30)
  group.add(spill)

  return {
    group,
    show(which) {
      group.visible = !!which
      if (!which) return
      const map = (textures[which] ??= screenTexture(T, anisotropy, which))
      if (screenMat.map !== map) {
        screenMat.map = map
        screenMat.needsUpdate = true
      }
      // The error screens are dim ones; the QR screen glows a little onto the glasses.
      const dim = which !== 'connect'
      screenMat.color.setScalar(dim ? 0.62 : 0.86)
      spill.color.set(dim ? 0xf3c969 : 0x7dffb0)
      spill.intensity = dim ? 2 : 7
    },
    dispose() {
      // The scene's traverse disposes what's on screen; the screen not shown is only here.
      for (const t of Object.values(textures)) t?.dispose()
    },
  }
}

/** A rounded rectangle path from (x, y), w by h, corner radius r. */
function roundRect(p: import('three').Path, x: number, y: number, w: number, h: number, r: number) {
  p.moveTo(x + r, y)
  p.lineTo(x + w - r, y)
  p.quadraticCurveTo(x + w, y, x + w, y + r)
  p.lineTo(x + w, y + h - r)
  p.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  p.lineTo(x + r, y + h)
  p.quadraticCurveTo(x, y + h, x, y + h - r)
  p.lineTo(x, y + r)
  p.quadraticCurveTo(x, y, x + r, y)
}

/** The deck: black keys in their rows (the top of the texture is the hinge side) and a trackpad in front. */
function deckTexture(T: Three, anisotropy: number) {
  const c = document.createElement('canvas')
  c.width = 2048
  c.height = Math.round((2048 * (BASE.d - 0.8)) / (BASE.w - 1.2))
  const ctx = c.getContext('2d')!
  const px = c.width / (BASE.w - 1.2) // pixels per cm
  const box = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath()
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r)
    else ctx.rect(x, y, w, h)
  }
  // Keys: a function row, four rows, and the space row, inside a slightly darker well.
  const kx0 = 2.6 * px
  const kw = c.width - 2 * kx0
  const ky0 = 1.3 * px
  const unit = kw / 14.5
  const gap = unit * 0.11
  ctx.fillStyle = 'rgba(10,11,12,0.35)'
  box(kx0 - gap * 2, ky0 - gap * 2, kw + gap * 4, unit * 5.62 + gap * 4, unit * 0.2)
  ctx.fill()
  ctx.fillStyle = '#050606'
  const rows: number[][] = [
    Array(14).fill(14.5 / 14),
    [1, ...Array(12).fill(1), 1.5],
    [1.5, ...Array(12).fill(1), 1],
    [1.8, ...Array(11).fill(1), 1.7],
    [2.3, ...Array(10).fill(1), 2.2],
    [1, 1, 1, 1.25, 5.25, 1.25, 1, 1, 2],
  ]
  let y = ky0
  rows.forEach((row, i) => {
    const h = i === 0 ? unit * 0.55 : unit
    const scale = 14.5 / row.reduce((a, b) => a + b, 0)
    let x = kx0
    for (const k of row) {
      const w = k * scale * unit
      box(x + gap / 2, y + gap / 2, w - gap, h - gap, unit * 0.12)
      ctx.fill()
      x += w
    }
    y += h
  })
  // The trackpad: a wide, barely darker glass rectangle with a fine edge.
  const tw = 12.8 * px
  const th = 7.6 * px
  const tx = (c.width - tw) / 2
  const ty = c.height - th - 0.9 * px
  ctx.fillStyle = 'rgba(0,0,0,0.22)'
  box(tx, ty, tw, th, 0.5 * px)
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.10)'
  ctx.lineWidth = 3
  ctx.stroke()
  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = anisotropy
  return tex
}

/** The laptop's screen, drawn: the Subtext setup page with its QR ('connect'), a dim "Not connected" ('offline'),
 * or the QR dimmed and crossed out in amber, "Link expired" ('expired'). */
function screenTexture(T: Three, anisotropy: number, which: LaptopScreen) {
  const c = document.createElement('canvas')
  const W = (c.width = SCREEN_PX.w)
  const H = (c.height = SCREEN_PX.h)
  const ctx = c.getContext('2d')!
  const font = (weight: number, size: number) => `${weight} ${size}px "Inter Variable", -apple-system, system-ui, sans-serif`
  const box = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath()
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r)
    else ctx.rect(x, y, w, h)
  }
  const offline = which !== 'connect' // the dim, amber look of both error screens
  ctx.fillStyle = offline ? '#030404' : '#040706'
  ctx.fillRect(0, 0, W, H)
  // A soft glow behind the middle (green; a faint warm one when offline), and the lens's dot grid.
  const g = ctx.createRadialGradient(W / 2, H * 0.5, 0, W / 2, H * 0.5, H * 0.75)
  g.addColorStop(0, offline ? 'rgba(243,201,105,0.05)' : 'rgba(77,255,136,0.13)')
  g.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, W, H)
  ctx.fillStyle = offline ? 'rgba(255,255,255,0.025)' : 'rgba(77,255,136,0.05)'
  for (let y = 36; y < H; y += 48) for (let x = 36; x < W; x += 48) ctx.fillRect(x - 2, y - 2, 4, 4)

  // The app's corner: the green dot and "Subtext".
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = offline ? '#4a514c' : '#4dff88'
  ctx.beginPath()
  ctx.arc(118, 118, 15, 0, Math.PI * 2)
  ctx.fill()
  ctx.font = font(600, 64)
  ctx.fillStyle = offline ? '#6b736d' : '#e9efeb'
  ctx.fillText('Subtext', 150, 122)

  ctx.textAlign = 'center'
  // The QR on a tile (decorative: a QR-like pattern, not a real code): light, or dimmed for an expired link.
  const qr = (tile: number, ty: number, dim: boolean) => {
    const n = 29
    const tx = (W - tile) / 2
    ctx.fillStyle = dim ? '#3a403d' : '#c8d2cd'
    box(tx, ty, tile, tile, tile * 0.073)
    ctx.fill()
    const q = 2.4 // quiet zone, in modules
    const m = tile / (n + 2 * q)
    ctx.fillStyle = dim ? '#101413' : '#07100b'
    const grid = qrPattern(n)
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (grid[r][k]) ctx.fillRect(Math.round(tx + (q + k) * m), Math.round(ty + (q + r) * m), Math.ceil(m), Math.ceil(m))
  }
  if (which === 'connect') {
    const tile = 600
    const ty = H * 0.42 - tile / 2
    qr(tile, ty, false)
    ctx.font = font(600, 74)
    ctx.fillStyle = '#4dff88'
    ctx.fillText('Scan with your phone', W / 2, ty + tile + 118)
  } else if (which === 'expired') {
    // The setup QR, dimmed, with a bold amber X across it: the link no longer works (not a network problem).
    const tile = 520
    const cx = W / 2
    const ty = H * 0.44 - tile / 2
    const cy = ty + tile / 2
    qr(tile, ty, true)
    ctx.lineCap = 'round'
    const cross = (w: number, style: string) => {
      ctx.strokeStyle = style
      ctx.lineWidth = w
      const r = tile * 0.36
      ctx.beginPath()
      ctx.moveTo(cx - r, cy - r)
      ctx.lineTo(cx + r, cy + r)
      ctx.moveTo(cx + r, cy - r)
      ctx.lineTo(cx - r, cy + r)
      ctx.stroke()
    }
    cross(96, '#030404') // a gap either side of the strokes, so the X reads over the pattern
    cross(44, 'rgba(243,201,105,0.9)')
    ctx.font = font(600, 78)
    ctx.fillStyle = '#f3c969'
    ctx.fillText('Link expired', W / 2, ty + tile + 120)
  } else {
    // A Wi-Fi mark with a slash through it.
    const cx = W / 2
    const cy = H * 0.47
    ctx.lineCap = 'round'
    ctx.strokeStyle = 'rgba(243,201,105,0.82)'
    ctx.lineWidth = 34
    for (const r of [250, 165, 82]) {
      ctx.beginPath()
      ctx.arc(cx, cy + 40, r, Math.PI * 1.25, Math.PI * 1.75)
      ctx.stroke()
    }
    ctx.fillStyle = 'rgba(243,201,105,0.82)'
    ctx.beginPath()
    ctx.arc(cx, cy + 40, 22, 0, Math.PI * 2)
    ctx.fill()
    const slash = (w: number, style: string) => {
      ctx.strokeStyle = style
      ctx.lineWidth = w
      ctx.beginPath()
      ctx.moveTo(cx - 205, cy - 205)
      ctx.lineTo(cx + 175, cy + 175)
      ctx.stroke()
    }
    slash(78, '#030404') // a gap either side of the slash
    slash(34, 'rgba(243,201,105,0.82)')
    ctx.font = font(600, 78)
    ctx.fillStyle = '#f3c969'
    ctx.fillText('Not connected', W / 2, cy + 250)
  }
  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = anisotropy
  return tex
}

/** A QR-like n x n pattern: the three finder squares, the timing lines, an alignment square, and seeded noise. */
function qrPattern(n: number): boolean[][] {
  let seed = 0x5b7e3c1d
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const g = Array.from({ length: n }, () => Array<boolean>(n).fill(false))
  const fixed = Array.from({ length: n }, () => Array<boolean>(n).fill(false))
  const square = (r0: number, c0: number, size: number) => {
    for (let r = -1; r <= size; r++)
      for (let c = -1; c <= size; c++) {
        const rr = r0 + r
        const cc = c0 + c
        if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue
        fixed[rr][cc] = true
        const ring = Math.max(Math.abs(r - (size - 1) / 2), Math.abs(c - (size - 1) / 2))
        g[rr][cc] = r >= 0 && c >= 0 && r < size && c < size && (size === 7 ? ring !== 2 : ring !== 1)
      }
  }
  square(0, 0, 7)
  square(0, n - 7, 7)
  square(n - 7, 0, 7)
  square(n - 9, n - 9, 5)
  for (let i = 8; i < n - 8; i++) {
    g[6][i] = g[i][6] = i % 2 === 0
    fixed[6][i] = fixed[i][6] = true
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!fixed[r][c]) g[r][c] = rand() < 0.48
  return g
}

// -- the wordmark (backdrop 'wordmark') -------------------------------------------

let wordmarkIds = 0
let fontAdded = false

/**
 * "Subtext" in Unbounded 700, wide across the hero, a muted green that reads clearly on black (about 1.6-2:1) yet stays behind the glasses (a gradient fill and a hairline edge;
 * the edge is painted under the fill so the font's overlapping contours don't show through).
 */
function wordmarkSvg(): SVGElement {
  if (!fontAdded && typeof document !== 'undefined') {
    fontAdded = true
    const style = document.createElement('style')
    style.id = 'ph-hero-font'
    style.textContent = `@font-face { font-family: 'Subtext Display'; font-style: normal; font-weight: 700; font-display: block; src: url(${unbounded700}) format('woff2'); }`
    document.head.appendChild(style)
  }
  const NS = 'http://www.w3.org/2000/svg'
  const id = `ui-hero-wm-${++wordmarkIds}`
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('class', 'ui-hero-wordmark')
  svg.setAttribute('viewBox', '0 0 1000 230')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = `
    <defs>
      <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#2c4e39"/>
        <stop offset="0.6" stop-color="#21402d"/>
        <stop offset="1" stop-color="#132419"/>
      </linearGradient>
      <linearGradient id="${id}-edge" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#4dff88" stop-opacity="0.38"/>
        <stop offset="1" stop-color="#4dff88" stop-opacity="0.06"/>
      </linearGradient>
    </defs>
    <text x="500" y="168" text-anchor="middle" textLength="980" lengthAdjust="spacing" fill="url(#${id})" stroke="url(#${id}-edge)" stroke-width="3.2" paint-order="stroke"
      font-family="'Subtext Display', 'Inter Variable', system-ui, sans-serif" font-weight="700" font-size="196">Subtext</text>`
  // Shown once the face is in (no flash of a fallback font at this size).
  const show = () => svg.classList.add('ui-hero-wordmark--in')
  try {
    void document.fonts.load('700 196px "Subtext Display"').then(show, show)
  } catch {
    show()
  }
  return svg
}

// -- the hand (the 'held' pose) --------------------------------------------------
// The W3C Immersive Web generic left hand: a smooth skinned mesh with the WebXR joints (wrist, thumb-metacarpal,
// index-finger-phalanx-proximal, ...). Its joints are all direct children of the armature, each posed in
// armature space, so the fingers are curled here by rotating every joint past a knuckle about that knuckle
// (forward kinematics by hand). WebXR joint axes: -z runs along the bone toward the tip, +y out of the back
// of the hand, so flexing a finger is a negative turn about the joint's own x.
//
// The model's fingers are long and even, like a mannequin's: they're shortened a little and thickened, given
// nails, and the skin is flushed at the fingertips and knuckles with faint creases at the joints.
//
// The grip: a pinch on the right temple behind the hinge, the thumb pad under the temple and the index pad
// on top, the middle finger resting beside the index, the ring and little fingers curled in toward the palm.
// The thumb and index angles were solved offline so the two pads face each other one temple-height apart
// (on the shortened fingers).

/** The held pose's view: the glasses' turn, tilt and roll, and the camera's framing (model units). */
const HELD = {
  yaw: 0.56,
  pitch: 0.08,
  roll: -0.05,
  look: [0.2, -1.0, 0] as [number, number, number],
  width: 24.5,
  height: 11,
}
/** Where the wrist comes from, in the grip anchor's frame (+x toward the front of the glasses, +y up, +z out). */
const WRIST_FROM: [number, number, number] = [-0.45, -0.3, 1]
/** Finger flexion at the knuckle, middle and end joints (radians; negative curls toward the palm). */
const CURL: Record<string, [number, number, number]> = {
  index: [-0.414, -1.176, -1.045],
  middle: [-1.05, -1.55, -0.9],
  ring: [-1.25, -1.75, -0.95],
  pinky: [-1.4, -1.8, -0.95],
}
/** The thumb: its base turned about y, x and z (opposition), then the two outer joints flexed. */
const THUMB = { base: [0.337, -0.566, 0.805] as [number, number, number], joints: [0.007, 0.246] }
/** Finger segments past the knuckle are this long (thumb: THUMB_LEN) and this much thicker, than the model's. */
const FINGER_LEN = 0.9
const THUMB_LEN = 0.95
const FINGER_THICK = 1.06
/** The palm's metacarpals scaled across (x) and through, back to palm (y). */
const PALM_SLIM: [number, number] = [0.94, 0.9]
/** How far the pad surface sits below a fingertip's bone (metres, the hand model's units). */
const PAD_DEPTH = 0.0068 * FINGER_THICK

let handBytes: Promise<ArrayBuffer> | null = null

async function buildHand(T: Three): Promise<import('three').Object3D> {
  handBytes ??= fetch(handGlbUrl).then(r => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`hand ${r.status}`))))
  const [{ GLTFLoader }, bytes] = await Promise.all([import('three/examples/jsm/loaders/GLTFLoader.js'), handBytes.catch(err => ((handBytes = null), Promise.reject(err)))])
  const gltf = await new GLTFLoader().parseAsync(bytes.slice(0), '')
  const root = gltf.scene
  const bones = new Map<string, import('three').Object3D>()
  let mesh: import('three').SkinnedMesh | null = null
  root.traverse(o => {
    if ((o as import('three').Bone).isBone) bones.set(o.name, o)
    if ((o as import('three').SkinnedMesh).isSkinnedMesh) mesh = o as import('three').SkinnedMesh
  })
  const skin = mesh as import('three').SkinnedMesh | null
  if (!skin) throw new Error('no hand mesh')
  const bone = (n: string) => {
    const b = bones.get(n)
    if (!b) throw new Error(`no joint ${n}`)
    return b
  }
  const FINGERS = ['index', 'middle', 'ring', 'pinky']
  const chainOf = (f: string) => (f === 'thumb' ? ['thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip'] : ['metacarpal', 'phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'].map(j => `${f}-finger-${j}`))

  // Proportions: pull each joint past the knuckle in along its segment, and scale those bones to match
  // (shorter along the bone, a little thicker across), so the skin they carry follows.
  for (const f of [...FINGERS, 'thumb']) {
    const chain = chainOf(f)
    const len = f === 'thumb' ? THUMB_LEN : FINGER_LEN
    const rest = chain.map(n => bone(n).position.clone())
    for (let i = 2; i < chain.length; i++) bone(chain[i]).position.copy(bone(chain[i - 1]).position).add(rest[i].clone().sub(rest[i - 1]).multiplyScalar(len))
    for (let i = 1; i < chain.length; i++) bone(chain[i]).scale.set(FINGER_THICK, FINGER_THICK, len)
  }
  // The back of the model's hand is a little puffy: slim the palm (its metacarpals) across and through.
  for (const f of FINGERS) bone(`${f}-finger-metacarpal`).scale.set(PALM_SLIM[0], PALM_SLIM[1], 1)

  // Curl: turn joint k of a chain (and everything past it) about one of joint k's own axes.
  const X = new T.Vector3(1, 0, 0)
  const turn = (chain: string[], k: number, axis: import('three').Vector3, angle: number) => {
    const at = bone(chain[k])
    const pivot = at.position.clone()
    const q = new T.Quaternion().setFromAxisAngle(axis.clone().applyQuaternion(at.quaternion).normalize(), angle)
    for (let i = k; i < chain.length; i++) {
      const b = bone(chain[i])
      if (i > k) b.position.sub(pivot).applyQuaternion(q).add(pivot)
      b.quaternion.premultiply(q)
    }
  }
  for (const [f, angles] of Object.entries(CURL)) angles.forEach((a, i) => turn(chainOf(f), i + 1, X, a))
  const thumb = chainOf('thumb')
  turn(thumb, 0, new T.Vector3(0, 1, 0), THUMB.base[0])
  turn(thumb, 0, X, THUMB.base[1])
  turn(thumb, 0, new T.Vector3(0, 0, 1), THUMB.base[2])
  THUMB.joints.forEach((a, i) => turn(thumb, i + 1, X, a))

  // Skin: warm, soft, a sheen at grazing angles (the fine hairs and oils on real skin), a faint wet clearcoat,
  // and a warm glow in the shadows (light scattering under the skin), so it reads as a hand, not plastic.
  const skinMat = new T.MeshPhysicalMaterial({
    color: 0xb98468,
    vertexColors: true,
    roughness: 0.5,
    metalness: 0,
    specularIntensity: 0.5,
    specularColor: new T.Color(0xffe6dc),
    sheen: 0.55,
    sheenColor: new T.Color(0xff9f86),
    sheenRoughness: 0.4,
    clearcoat: 0.18,
    clearcoatRoughness: 0.42,
    emissive: new T.Color(0x3a0d06),
    emissiveIntensity: 0.32,
    envMapIntensity: 0.6,
  })
  skinDetail(skinMat)
  skin.material = skinMat
  const rough = skin.geometry
  skin.geometry = smoothHand(T, rough)
  rough.dispose()
  skinTone(T, skin)
  addNails(T, skin, [...FINGERS.map(f => `${f}-finger-phalanx-distal`), 'thumb-phalanx-distal'])
  skin.frustumCulled = false // the posed hand is outside the mesh's rest bounds
  skin.renderOrder = 0

  // The model is in metres; the glasses are in centimetres.
  root.scale.setScalar(100)
  const pad = (end: string, tip: string) => {
    const d = bone(end)
    return d.position.clone().lerp(bone(tip).position, 0.55).add(new T.Vector3(0, -PAD_DEPTH, 0).applyQuaternion(d.quaternion)).multiplyScalar(100)
  }
  const thumbPad = pad('thumb-phalanx-distal', 'thumb-tip')
  const indexPad = pad('index-finger-phalanx-distal', 'index-finger-tip')
  const mid = thumbPad.clone().lerp(indexPad, 0.5)
  const wrist = bone('wrist').position.clone().multiplyScalar(100)

  // Put the pinch on the temple: thumb -> index runs up through it (the anchor's +y), the pinch's middle at
  // the temple's middle, and the wrist hangs back toward WRIST_FROM.
  const e1 = indexPad.clone().sub(thumbPad).normalize()
  const w = wrist.sub(mid)
  const e2 = w.addScaledVector(e1, -w.dot(e1)).normalize()
  const e3 = new T.Vector3().crossVectors(e1, e2)
  const f1 = new T.Vector3(0, 1, 0)
  const from = new T.Vector3(...WRIST_FROM)
  const f2 = from.addScaledVector(f1, -from.dot(f1)).normalize()
  const f3 = new T.Vector3().crossVectors(f1, f2)
  const R = new T.Matrix4().makeBasis(f1, f2, f3).multiply(new T.Matrix4().makeBasis(e1, e2, e3).transpose())
  const holder = new T.Group()
  holder.name = 'hand'
  holder.add(root)
  holder.quaternion.setFromRotationMatrix(R)
  holder.position.set(0, 0, -TEMPLE_GRIP_SIZE.width / 2).sub(mid.applyQuaternion(holder.quaternion))
  return holder
}

/**
 * The hand model is light (about 2,300 triangles): at a phone's 3x its knuckles and fingertips show facets.
 * Smooth it like a sculpt: weld its seams, then Loop-subdivide it (each pass splits every triangle in four and
 * relaxes the surface toward a smooth limit), carrying the skin weights along so it still bends with its
 * joints. Two passes: about 37,000 triangles, smooth at any size the hero is drawn.
 */
function smoothHand(T: Three, src: import('three').BufferGeometry, passes = 2): import('three').BufferGeometry {
  const sp = src.attributes.position
  const si = src.attributes.skinIndex
  const sw = src.attributes.skinWeight
  // Weld by position (the file splits vertices along UV seams; the surface must be one piece to smooth).
  const keyOf = new Map<string, number>()
  const remap: number[] = []
  let P: number[] = []
  let W: Map<number, number>[] = []
  for (let i = 0; i < sp.count; i++) {
    const k = `${Math.round(sp.getX(i) * 1e5)},${Math.round(sp.getY(i) * 1e5)},${Math.round(sp.getZ(i) * 1e5)}`
    let j = keyOf.get(k)
    if (j === undefined) {
      j = P.length / 3
      keyOf.set(k, j)
      P.push(sp.getX(i), sp.getY(i), sp.getZ(i))
      const m = new Map<number, number>()
      for (let c = 0; c < 4; c++) {
        const w = sw.getComponent(i, c)
        if (w > 0) m.set(si.getComponent(i, c), w)
      }
      W.push(m)
    }
    remap.push(j)
  }
  const srcIdx = src.index
  let F: number[] = []
  for (let i = 0; i < (srcIdx ? srcIdx.count : sp.count); i++) F.push(remap[srcIdx ? srcIdx.getX(i) : i])

  const blend = (ws: Map<number, number>[]) => {
    const m = new Map<number, number>()
    for (const w of ws) for (const [b, v] of w) m.set(b, (m.get(b) ?? 0) + v / ws.length)
    return m
  }
  for (let pass = 0; pass < passes; pass++) {
    const n = P.length / 3
    const edges = new Map<number, { a: number; b: number; opp: number[]; mid: number }>()
    const nbr: Set<number>[] = Array.from({ length: n }, () => new Set<number>())
    const edge = (a: number, b: number, c: number) => {
      const key = a < b ? a * n + b : b * n + a
      let e = edges.get(key)
      if (!e) edges.set(key, (e = { a, b, opp: [], mid: -1 }))
      e.opp.push(c)
      nbr[a].add(b)
      nbr[b].add(a)
    }
    for (let f = 0; f < F.length; f += 3) {
      edge(F[f], F[f + 1], F[f + 2])
      edge(F[f + 1], F[f + 2], F[f])
      edge(F[f + 2], F[f], F[f + 1])
    }
    // Boundary neighbours (the open wrist): edges with one face.
    const rim: number[][] = Array.from({ length: n }, () => [])
    for (const e of edges.values())
      if (e.opp.length !== 2) {
        rim[e.a].push(e.b)
        rim[e.b].push(e.a)
      }
    const NP: number[] = new Array(n * 3)
    const at = (i: number, c: number) => P[i * 3 + c]
    for (let v = 0; v < n; v++) {
      for (let c = 0; c < 3; c++) {
        if (rim[v].length === 2) NP[v * 3 + c] = 0.75 * at(v, c) + 0.125 * (at(rim[v][0], c) + at(rim[v][1], c))
        else if (rim[v].length) NP[v * 3 + c] = at(v, c)
        else {
          const k = nbr[v].size
          const beta = k === 3 ? 3 / 16 : 3 / (8 * k)
          let sum = 0
          for (const u of nbr[v]) sum += at(u, c)
          NP[v * 3 + c] = (1 - k * beta) * at(v, c) + beta * sum
        }
      }
    }
    const NW = W.slice()
    for (const e of edges.values()) {
      e.mid = NP.length / 3
      for (let c = 0; c < 3; c++)
        NP.push(e.opp.length === 2 ? 0.375 * (at(e.a, c) + at(e.b, c)) + 0.125 * (at(e.opp[0], c) + at(e.opp[1], c)) : 0.5 * (at(e.a, c) + at(e.b, c)))
      NW.push(blend([W[e.a], W[e.b]]))
    }
    const mid = (a: number, b: number) => edges.get(a < b ? a * n + b : b * n + a)!.mid
    const NF: number[] = []
    for (let f = 0; f < F.length; f += 3) {
      const [a, b, c] = [F[f], F[f + 1], F[f + 2]]
      const ab = mid(a, b)
      const bc = mid(b, c)
      const ca = mid(c, a)
      NF.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca)
    }
    P = NP
    W = NW
    F = NF
  }

  const count = P.length / 3
  const idx = new Uint16Array(count * 4)
  const wt = new Float32Array(count * 4)
  W.forEach((m, v) => {
    const top = [...m].sort((x, y) => y[1] - x[1]).slice(0, 4)
    const total = top.reduce((t, [, w]) => t + w, 0) || 1
    top.forEach(([b, w], c) => {
      idx[v * 4 + c] = b
      wt[v * 4 + c] = w / total
    })
  })
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(P, 3))
  g.setAttribute('skinIndex', new T.Uint16BufferAttribute(idx, 4))
  g.setAttribute('skinWeight', new T.Float32BufferAttribute(wt, 4))
  g.setIndex(count > 65535 ? new T.Uint32BufferAttribute(F, 1) : new T.Uint16BufferAttribute(F, 1))
  g.computeVertexNormals()
  return g
}

/**
 * Skin up close isn't smooth like clay: a faint pore-scale bump and a slightly uneven shine (procedural noise
 * on the hand's rest-pose position, so it stays put on the skin as the hand moves), and light bleeding red
 * through the thin edges and fingertips (a cheap stand-in for subsurface scattering, strongest at the
 * silhouette).
 */
function skinDetail(m: import('three').MeshPhysicalMaterial) {
  m.customProgramCacheKey = () => 'subtext-skin'
  m.onBeforeCompile = sh => {
    const decl = /* glsl */ `
      varying vec3 vSkinP;`
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>${decl}`).replace('#include <begin_vertex>', '#include <begin_vertex>\n  vSkinP = position;')
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>${decl}
      float skHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float skNoise(vec3 x) {
        vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(skHash(i), skHash(i + vec3(1, 0, 0)), f.x), mix(skHash(i + vec3(0, 1, 0)), skHash(i + vec3(1, 1, 0)), f.x), f.y),
                   mix(mix(skHash(i + vec3(0, 0, 1)), skHash(i + vec3(1, 0, 1)), f.x), mix(skHash(i + vec3(0, 1, 1)), skHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
      }
      vec3 skBump(vec3 pos, vec3 n, float h, float face) {
        vec3 sx = dFdx(pos); vec3 sy = dFdy(pos);
        vec3 r1 = cross(sy, n); vec3 r2 = cross(n, sx);
        float det = dot(sx, r1) * face;
        vec3 grad = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
        return normalize(abs(det) * n - grad);
      }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>
      // Pores (~0.7 mm, faded out where a pixel covers several) over a broader unevenness (~3 mm). Metres.
      float skFine = 1.0 - smoothstep(0.35, 0.9, length(fwidth(vSkinP)) * 1400.0);
      float skN1 = skNoise(vSkinP * 1400.0);
      float skN2 = skNoise(vSkinP * 330.0 + 7.0);
      float skH = skFine * 0.0045 * (skN1 - 0.5) + 0.009 * (skN2 - 0.5);
      roughnessFactor = clamp(roughnessFactor * (0.86 + 0.3 * skN2 + 0.12 * skFine * (skN1 - 0.5)), 0.0, 1.0);`,
      )
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n      normal = skBump(-vViewPosition, normal, skH, faceDirection);')
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>
      float skRim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.2);
      totalEmissiveRadiance += vec3(0.5, 0.11, 0.05) * skRim * 0.3 * vColor.r * (1.15 - vColor.g);`,
      )
  }
}

/** Where each joint sat in the hand's rest pose (the skin's bind space), and its axes there. */
function bindFrames(skin: import('three').SkinnedMesh) {
  return skin.skeleton.bones.map((b, i) => ({ name: b.name, toLocal: skin.skeleton.boneInverses[i], toBind: skin.skeleton.boneInverses[i].clone().invert() }))
}

/**
 * Skin isn't one flat colour. Fingertips are pinker, the knuckles on the back of the hand flush red, the
 * joints carry faint darker creases, and the whole surface has a little mottling (vertex colours, which the
 * material's base colour is multiplied by).
 */
function skinTone(T: Three, skin: import('three').SkinnedMesh) {
  const g = skin.geometry
  const pos = g.attributes.position
  const si = g.attributes.skinIndex
  const sw = g.attributes.skinWeight
  const frames = bindFrames(skin)
  const names = frames.map(f => f.name)
  const tipOf = (n: string) => (/tip|distal/.test(n) ? 1 : /intermediate/.test(n) ? 0.35 : 0)
  // The joints that fold: knuckles (proximal), middle joints (intermediate), end joints (distal).
  const joints = frames.filter(f => /phalanx/.test(f.name))
  const v = new T.Vector3()
  const l = new T.Vector3()
  const col = new Float32Array(pos.count * 3)
  const smooth = (a: number, b: number, t: number) => Math.min(1, Math.max(0, (t - a) / (b - a)))
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i)
    let tip = 0
    for (let c = 0; c < 4; c++) tip += sw.getComponent(i, c) * tipOf(names[si.getComponent(i, c)] ?? '')
    let knuckle = 0
    let crease = 0
    for (const j of joints) {
      l.copy(v).applyMatrix4(j.toLocal) // in the joint's frame: -z along the finger, +y the back of the hand
      const d = l.length()
      if (d > 0.016) continue
      const back = smooth(0.001, 0.005, l.y)
      const big = /proximal/.test(j.name) ? 1 : 0.7
      knuckle = Math.max(knuckle, big * back * Math.exp(-((d / 0.0085) ** 2)))
      // Creases: thin bands across the joint, on the back (two) and the palm side (one, deeper).
      const across = Math.exp(-((l.x / 0.007) ** 2))
      const band = (z: number, wd: number) => Math.exp(-(((l.z - z) / wd) ** 2))
      if (l.y > 0) crease = Math.max(crease, across * back * 0.7 * Math.max(band(0.0015, 0.0008), band(-0.001, 0.0008)))
      else crease = Math.max(crease, across * smooth(0.001, 0.005, -l.y) * band(0.0005, 0.0011))
    }
    // Mottling: a few soft, uneven blotches (cheap value noise from sines of the position).
    const n = 0.5 + 0.25 * Math.sin(v.x * 410 + Math.sin(v.y * 290) * 2) + 0.25 * Math.sin(v.z * 370 + Math.sin(v.x * 230) * 2)
    const red = Math.min(1, 0.9 * tip + 0.75 * knuckle)
    const dark = 1 - 0.36 * crease - 0.05 * n
    col[i * 3] = dark
    col[i * 3 + 1] = dark * (1 - 0.2 * red - 0.03 * n)
    col[i * 3 + 2] = dark * (1 - 0.2 * red)
  }
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3))
}

/**
 * A nail on each finger's end segment: a thin curved plate that follows the top of the finger, glossier and
 * paler than the skin, with a whiter half-moon at the base and a white free edge. Each one is a child of its
 * joint, so it moves with the finger.
 */
function addNails(T: Three, skin: import('three').SkinnedMesh, distal: string[]) {
  const g = skin.geometry
  const pos = g.attributes.position
  const si = g.attributes.skinIndex
  const sw = g.attributes.skinWeight
  const frames = bindFrames(skin)
  const mat = new T.MeshPhysicalMaterial({ color: 0xf2d6cc, vertexColors: true, roughness: 0.32, metalness: 0, clearcoat: 0.8, clearcoatRoughness: 0.14, specularIntensity: 0.6, envMapIntensity: 0.6 })
  const v = new T.Vector3()
  for (const name of distal) {
    const bi = frames.findIndex(f => f.name === name)
    const b = skin.skeleton.bones[bi]
    if (bi < 0 || !b) continue
    // The finger's end segment in the joint's own frame.
    const pts: import('three').Vector3[] = []
    for (let i = 0; i < pos.count; i++) {
      let wsum = 0
      for (let c = 0; c < 4; c++) if (si.getComponent(i, c) === bi) wsum += sw.getComponent(i, c)
      if (wsum > 0.5) pts.push(v.fromBufferAttribute(pos, i).clone().applyMatrix4(frames[bi].toLocal))
    }
    if (pts.length < 20) continue
    const zEnd = Math.min(...pts.map(p => p.z)) // the fingertip (-z)
    const L = -zEnd
    // The top of the finger along the nail: its height and half-width, slice by slice.
    const z0 = -0.4 * L
    const z1 = -0.93 * L
    const slice = (z: number) => {
      const near = pts.filter(p => Math.abs(p.z - z) < 0.09 * L)
      const top = Math.max(...near.map(p => p.y))
      const bot = Math.min(...near.map(p => p.y))
      const half = Math.max(...near.map(p => Math.abs(p.x)))
      return { top, mid: (top + bot) / 2, half }
    }
    const ROWS = 14
    const COLS = 12
    const verts: number[] = []
    const cols: number[] = []
    for (let r = 0; r <= ROWS; r++) {
      const t = r / ROWS
      const z = z0 + (z1 - z0) * t
      const s = slice(z)
      // A rounded-rectangle outline: square-ish sides, round at the cuticle and the free edge.
      const hw = s.half * 0.74 * (1 - Math.abs(2 * t - 1) ** 4) ** 0.25
      for (let c = 0; c <= COLS; c++) {
        const u = (c / COLS) * 2 - 1
        const x = u * hw
        const ry = s.top - s.mid
        const y = s.mid + ry * Math.sqrt(Math.max(0, 1 - (x / s.half) ** 2)) + 0.00028
        verts.push(x, y, z)
        const lunula = t < 0.2 ? (1 - t / 0.2) * (1 - u * u) : 0
        const edge = t > 0.9 ? (t - 0.9) / 0.1 : 0
        const w = Math.min(1, 0.5 * lunula + 0.8 * edge)
        cols.push(0.9 + 0.08 * w, 0.72 + 0.2 * w, 0.68 + 0.2 * w)
      }
    }
    const idx: number[] = []
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c < COLS; c++) {
        const a = r * (COLS + 1) + c
        const d = a + COLS + 1
        idx.push(a, a + 1, d, a + 1, d + 1, d)
      }
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3))
    geo.setAttribute('color', new T.Float32BufferAttribute(cols, 3))
    geo.setIndex(idx)
    geo.computeVertexNormals()
    // Face the plate out of the finger (+y).
    let ny = 0
    const nor = geo.attributes.normal
    for (let i = 0; i < nor.count; i++) ny += nor.getY(i)
    if (ny < 0) {
      for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]]
      geo.setIndex(idx)
      geo.computeVertexNormals()
    }
    const nail = new T.Mesh(geo, mat)
    nail.name = `${name}-nail`
    nail.frustumCulled = false
    // The plate is in the joint's rest frame; the joint (as posed) carries it.
    b.add(nail)
  }
}

// -- the drawing (before three.js loads, or without WebGL) ----------------------

const GLASSES_SVG = `
    <path d="M44 46 L22 32 M196 46 L218 32" stroke="#2a302d" stroke-width="5" stroke-linecap="round" fill="none"/>
    <path fill="#151918" stroke="#3b433f" stroke-width="1" d="M50 34 H190 Q200 34 200 44 V60 Q200 84 178 84 H140 Q128 84 126 70 Q120 58 114 70 Q112 84 100 84 H62 Q40 84 40 60 V44 Q40 34 50 34 Z"/>
    <path fill="#0b1a13" d="M58 41 H108 Q113 41 113 46 V66 Q113 78 101 78 H64 Q51 78 51 64 V48 Q51 41 58 41 Z"/>
    <path fill="#0b1a13" d="M182 41 H132 Q127 41 127 46 V66 Q127 78 139 78 H176 Q189 78 189 64 V48 Q189 41 182 41 Z"/>
    <path d="M62 68 H84 M62 72 H76" stroke="#4dff88" stroke-width="1.6" stroke-linecap="round" opacity=".8"/>`

/** The flat drawing: the glasses (and, for scene 'laptop', a laptop behind them showing its screen). */
function fallbackSvg(laptop: LaptopScreen | null): SVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('class', 'ui-hero-svg')
  svg.setAttribute('aria-hidden', 'true')
  if (!laptop) {
    svg.setAttribute('viewBox', '0 0 240 120')
    svg.innerHTML = `${GLASSES_SVG}
    <text x="120" y="108" text-anchor="middle" fill="#8b938d" font-family="'Inter Variable', system-ui, sans-serif" font-size="11" font-weight="600" letter-spacing="1.5">SUBTEXT</text>`
    return svg
  }
  // A laptop (lid, screen, base) with the glasses in front of its base, a little smaller.
  const screen =
    laptop === 'expired'
      ? `<rect x="106" y="22" width="28" height="28" rx="3" fill="#3a403d"/>
    <path fill="#101413" d="M109 25h7v7h-7z M124 25h7v7h-7z M109 40h7v7h-7z M119 35h3v3h-3z M125 42h3v3h-3z"/>
    <path d="M110 26 L130 46 M130 26 L110 46" stroke="#030404" stroke-width="6" stroke-linecap="round"/>
    <path d="M110 26 L130 46 M130 26 L110 46" stroke="#f3c969" stroke-width="2.6" stroke-linecap="round" opacity=".9"/>
    <rect x="102" y="62" width="36" height="3" rx="1.5" fill="#f3c969" opacity=".7"/>`
      : laptop === 'connect'
      ? `<rect x="104" y="24" width="32" height="32" rx="3" fill="#cfd8d3"/>
    <path fill="#07100b" d="M107 27h8v8h-8z M125 27h8v8h-8z M107 45h8v8h-8z M118 38h4v4h-4z M122 46h3v3h-3z M127 41h3v5h-3z M117 29h4v3h-4z"/>
    <rect x="102" y="62" width="36" height="3" rx="1.5" fill="#4dff88"/>`
      : `<g fill="none" stroke="#f3c969" stroke-width="3" stroke-linecap="round" opacity=".8">
      <path d="M106 42 a20 20 0 0 1 28 0 M111 47 a13 13 0 0 1 18 0"/><path d="M108 32 L132 58"/></g>
    <circle cx="120" cy="53" r="2.2" fill="#f3c969" opacity=".8"/>
    <rect x="100" y="64" width="40" height="3" rx="1.5" fill="#f3c969" opacity=".7"/>`
  svg.setAttribute('viewBox', '0 0 240 150')
  svg.innerHTML = `
    <rect x="58" y="8" width="124" height="78" rx="6" fill="#1b1f1f" stroke="#343b38" stroke-width="1"/>
    <rect x="62" y="12" width="116" height="70" rx="3" fill="${laptop === 'connect' ? '#050a07' : '#030404'}"/>
    ${screen}
    <path d="M46 88 H194 L204 96 Q204 98 200 98 H40 Q36 98 36 96 Z" fill="#262b2b" stroke="#343b38" stroke-width="1"/>
    <g transform="translate(66 82) scale(.45)">${GLASSES_SVG}</g>`
  return svg
}
