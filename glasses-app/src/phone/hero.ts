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
import { ensureUiStyles } from './ui'
// Only the URL is bundled here; the file is fetched when a 'held' hero first draws.
import handGlbUrl from '@webxr-input-profiles/assets/dist/profiles/generic-hand/left.glb?url'

export interface HeroOptions {
  /** 'large' (about 220 px tall, full width: front-door screens) or 'small' (about 64 px: dense working screens). */
  size?: 'large' | 'small'
  /** A small dot by the glasses: ok (green), warn (amber), off (grey). null/omitted: no dot. */
  status?: 'ok' | 'warn' | 'off' | null
  /** What the status dot means, for screen readers (e.g. "Glasses connected"). */
  statusLabel?: string
  /** Move (default true): turn slowly, or bob gently when held. Reduced motion always shows a still view. */
  spin?: boolean
  /** 'spin' (default): the glasses alone, turning. 'held': a hand holds them up, and they bob instead of turning. */
  pose?: 'spin' | 'held'
  /** The cue in the right lens is lit (default: unless status is 'off'). false: glasses that aren't connected, the display dimmed. */
  display?: boolean
}

type Three = typeof import('three')

interface Engine {
  T: Three
  renderer: import('three').WebGLRenderer
  scene: import('three').Scene
  camera: import('three').PerspectiveCamera
  pivot: import('three').Group
  model: import('three').Group
  /** The waveguide cue's material (dimmed for glasses that aren't connected). */
  hud: import('three').MeshBasicMaterial
  /** Lights only the held pose uses: a cool rim along the top of the frame, a green back light. */
  heldLights: import('three').Light[]
  /** The hand for 'held' heroes: loaded on first need, parented to the glasses' 'grip-right' anchor. */
  hand: { state: 'idle' | 'loading' | 'ready' | 'failed'; rig: import('three').Object3D | null }
  dispose(): void
}

interface Hero {
  el: HTMLElement
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D | null
  spin: boolean
  pose: 'spin' | 'held'
  display: boolean
  visible: boolean
  /** Has been in the document at least once (a hero is made before render() attaches it). */
  seen: boolean
  born: number
  drawn: boolean
  io: IntersectionObserver | null
}

const TURN_MS = 9000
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
  const canvas = document.createElement('canvas')
  canvas.className = 'ui-hero-canvas'
  canvas.setAttribute('aria-hidden', 'true')
  const el = document.createElement('div')
  const pose = opts.pose ?? 'spin'
  // Until its first 3D frame is drawn a hero shows just its glow; the canvas then fades in. The SVG drawing
  // (--flat) shows only if the 3D can't load, or hasn't drawn after FLAT_AFTER_MS.
  el.className = `ui-hero ui-hero--${size}${pose === 'held' ? ' ui-hero--held' : ''}${broken ? ' ui-hero--flat' : ''}`
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', statusText ? `Subtext glasses · ${statusText}` : 'Subtext glasses')
  const glow = document.createElement('div')
  glow.className = 'ui-hero-glow'
  el.append(glow, fallbackSvg(), canvas)
  if (status) {
    const dot = document.createElement('span')
    dot.className = `ui-hero-status ${status}`
    if (statusText) dot.title = statusText
    el.appendChild(dot)
  }

  const hero: Hero = { el, canvas, ctx: null, spin: opts.spin !== false, pose, display: opts.display ?? status !== 'off', visible: true, seen: false, born: performance.now(), drawn: false, io: null }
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
  const w = h.el.clientWidth
  const ht = h.el.clientHeight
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
  if (h.pose === 'held') holdPose(e, pw / ph, now)
  else {
    frame(e, pw / ph)
    e.pivot.position.set(0, 0, 0)
    e.pivot.rotation.set(0, now === null ? STILL_ANGLE : turnAngle(now), 0)
    if (e.hand.rig) e.hand.rig.visible = false
  }
  for (const l of e.heldLights) l.visible = h.pose === 'held'
  e.hud.opacity = h.display ? 1 : 0.15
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
 * The turn: it starts at the three-quarter view when the glasses first appear, swings round to the front,
 * lingers there and hurries through the side profiles (edge-on they read as a thin bent stick) and the back.
 * One shared angle, so a screen redrawn by a poll carries on where the last left off; it resets once no hero
 * is left.
 */
