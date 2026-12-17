// The glasses hero: Rokid-style smart glasses in 3D, turning slowly at the top of a screen, with "Subtext"
// on the right arm. Built in code with three.js (no model files), loaded lazily on first use.
//
// One WebGL context for the whole page: every hero is a plain 2D canvas, and a shared offscreen renderer
// draws the model and copies each hero's frame in. Screens are re-rendered often, so heroes that leave the
// DOM are dropped, and the renderer is disposed once none are left. Until the 3D model is ready (or if WebGL
// isn't available) the hero shows an SVG drawing of the glasses instead.
import { ensureUiStyles } from './ui'

export interface HeroOptions {
  /** 'large' (about 220 px tall, full width: front-door screens) or 'small' (about 64 px: dense working screens). */
  size?: 'large' | 'small'
  /** A small dot by the glasses: ok (green), warn (amber), off (grey). null/omitted: no dot. */
  status?: 'ok' | 'warn' | 'off' | null
  /** What the status dot means, for screen readers (e.g. "Glasses connected"). */
  statusLabel?: string
  /** Turn slowly (default true). Reduced motion always shows a still three-quarter view. */
  spin?: boolean
}

type Three = typeof import('three')

interface Engine {
  T: Three
  renderer: import('three').WebGLRenderer
  scene: import('three').Scene
  camera: import('three').PerspectiveCamera
  pivot: import('three').Group
  dispose(): void
}

interface Hero {
  el: HTMLElement
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D | null
  spin: boolean
  visible: boolean
  /** Has been in the document at least once (a hero is made before render() attaches it). */
  seen: boolean
  born: number
  drawn: boolean
  io: IntersectionObserver | null
}

const TURN_MS = 9000
const STILL_ANGLE = -0.62 // a three-quarter view, the right arm (and its "Subtext") toward the viewer
const heroes = new Set<Hero>()
let engine: Engine | null = null
let loading: Promise<Engine | null> | null = null
let retries = 0
let raf = 0
let sweeper: MutationObserver | null = null
let snapshot = false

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
  el.className = `ui-hero ui-hero--${size}`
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

  const hero: Hero = { el, canvas, ctx: null, spin: opts.spin !== false, visible: true, seen: false, born: performance.now(), drawn: false, io: null }
  if (typeof IntersectionObserver !== 'undefined') {
    hero.io = new IntersectionObserver(entries => {
      for (const e of entries) hero.visible = e.isIntersecting
      kick()
    })
    hero.io.observe(el)
  }
  // The 3D model is already up (a screen redrawn by a poll): show this hero's first frame at once, without
  // the fade-in, so a redraw doesn't blink the glasses. The angle follows the clock, so the turn carries on.
  if (engine) el.classList.add('ui-hero--instant')
  heroes.add(hero)
  watchRemovals()
  // The drawing shows only if the 3D model is slow or can't load (no flash of both on a normal start).
  const flat = () => !el.classList.contains('ui-hero--3d') && el.classList.add('ui-hero--flat')
  const slow = setTimeout(flat, 1200)
  void loadEngine().then(e => (e ? kick() : (clearTimeout(slow), flat())))
  return el
}

// -- the loop -----------------------------------------------------------------

const still = () => snapshot || reducedMotion()

function kick() {
  if (raf || document.hidden) return
  if (![...heroes].some(h => h.visible && (!h.drawn || (h.spin && !still())))) return
  // Snapshot mode gave the renderer back after the last drawing: build it again for the new hero.
  if (!engine) return void (snapshot && !loading && loadEngine().then(e => e && kick()))
  raf = requestAnimationFrame(tick)
}

function tick(now: number) {
  raf = 0
  sweep()
  const e = engine
  if (!e || document.hidden) return
  const stillNow = still()
  let more = false
  for (const h of heroes) {
    if (!h.visible || !h.el.isConnected) continue
    const spinning = h.spin && !stillNow
    if (h.drawn && !spinning) continue
    if (draw(e, h, spinning ? STILL_ANGLE + (now / TURN_MS) * Math.PI * 2 : STILL_ANGLE)) h.drawn = true
    if (spinning || !h.drawn) more = true
  }
  if (more) raf = requestAnimationFrame(tick)
  else if (snapshot && engine === e) {
    // Every hero on screen has its frame (kept in its own 2D canvas): free the context.
    engine = null
    e.dispose()
  }
}