let turn: { at: number; angle: number } | null = null
function turnAngle(now: number): number {
  turn ??= { at: now, angle: STILL_ANGLE }
  // Capped, so a pause (a hidden page, a dropped frame) doesn't jump the glasses round.
  const dt = Math.min(100, Math.max(0, now - turn.at))
  turn.at = now
  const s = Math.sin(turn.angle)
  const c = Math.cos(turn.angle)
  // Relative speed: 0.55 facing the camera, about 1.85 edge-on, 1.45 from behind. 0.78 (the mean of its
  // inverse) keeps one full turn at TURN_MS.
  const speed = 0.55 + 1.3 * s * s + 0.9 * Math.max(0, -c)
  // Turning this way, the start (the "Subtext" temple's three-quarter view) swings to face the camera first.
  turn.angle -= ((dt * 2 * Math.PI) / TURN_MS) * 0.78 * speed
  if (turn.angle < -Math.PI) turn.angle += 2 * Math.PI
  return turn.angle
}

/** Fit the turning glasses (SWEEP_R in plan, HALF_H tall) in the view at every angle, a little from above. */
function frame(e: Engine, aspect: number) {
  const cam = e.camera
  const half = Math.tan((cam.fov * Math.PI) / 360)
  // A point at radius R turning toward the camera stays inside the frustum when d > R * sqrt(1 + k^2) / k.
  const fit = (r: number, k: number) => (r * Math.sqrt(1 + k * k)) / k
  const dist = 1.04 * Math.max(fit(SWEEP_R, half * aspect), fit(HALF_H, half))
  cam.aspect = aspect
  cam.position.set(0, dist * 0.2, dist)
  cam.lookAt(0, -0.35, 0)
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
  const [T, { toCreasedNormals }] = await Promise.all([import('three'), import('three/examples/jsm/utils/BufferGeometryUtils.js')])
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
  const model = glassesModel(T, renderer.capabilities.getMaxAnisotropy(), toCreasedNormals)
  model.position.z = MODEL_CENTER_Z // turn about the middle of the glasses, not the front
  pivot.add(model)
  scene.add(pivot)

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

  return {
    T,
    renderer,
    scene,
    camera,
    pivot,
    model,
    hud: (model.getObjectByName('waveguide') as import('three').Mesh).material as import('three').MeshBasicMaterial,
    heldLights,
    hand: { state: 'idle', rig: null },
    dispose() {
      scene.traverse(o => disposeObject(o))
      env.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      release()
    },
  }
}

/**
 * The reflections: a black studio with a big softbox overhead, a tall strip light each side and a dim card
 * in front, baked once into a PMREM map. Glossy black plastic is mostly what it reflects, so these shapes
 * are what make the frame look like a product shot rather than a flat silhouette.
 */