/** Draw one hero's frame on the shared renderer and copy it into the hero's own canvas. */
function draw(e: Engine, h: Hero, angle: number): boolean {
  const w = h.el.clientWidth
  const ht = h.el.clientHeight
  if (!w || !ht) return false
  const dpr = Math.min(2, window.devicePixelRatio || 1)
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
  frame(e, pw / ph)
  e.pivot.rotation.y = angle
  r.render(e.scene, e.camera)
  h.ctx.clearRect(0, 0, pw, ph)
  h.ctx.drawImage(src, 0, src.height - ph, pw, ph, 0, 0, pw, ph)
  if (!h.drawn) h.el.classList.add('ui-hero--3d')
  return true
}

/** Fit the turning glasses (radius about 9.5) in the view at every angle, a little from above. */
function frame(e: Engine, aspect: number) {
  const cam = e.camera
  const half = Math.tan((cam.fov * Math.PI) / 360)
  // A point at radius R turning toward the camera stays inside the frustum when d > R * sqrt(1 + k^2) / k.
  const fit = (r: number, k: number) => (r * Math.sqrt(1 + k * k)) / k
  const dist = 1.06 * Math.max(fit(9.6, half * aspect), fit(4.2, half))
  cam.aspect = aspect
  cam.position.set(0, dist * 0.2, dist)
  cam.lookAt(0, -0.35, 0)
  cam.updateProjectionMatrix()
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
    } else kick()
  })

// -- the engine (three.js, lazily) ----------------------------------------------

function loadEngine(): Promise<Engine | null> {
  if (engine) return Promise.resolve(engine)
  if (loading) return loading
  loading = build()
    .catch(err => {
      console.warn('[hero] 3D glasses unavailable, showing the drawing', err)
      return null
    })
    .then(e => {
      loading = null
      // Every hero may have gone while three.js loaded.
      if (e && heroes.size === 0) {
        e.dispose()
        return null
      }
      engine = e
      return e
    })
  return loading
}