function studioEnvironment(T: Three, renderer: import('three').WebGLRenderer) {
  const room = new T.Scene()
  const walls = new T.Mesh(new T.BoxGeometry(40, 40, 40), new T.MeshBasicMaterial({ color: 0x020302, side: T.BackSide }))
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
//   'hinge-left', 'nose-pads', 'camera', 'label' and two empty anchors, 'grip-right' / 'grip-left': a point
//   on the outer face of each temple, RIGHT_TEMPLE_GRIP_T along it (the straight part behind the hinge).
//   'grip-right' is oriented +x toward the front of the glasses along the temple, +y up, +z out of the
//   temple's outer face ('grip-left' is its mirror: +x toward the ear). Parent a hand to 'grip-right' and
//   it follows the glasses however they move. The temple there is TEMPLE_GRIP_SIZE wide (x) and tall (y).

const HALF_W = 7.1 // half the front's width
const TOP = 2.2
const BOTTOM = -2.1
const DEPTH = 0.3 // the front's thickness (before its rounded edges)
const BEVEL = 0.15
const WRAP = 0.011 // face-form wrap: the front curves back by WRAP * x^2
const ARM_Y = 1.25 // temples meet the front in its upper half
const SLANT = 0.28 // the outer sides lean in this much toward the bottom
const LENS = { x0: 0.98, x1: HALF_W - 0.6, y0: BOTTOM + 0.38, y1: TOP - 0.52 }
/** Where along each temple (0 hinge .. 1 ear tip) the grip anchors sit: the straight part behind the hinge. */
export const RIGHT_TEMPLE_GRIP_T = 0.5
/** The temple's thickness (across, x) and height (y) at the grip, in model units (about cm). */
export const TEMPLE_GRIP_SIZE = { width: 0.58, height: 1.08 }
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

type Creaser = (g: import('three').BufferGeometry, angle?: number) => import('three').BufferGeometry

function glassesModel(T: Three, anisotropy: number, creased: Creaser) {
  const g = new T.Group()
  g.name = 'glasses'

  // Glossy black acetate front, soft-touch temples, a little gunmetal at the hinges and camera.
  const frameMat = new T.MeshPhysicalMaterial({ color: 0x0b0c0c, roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08, specularIntensity: 0.7 })
  const templeMat = new T.MeshPhysicalMaterial({ color: 0x0d0e0e, roughness: 0.42, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.22, specularIntensity: 0.6 })
  const metalMat = new T.MeshStandardMaterial({ color: 0x8d9491, metalness: 1, roughness: 0.28 })
  // Lenses in two layers: a faint smoked tint (normal blending), then the reflections alone, added on top
  // (a black base with additive blending leaves only the clear-coat and coating sheen). Real glass on a
  // black page is mostly reflection, and this keeps it at full strength.
  const tintMat = new T.MeshBasicMaterial({ color: 0x07110c, transparent: true, opacity: 0.42, depthWrite: false, side: T.DoubleSide })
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
    envMapIntensity: 1.3,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
  })

  // Front: one moulded piece with two lens openings, rounded all round, wrapped slightly.
  const front = new T.Shape()
  frontOutline(front)
  for (const side of [-1, 1]) front.holes.push(lensPath(new T.Path(), side, 0))
  let frontGeo: import('three').BufferGeometry = new T.ExtrudeGeometry(front, {
    depth: DEPTH,
    bevelEnabled: true,
    bevelSize: 0.13,
    bevelThickness: BEVEL,
    bevelSegments: 8,
    curveSegments: 36,
  })
  frontGeo.translate(0, 0, -DEPTH / 2)
  frontGeo.deleteAttribute('uv')
  bend(frontGeo)
  frontGeo = creased(frontGeo, Math.PI / 3.2)
  g.add(named(new T.Mesh(frontGeo, frameMat), 'front'))

  // Lenses, set in the middle of the rims, with gently curved normals so reflections slide across them.
  for (const side of [-1, 1]) {
    const geo = new T.ShapeGeometry(lensPath(new T.Shape(), side, 0.1), 40)
    const pos = geo.attributes.position
    const nor = geo.attributes.normal
    const cx = (side * (LENS.x0 + LENS.x1)) / 2
    const cy = (LENS.y0 + LENS.y1) / 2
    const n = new T.Vector3()
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i)
      const y = pos.getY(i)
      pos.setZ(i, wrapZ(x) + 0.02)
      n.set((x - cx) * 0.08 + 2 * WRAP * x, (y - cy) * 0.08, 1).normalize()
      nor.setXYZ(i, n.x, n.y, n.z)
    }
    const lens = new T.Group()
    lens.name = side < 0 ? 'lens-right' : 'lens-left'
    const tint = new T.Mesh(geo, tintMat)
    const shine = new T.Mesh(geo, shineMat)
    tint.renderOrder = 1
    shine.renderOrder = 3
    lens.add(tint, shine)
    g.add(lens)
  }

  // The display: a faint green waveguide patch and two lines of a cue in the right lens.
  const hudX = -(LENS.x0 + LENS.x1) / 2 + 0.15
  const hud = new T.Mesh(
    new T.PlaneGeometry(2.9, 1.45),
    new T.MeshBasicMaterial({ map: hudTexture(T, anisotropy), transparent: true, depthWrite: false, blending: T.AdditiveBlending, toneMapped: false, side: T.DoubleSide }),
  )
  hud.position.set(hudX, -0.15, wrapZ(hudX) + 0.06)
  hud.rotation.y = wrapAngle(hudX)
  hud.renderOrder = 2
  g.add(named(hud, 'waveguide'))

  // Temples: a short housing that grows out of the front, a hinge gap, then the long temple to the ear.
  for (const side of [-1, 1]) {
    const path = templeCurve(T, side)
    const housing = sweepTube(T, path, 0, 0.055, 10, templeSection)
    const temple = sweepTube(T, path, 0.062, 1, 150, templeSection)
    g.add(named(new T.Mesh(housing, frameMat), side < 0 ? 'hinge-right' : 'hinge-left'))
    g.add(named(new T.Mesh(temple, templeMat), side < 0 ? 'temple-right' : 'temple-left'))
    // A sliver of the metal hinge barrel, seen from inside the frame.
    const p = path.getPointAt(0.058)
    const barrel = new T.Mesh(new T.CylinderGeometry(0.1, 0.1, 0.62, 24), metalMat)
    barrel.position.set(p.x - side * 0.2, p.y + 0.12, p.z)
    g.add(barrel)
    g.add(gripAnchor(T, path, side))
  }

  // Nose pads: clear, soft, on thin metal arms.
  const pads = new T.Group()
  pads.name = 'nose-pads'
  const padMat = new T.MeshPhysicalMaterial({ color: 0x4a524e, roughness: 0.2, clearcoat: 1, transparent: true, opacity: 0.7, envMapIntensity: 1.4 })
  const padGeo = new T.SphereGeometry(1, 32, 20)
  for (const side of [-1, 1]) {
    const pad = new T.Mesh(padGeo, padMat)
    pad.scale.set(0.2, 0.4, 0.08)
    pad.position.set(side * 0.86, -0.95, -0.72)
    pad.rotation.set(0, side * 0.75, side * -0.28)
    pads.add(pad, rod(T, [side * 1.0, -0.35, -0.38], [side * 0.9, -0.85, -0.66], 0.035, metalMat))
  }
  g.add(pads)

  // The camera, on the wearer's right top corner (beside the display), and its privacy light.
  g.add(cameraModule(T, -(HALF_W - 0.42), TOP - 0.47))

  // "Subtext" printed on the outside of the right temple, reading toward the front of the glasses.
  g.add(templeLabel(T, anisotropy))

  return g
}

function named<O extends import('three').Object3D>(o: O, name: string): O {
  o.name = name
  return o
}

/** Curve every vertex back by the face-form wrap (and the normals are recomputed afterwards). */
function bend(geo: import('three').BufferGeometry) {
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) pos.setZ(i, pos.getZ(i) + wrapZ(pos.getX(i)))
}

/** The front's outline: a softened rectangle, a touch narrower at the bottom, with a keyhole arch over the nose. */
function frontOutline(s: import('three').Shape) {
  const W = HALF_W
  const Wb = HALF_W - SLANT
  const rT = 0.9 // top outer corners
  const rB = 1.55 // bottom outer corners
  const k = 0.45
  s.moveTo(-W + rT, TOP)
  s.lineTo(W - rT, TOP)
  s.bezierCurveTo(W - rT * k, TOP, W, TOP - rT * k, W, TOP - rT)
  s.lineTo(Wb, BOTTOM + rB)
  s.bezierCurveTo(Wb, BOTTOM + rB * k, Wb - rB * k, BOTTOM, Wb - rB, BOTTOM)
  s.lineTo(1.9, BOTTOM)
  s.bezierCurveTo(1.15, BOTTOM, 0.68, -1.35, 0.6, -0.55)
  s.bezierCurveTo(0.54, 0.1, 0.34, 0.5, 0, 0.52)
  s.bezierCurveTo(-0.34, 0.5, -0.54, 0.1, -0.6, -0.55)
  s.bezierCurveTo(-0.68, -1.35, -1.15, BOTTOM, -1.9, BOTTOM)
  s.lineTo(-Wb + rB, BOTTOM)
  s.bezierCurveTo(-Wb + rB * k, BOTTOM, -Wb, BOTTOM + rB * k, -Wb, BOTTOM + rB)
  s.lineTo(-W, TOP - rT)
  s.bezierCurveTo(-W, TOP - rT * k, -W + rT * k, TOP, -W + rT, TOP)
}