async function build(): Promise<Engine> {
  // Probe for WebGL, then give the probe's context straight back: browsers cap live contexts per page (the
  // design canvas runs many frames at once), so this must not hold a second one next to the renderer's.
  const probe = document.createElement('canvas')
  const gl = probe.getContext('webgl2') ?? probe.getContext('webgl')
  if (!gl) throw new Error('no WebGL')
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  const [T, { RoomEnvironment }] = await Promise.all([import('three'), import('three/examples/jsm/environments/RoomEnvironment.js')])
  await fontReady()

  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  renderer.setPixelRatio(1)
  renderer.setSize(2, 2, false)
  renderer.setClearColor(0x000000, 0)
  renderer.outputColorSpace = T.SRGBColorSpace
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05

  const scene = new T.Scene()
  const pmrem = new T.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const env = pmrem.fromScene(room, 0.04).texture
  room.traverse(o => disposeObject(o))
  pmrem.dispose()
  scene.environment = env
  scene.environmentIntensity = 0.55

  scene.add(new T.HemisphereLight(0xdfe9e3, 0x0b120e, 0.5))
  const key = new T.DirectionalLight(0xffffff, 1.6)
  key.position.set(6, 9, 10)
  const rim = new T.DirectionalLight(0xd8f5e4, 2.4) // outlines the black frame against the black page
  rim.position.set(-8, 6, -12)
  const glow = new T.PointLight(0x4dff88, 18, 30, 1.6) // the green glow under the glasses, on the frame
  glow.position.set(0, -6, 3)
  scene.add(key, rim, glow)

  const pivot = new T.Group()
  const model = glassesModel(T, renderer.capabilities.getMaxAnisotropy())
  model.position.z = ARM_LEN * 0.44 // turn about the middle of the glasses, not the front
  pivot.add(model)
  scene.add(pivot)

  const camera = new T.PerspectiveCamera(28, 1.6, 1, 200)

  const canvas = renderer.domElement
  canvas.addEventListener('webglcontextlost', ev => {
    ev.preventDefault()
    // Heroes keep their last frame (it's in their own 2D canvas). Try again later, a couple of times.
    if (engine?.renderer === renderer) {
      engine.dispose()
      engine = null
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      if (retries++ < 2) setTimeout(() => heroes.size && void loadEngine().then(() => kick()), 1500)
    }
  })

  return {
    T,
    renderer,
    scene,
    camera,
    pivot,
    dispose() {
      scene.traverse(o => disposeObject(o))
      env.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}

function disposeObject(o: import('three').Object3D) {
  const m = o as import('three').Mesh
  m.geometry?.dispose()
  const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
  for (const mat of mats) {
    for (const v of Object.values(mat)) if (v && typeof v === 'object' && 'isTexture' in v) (v as import('three').Texture).dispose()
    mat.dispose()
  }
}

async function fontReady() {
  try {
    await Promise.race([document.fonts.load('600 80px "Inter Variable"'), new Promise(r => setTimeout(r, 600))])
  } catch {
    /* system font then */
  }
}

// -- the model ----------------------------------------------------------------
// Units are about a centimetre. The front faces +z (the camera at angle 0); the arms run back along -z.
// The wearer's right is -x, so the right arm (with "Subtext") is on the -x side.

const HALF_W = 6.1 // half the front's width
const TOP = 1.75
const BOTTOM = -1.75
const ARM_LEN = 12.6
const ARM_T = 0.34 // arm thickness
const ARM_Y = 0.85 // arms meet the front near its top

function glassesModel(T: Three, anisotropy: number) {
  const g = new T.Group()
  const frameMat = new T.MeshPhysicalMaterial({ color: 0x141716, metalness: 0.45, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.18 })
  const hingeMat = new T.MeshStandardMaterial({ color: 0x3a403d, metalness: 0.9, roughness: 0.25 })
  const lensMat = new T.MeshPhysicalMaterial({
    color: 0x07140e,
    emissive: 0x0b3a20,
    emissiveIntensity: 0.35,
    metalness: 0.1,
    roughness: 0.04,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    transparent: true,
    opacity: 0.86,
    side: T.DoubleSide,
    envMapIntensity: 1.6,
  })
  const hudMat = new T.MeshBasicMaterial({ color: 0x4dff88, transparent: true, opacity: 0.75, toneMapped: false })

  // Front: one piece with two lens openings, a flat brow and an arch over the nose.
  const W = HALF_W
  const front = new T.Shape()
  front.moveTo(-W + 0.55, TOP)
  front.lineTo(W - 0.55, TOP)
  front.quadraticCurveTo(W, TOP, W, TOP - 0.55)
  front.lineTo(W, -0.55)
  front.bezierCurveTo(W, BOTTOM - 0.05, W - 0.65, BOTTOM, W - 1.7, BOTTOM)
  front.lineTo(1.45, BOTTOM)
  front.bezierCurveTo(0.8, BOTTOM, 0.55, -1.0, 0.46, -0.3)
  front.quadraticCurveTo(0, 0.3, -0.46, -0.3)
  front.bezierCurveTo(-0.55, -1.0, -0.8, BOTTOM, -1.45, BOTTOM)
  front.lineTo(-W + 1.7, BOTTOM)
  front.bezierCurveTo(-W + 0.65, BOTTOM, -W, BOTTOM - 0.05, -W, -0.55)
  front.lineTo(-W, TOP - 0.55)
  front.quadraticCurveTo(-W, TOP, -W + 0.55, TOP)
  for (const side of [-1, 1]) front.holes.push(lensPath(new T.Path(), side, 0))
  const frontGeo = new T.ExtrudeGeometry(front, { depth: 0.42, bevelEnabled: true, bevelSize: 0.07, bevelThickness: 0.08, bevelSegments: 3, curveSegments: 28 })
  frontGeo.translate(0, 0, -0.21)
  g.add(new T.Mesh(frontGeo, frameMat))

  // Lenses, set just inside the rims; a faint green line on the right one, like the display.
  for (const side of [-1, 1]) {
    const lens = new T.Mesh(new T.ShapeGeometry(lensPath(new T.Shape(), side, 0.12), 28), lensMat)
    lens.position.z = 0.02
    g.add(lens)
  }
  const hud1 = new T.Mesh(new T.PlaneGeometry(1.7, 0.07), hudMat)
  hud1.position.set(-3.3, -0.55, 0.07)
  const hud2 = new T.Mesh(new T.PlaneGeometry(1.0, 0.07), hudMat)
  hud2.position.set(-3.65, -0.8, 0.07)
  g.add(hud1, hud2)

  // Hinges and arms.
  const arm = armGeometry(T)
  for (const side of [-1, 1]) {
    const hinge = new T.Mesh(new T.BoxGeometry(0.6, 1.0, 0.8), hingeMat)
    hinge.position.set(side * (W - 0.2), ARM_Y, -0.45)
    g.add(hinge)
    const a = new T.Mesh(arm, frameMat)
    a.position.set(side * (W - 0.2) - ARM_T / 2, ARM_Y, -0.3)
    g.add(a)
  }

  // "Subtext" on the outside of the right arm (-x), readable from outside.
  const word = new T.MeshBasicMaterial({ map: wordTexture(T, anisotropy), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })
  const label = new T.Mesh(new T.PlaneGeometry(3.6, 0.45), word)
  label.rotation.y = -Math.PI / 2
  label.position.set(-(W - 0.2) - ARM_T / 2 - 0.075, ARM_Y + 0.0, -4.1)
  g.add(label)

  return g
}

/** One lens opening (side -1 or +1 of the bridge), grown by `grow` (positive: a lens tucked under the rim). */
function lensPath<P extends import('three').Path>(p: P, side: number, grow: number): P {
  const x0 = 0.92 - grow
  const x1 = HALF_W - 0.36 + grow
  const y0 = BOTTOM + 0.34 - grow
  const y1 = TOP - 0.34 + grow
  const rTop = 0.4
  const rOut = 1.25
  const rIn = 1.0
  const fx = (x: number) => x * side
  // Drawn for the +x lens, mirrored in x for the other.
  p.moveTo(fx(x0 + rTop), y1)
  p.lineTo(fx(x1 - rTop), y1)
  p.quadraticCurveTo(fx(x1), y1, fx(x1), y1 - rTop)
  p.lineTo(fx(x1), y0 + rOut)
  p.quadraticCurveTo(fx(x1), y0, fx(x1 - rOut), y0)
  p.lineTo(fx(x0 + rIn), y0)
  p.quadraticCurveTo(fx(x0), y0, fx(x0), y0 + rIn)
  p.lineTo(fx(x0), y1 - rTop)
  p.quadraticCurveTo(fx(x0), y1, fx(x0 + rTop), y1)
  return p
}

/** An arm's side profile: deeper at the hinge (the electronics), slim along the side, curving down at the ear. */
function armGeometry(T: Three) {
  const s = new T.Shape()
  const L = ARM_LEN
  s.moveTo(0, 0.5)
  s.bezierCurveTo(2.2, 0.48, 3.2, 0.3, 4.6, 0.27)
  s.lineTo(L - 3.2, 0.2)
  s.bezierCurveTo(L - 1.6, 0.18, L - 0.6, -0.2, L, -1.15)
  s.bezierCurveTo(L - 0.1, -1.35, L - 0.35, -1.45, L - 0.5, -1.3)
  s.bezierCurveTo(L - 1.0, -0.5, L - 1.9, -0.22, L - 3.2, -0.2)
  s.lineTo(4.6, -0.27)
  s.bezierCurveTo(3.2, -0.3, 2.2, -0.62, 0, -0.62)
  s.closePath()
  const geo = new T.ExtrudeGeometry(s, { depth: ARM_T, bevelEnabled: true, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 3, curveSegments: 20 })
  // The profile is in the shape's XY with thickness along Z: turn it so "along the arm" is -z and thickness is +x.
  geo.rotateY(Math.PI / 2)
  return geo
}

function wordTexture(T: Three, anisotropy: number) {
  const c = document.createElement('canvas')
  c.width = 1024
  c.height = 128
  const ctx = c.getContext('2d')!
  ctx.font = '600 80px "Inter Variable", -apple-system, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const text = 'Subtext'
  const w = ctx.measureText(text).width
  ctx.fillStyle = '#eef5f0'
  ctx.fillText(text, c.width / 2 + 18, c.height / 2 + 4)
  // The brand's green dot, before the word.
  ctx.fillStyle = '#4dff88'
  ctx.beginPath()
  ctx.arc(c.width / 2 + 18 - w / 2 - 34, c.height / 2 + 2, 11, 0, Math.PI * 2)
  ctx.fill()
  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = anisotropy
  return tex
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