/** One lens opening (side -1 or +1 of the bridge), grown by `grow` (positive: a lens tucked under the rim). */
function lensPath<P extends import('three').Path>(p: P, side: number, grow: number): P {
  const x0 = LENS.x0 - grow
  const x1 = LENS.x1 + grow // outer edge at the top
  const x1b = x1 - SLANT // and at the bottom
  const y0 = LENS.y0 - grow
  const y1 = LENS.y1 + grow
  const rTi = 0.55 // top, by the bridge
  const rTo = 0.75 // top, outer
  const rBo = 1.3 // bottom, outer
  const rBi = 1.3 // bottom, by the nose
  const k = 0.45 // bezier handle: 0.45 of the radius gives a round, slightly squarish corner
  const fx = (x: number) => x * side
  // Drawn for the +x lens, mirrored in x for the other.
  p.moveTo(fx(x0 + rTi), y1)
  p.lineTo(fx(x1 - rTo), y1)
  p.bezierCurveTo(fx(x1 - rTo * k), y1, fx(x1), y1 - rTo * k, fx(x1), y1 - rTo)
  p.lineTo(fx(x1b), y0 + rBo)
  p.bezierCurveTo(fx(x1b), y0 + rBo * k, fx(x1b - rBo * k), y0, fx(x1b - rBo), y0)
  p.lineTo(fx(x0 + rBi), y0)
  p.bezierCurveTo(fx(x0 + rBi * k), y0, fx(x0), y0 + rBi * k, fx(x0), y0 + rBi)
  p.lineTo(fx(x0), y1 - rTi)
  p.bezierCurveTo(fx(x0), y1 - rTi * k, fx(x0 + rTi * k), y1, fx(x0 + rTi), y1)
  return p
}

/** A temple's centre line, from inside the front's end, straight back, then down behind the ear. */
function templeCurve(T: Three, side: number) {
  const x = (v: number) => side * v
  const W = HALF_W
  return new T.CatmullRomCurve3(
    [
      new T.Vector3(x(W - 0.4), ARM_Y, wrapZ(W) - 0.05),
      new T.Vector3(x(W - 0.34), ARM_Y - 0.02, -3.4),
      new T.Vector3(x(W - 0.2), ARM_Y - 0.14, -8.2),
      new T.Vector3(x(W - 0.12), ARM_Y - 0.42, -11.6),
      new T.Vector3(x(W - 0.16), ARM_Y - 1.25, -13.55),
      new T.Vector3(x(W - 0.26), ARM_Y - 2.55, -14.45),
    ],
    false,
    'centripetal',
  )
}

/** A temple's cross-section along it (0 hinge .. 1 tip): width (x), height (y), and how far its centre rises. */
function templeSection(t: number): [number, number, number] {
  const thin = smooth(0.5, 0.74, t) // the electronics end about halfway back
  const tip = smooth(0.88, 1, t)
  const h = 1.18 - 0.1 * smooth(0, 0.2, t) - 0.56 * thin + 0.1 * tip
  const w = 0.62 - 0.04 * smooth(0, 0.2, t) - 0.2 * thin + 0.06 * tip
  // Keep the top edge level as the temple slims (the slimming happens underneath).
  return [w, h, (1.18 - h) / 2 - 0.05 * tip]
}

/**
 * Sweep a rounded-rectangle (superellipse) section along part of a curve [t0, t1], closing both ends with
 * rounded caps. Indexed, so the normals come out smooth: no facets.
 */
function sweepTube(
  T: Three,
  curve: import('three').Curve<import('three').Vector3>,
  t0: number,
  t1: number,
  steps: number,
  section: (t: number) => [number, number, number],
  radial = 56,
) {
  const X = new T.Vector3(1, 0, 0)
  const pos: number[] = []
  const rings: { c: import('three').Vector3; n: import('three').Vector3; u: import('three').Vector3; w: number; h: number }[] = []
  for (let i = 0; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps
    const tg = curve.getTangentAt(t)
    const n = X.clone().addScaledVector(tg, -X.dot(tg)).normalize()
    const u = n.clone().cross(tg).normalize()
    const [w, h, dy] = section(t)
    rings.push({ c: curve.getPointAt(t).addScaledVector(u, dy), n, u, w, h })
  }
  // Rounded end caps: rings that shrink as they step past each end, like a quarter-round.
  const CAP = 7
  const capRings = (r: (typeof rings)[number], dir: import('three').Vector3) => {
    const out: typeof rings = []
    const rad = Math.min(r.w, r.h) * 0.42
    for (let k = 1; k <= CAP; k++) {
      const a = (k / CAP) * (Math.PI / 2)
      const sc = Math.cos(a)
      out.push({ c: r.c.clone().addScaledVector(dir, Math.sin(a) * rad), n: r.n, u: r.u, w: Math.max(r.w * sc, 0), h: Math.max(r.h * sc, 0) })
    }
    return out
  }
  const startDir = curve.getTangentAt(t0).negate()
  const endDir = curve.getTangentAt(t1)
  const all = [...capRings(rings[0], startDir).reverse(), ...rings, ...capRings(rings[rings.length - 1], endDir)]
  // Squarish section with round corners: |x|^e, e < 1 pushes the points out toward the corners.
  const e = 0.6
  const se = (v: number) => Math.sign(v) * Math.abs(v) ** e
  for (const r of all) {
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2
      const px = (r.w / 2) * se(Math.cos(a))
      const py = (r.h / 2) * se(Math.sin(a))
      pos.push(r.c.x + r.n.x * px + r.u.x * py, r.c.y + r.n.y * px + r.u.y * py, r.c.z + r.n.z * px + r.u.z * py)
    }
  }
  const idx: number[] = []
  for (let i = 0; i < all.length - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j
      const b = (i + 1) * radial + j
      const c = i * radial + ((j + 1) % radial)
      const d = (i + 1) * radial + ((j + 1) % radial)
      idx.push(a, b, c, c, b, d)
    }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setIndex(idx)
  geo.computeVertexNormals()
  return geo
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

/** A thin rod between two points. */
function rod(T: Three, a: [number, number, number], b: [number, number, number], r: number, mat: import('three').Material) {
  const va = new T.Vector3(...a)
  const vb = new T.Vector3(...b)
  const m = new T.Mesh(new T.CylinderGeometry(r, r, va.distanceTo(vb), 12), mat)
  m.position.copy(va).add(vb).multiplyScalar(0.5)
  m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), vb.clone().sub(va).normalize())
  return m
}

/** The camera: a gunmetal ring, black glass, a coated lens element; a small privacy light beside it. */
function cameraModule(T: Three, x: number, y: number) {
  const cam = new T.Group()
  cam.name = 'camera'
  const faceZ = DEPTH / 2 + BEVEL
  cam.position.set(x, y, wrapZ(x) + faceZ - 0.01)
  cam.rotation.y = wrapAngle(x)
  const disc = (r: number, d: number, mat: import('three').Material, z: number) => {
    const m = new T.Mesh(new T.CylinderGeometry(r, r, d, 48), mat)
    m.rotation.x = Math.PI / 2
    m.position.z = z
    return m
  }
  const ring = new T.MeshStandardMaterial({ color: 0x2c312f, metalness: 1, roughness: 0.42 })
  const glass = new T.MeshPhysicalMaterial({ color: 0x010202, roughness: 0.02, clearcoat: 1, clearcoatRoughness: 0.02 })
  const element = new T.MeshPhysicalMaterial({ color: 0x0b1020, roughness: 0.05, metalness: 0.2, iridescence: 1, iridescenceIOR: 1.6, iridescenceThicknessRange: [250, 500] })
  const lens = new T.Mesh(new T.SphereGeometry(0.085, 32, 16), element)
  lens.scale.z = 0.45
  lens.position.z = 0.05
  const led = disc(0.045, 0.03, new T.MeshStandardMaterial({ color: 0x9aa39e, roughness: 0.4, emissive: 0x1a1f1c }), 0.02)
  led.position.set(0.74, 0.2, 0)
  cam.add(disc(0.21, 0.06, ring, 0.02), disc(0.16, 0.07, glass, 0.03), lens, led)
  return cam
}

/** "Subtext" on the outside of the right temple (-x), on the flat behind the hinge. */
function templeLabel(T: Three, anisotropy: number) {
  const map = wordTexture(T, anisotropy)
  const mat = new T.MeshStandardMaterial({
    map,
    transparent: true,
    roughness: 0.35,
    metalness: 0.7,
    emissive: 0xffffff,
    emissiveMap: map,
    emissiveIntensity: 0.32,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  })
  // Big enough to read on a phone (the word about as tall as half the temple).
  const label = new T.Mesh(new T.PlaneGeometry(6.1, 0.76), mat)
  label.name = 'label'
  const path = templeCurve(T, -1)
  const t = 0.19
  const [w, , dy] = templeSection(t)
  const tg = path.getTangentAt(t)
  const fwd = tg.clone().negate() // toward the front of the glasses: the text runs this way
  const out = new T.Vector3(-1, 0, 0).addScaledVector(tg, tg.x).normalize()
  const up = new T.Vector3().crossVectors(out, fwd).normalize()
  label.position.copy(path.getPointAt(t)).addScaledVector(up, dy + 0.02).addScaledVector(out, w / 2 + 0.006)
  label.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(fwd, up, out))
  return label
}

function wordTexture(T: Three, anisotropy: number) {
  const c = document.createElement('canvas')
  c.width = 2048
  c.height = 256
  const ctx = c.getContext('2d')!
  ctx.font = '600 150px "Inter Variable", -apple-system, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const text = 'Subtext'
  const w = ctx.measureText(text).width
  ctx.fillStyle = '#d9e1dc'
  ctx.fillText(text, c.width / 2 + 30, c.height / 2 + 8)
  // The brand's green dot, before the word.
  ctx.fillStyle = '#4dff88'
  ctx.beginPath()
  ctx.arc(c.width / 2 + 30 - w / 2 - 62, c.height / 2 + 4, 21, 0, Math.PI * 2)
  ctx.fill()
  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = anisotropy
  return tex
}

/** The waveguide in the right lens: a faint green panel with two lines of a cue on it. */
function hudTexture(T: Three, anisotropy: number) {
  const c = document.createElement('canvas')
  c.width = 1024
  c.height = 512
  const ctx = c.getContext('2d')!
  const box = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath()
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r)
    else ctx.rect(x, y, w, h)
  }
  // The waveguide's coupler region: barely there, no hard edge.
  // An ellipse that fades out before the texture's edges (squash a circle to half height).
  ctx.setTransform(1, 0, 0, 0.5, 0, 128)
  const g = ctx.createRadialGradient(512, 256, 20, 512, 256, 500)
  g.addColorStop(0, 'rgba(77,255,136,0.09)')
  g.addColorStop(1, 'rgba(77,255,136,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 1024, 512)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  // Two lines of text, drawn as soft bars (the cue itself is unreadable at this size anyway).
  ctx.shadowColor = 'rgba(77,255,136,0.9)'
  ctx.shadowBlur = 24
  ctx.fillStyle = 'rgba(120,255,165,0.95)'
  box(250, 214, 470, 34, 17)
  ctx.fill()
  ctx.fillStyle = 'rgba(120,255,165,0.7)'
  box(250, 282, 300, 30, 15)
  ctx.fill()
  ctx.beginPath()
  ctx.arc(205, 231, 15, 0, Math.PI * 2)
  ctx.fill()
  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = anisotropy
  return tex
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

function fallbackSvg(): SVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 240 120')
  svg.setAttribute('class', 'ui-hero-svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = `
    <path d="M44 46 L22 32 M196 46 L218 32" stroke="#2a302d" stroke-width="5" stroke-linecap="round" fill="none"/>
    <path fill="#151918" stroke="#3b433f" stroke-width="1" d="M50 34 H190 Q200 34 200 44 V60 Q200 84 178 84 H140 Q128 84 126 70 Q120 58 114 70 Q112 84 100 84 H62 Q40 84 40 60 V44 Q40 34 50 34 Z"/>
    <path fill="#0b1a13" d="M58 41 H108 Q113 41 113 46 V66 Q113 78 101 78 H64 Q51 78 51 64 V48 Q51 41 58 41 Z"/>
    <path fill="#0b1a13" d="M182 41 H132 Q127 41 127 46 V66 Q127 78 139 78 H176 Q189 78 189 64 V48 Q189 41 182 41 Z"/>
    <path d="M62 68 H84 M62 72 H76" stroke="#4dff88" stroke-width="1.6" stroke-linecap="round" opacity=".8"/>
    <text x="120" y="108" text-anchor="middle" fill="#8b938d" font-family="'Inter Variable', system-ui, sans-serif" font-size="11" font-weight="600" letter-spacing="1.5">SUBTEXT</text>`
  return svg
}
