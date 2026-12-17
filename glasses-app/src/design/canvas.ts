// The design canvas (design.html): every DesignState as a phone-sized frame (an iframe of frame.html), in a
// row per group, on a pannable, zoomable board like Figma's. Notes on a frame are saved by the dev server
// (vite.config.ts, /__design/notes → design-notes.json) and show as stickies under it.
import { SECTIONS } from './sections'
import { ALL_STATES, GROUPS } from './states'
import type { DesignState } from './types'

const PHONE_W = 393
const PHONE_H = 852
const MAX_LOADING = 3
const VIEW_KEY = 'design.canvas.view'

interface Note { id: string; title: string; text: string; at: string }
interface Frame {
  state: DesignState
  num: string
  el: HTMLDivElement
  screen: HTMLDivElement
  iframe: HTMLIFrameElement
  stickies: HTMLDivElement
  layer: HTMLButtonElement
  status: 'queued' | 'loading' | 'ready' | 'error'
  timer: ReturnType<typeof setTimeout> | null
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const stage = $<HTMLDivElement>('stage')
const worldEl = $<HTMLDivElement>('world')
const layers = $<HTMLElement>('layers')
const pop = $<HTMLDivElement>('pop')
const toastEl = $<HTMLDivElement>('toast')

// The canvas moves by transform only. A frame that scrolls something into view (or focuses a field) can
// still scroll its ancestors, the stage included, even with overflow hidden: put them back at once.
for (const el of [stage, $<HTMLElement>('ui')]) el.addEventListener('scroll', () => (el.scrollTop || el.scrollLeft ? el.scrollTo(0, 0) : undefined))
addEventListener('scroll', () => (scrollX || scrollY ? scrollTo(0, 0) : undefined))

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: Array<Node | string | null>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) k === 'class' ? (e.className = v) : e.setAttribute(k, v)
  for (const c of children) if (c !== null) e.append(c)
  return e
}

let toastTimer: ReturnType<typeof setTimeout> | null = null
function toast(text: string, ms = 3500) {
  toastEl.textContent = text
  toastEl.hidden = false
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toastEl.hidden = true), ms)
}

// ── view: pan and zoom ──────────────────────────────────────────────────────

const view = { x: 40, y: 40, z: 0.5 }
try {
  Object.assign(view, JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null') ?? {})
} catch {
  /* first visit */
}
const clampZ = (z: number) => Math.min(2, Math.max(0.05, z))

function apply(animate = false) {
  worldEl.classList.toggle('animate', animate)
  worldEl.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`
  worldEl.style.setProperty('--z', String(view.z))
  $('zoom').textContent = `${Math.round(view.z * 100)}%`
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(view))
  } catch {
    /* fine */
  }
  if (animate) setTimeout(() => worldEl.classList.remove('animate'), 340)
}

/** Zoom to `z`, keeping the stage point (cx, cy) still. */
function zoomAt(z: number, cx: number, cy: number, animate = false) {
  const nz = clampZ(z)
  view.x = cx - ((cx - view.x) * nz) / view.z
  view.y = cy - ((cy - view.y) * nz) / view.z
  view.z = nz
  apply(animate)
}
const center = () => ({ x: stage.clientWidth / 2, y: stage.clientHeight / 2 })

function fit() {
  const w = worldEl.offsetWidth
  const h = worldEl.offsetHeight
  const z = clampZ(Math.min((stage.clientWidth - 40) / w, (stage.clientHeight - 40) / h))
  view.z = z
  view.x = (stage.clientWidth - w * z) / 2
  view.y = Math.max(20, (stage.clientHeight - h * z) / 2)
  apply(true)
}

/** A frame's position in world units (offsets ignore the transform). */
function worldPos(e: HTMLElement) {
  let x = 0
  let y = 0
  for (let n: HTMLElement | null = e; n && n !== worldEl; n = n.offsetParent as HTMLElement | null) {
    x += n.offsetLeft
    y += n.offsetTop
  }
  return { x, y }
}

/** Show a frame: its first screenful (and its label) fills the stage's height, at most 100%. */
function focusFrame(f: Frame) {
  const p = worldPos(f.el)
  const z = clampZ(Math.min(1, (stage.clientHeight - 110) / PHONE_H, (stage.clientWidth - 60) / PHONE_W))
  view.z = z
  view.x = stage.clientWidth / 2 - (p.x + PHONE_W / 2) * z
  view.y = 80 - p.y * z
  apply(true)
  select(f)
  prioritize(f)
}

stage.addEventListener(
  'wheel',
  e => {
    if ((e.target as HTMLElement).closest('#bar')) return
    e.preventDefault()
    const rect = stage.getBoundingClientRect()
    if (e.ctrlKey || e.metaKey) {
      // Pinch (a ctrl wheel on trackpads) or ⌘/Ctrl + wheel: zoom around the cursor.
      const d = Math.max(-60, Math.min(60, e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY))
      zoomAt(view.z * Math.exp(-d * 0.008), e.clientX - rect.left, e.clientY - rect.top)
    } else {
      const unit = e.deltaMode === 1 ? 16 : 1
      view.x -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit
      view.y -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit
      apply()
    }
  },
  { passive: false },
)

// Drag to pan (anywhere but buttons and a frame you're using). A click without a drag selects.
let drag: { x: number; y: number; vx: number; vy: number; moved: boolean; frame: Frame | null } | null = null
let space = false
stage.addEventListener('pointerdown', e => {
  const t = e.target as HTMLElement
  if (e.button !== 0 && e.button !== 1) return
  if (!space && t.closest('button, #bar, .sticky, textarea')) return
  const frameEl = t.closest<HTMLElement>('.frame')
  drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false, frame: frameEl ? (frames.find(f => f.el === frameEl) ?? null) : null }
})
stage.addEventListener('pointermove', e => {
  if (!drag) return
  const dx = e.clientX - drag.x
  const dy = e.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 3) return
  if (!drag.moved) stage.setPointerCapture(e.pointerId) // only once it's a drag, so a click or double-click keeps its target
  drag.moved = true
  stage.classList.add('panning')
  view.x = drag.vx + dx
  view.y = drag.vy + dy
  apply()
})
const endDrag = () => {
  if (!drag) return
  if (!drag.moved) {
    if (drag.frame) select(drag.frame)
    else leaveLive()
  }
  drag = null
  stage.classList.remove('panning')
}
stage.addEventListener('pointerup', endDrag)
stage.addEventListener('pointercancel', endDrag)

stage.addEventListener('dblclick', e => {
  const frameEl = (e.target as HTMLElement).closest<HTMLElement>('.frame')
  const f = frameEl && frames.find(x => x.el === frameEl)
  if (f && (e.target as HTMLElement).closest('.screen')) enterLive(f)
})

const typing = () => !!document.activeElement?.closest('textarea, input')
addEventListener('keydown', e => {
  if (typing()) return
  if (e.code === 'Space' && !space) {
    space = true
    stage.classList.add('space')
    e.preventDefault()
  }
  const mod = e.metaKey || e.ctrlKey
  const c = center()
  if (e.key === 'Escape') {
    leaveLive()
    closePop()
  } else if ((mod && (e.key === '=' || e.key === '+')) || (!mod && e.key === '+')) {
    e.preventDefault()
    zoomAt(view.z * 1.25, c.x, c.y, true)
  } else if ((mod && e.key === '-') || (!mod && e.key === '-')) {
    e.preventDefault()
    zoomAt(view.z / 1.25, c.x, c.y, true)
  } else if (e.shiftKey && e.code === 'Digit1') fit()
  else if (e.shiftKey && e.code === 'Digit0') zoomAt(1, c.x, c.y, true)
})
addEventListener('keyup', e => {
  if (e.code === 'Space') {
    space = false
    stage.classList.remove('space')
  }
})
// Safari's pinch.
stage.addEventListener('gesturestart', e => e.preventDefault())

$('zoom-in').addEventListener('click', () => zoomAt(view.z * 1.25, center().x, center().y, true))
$('zoom-out').addEventListener('click', () => zoomAt(view.z / 1.25, center().x, center().y, true))
$('fit').addEventListener('click', fit)
$('reload-all').addEventListener('click', () => {
  for (const f of frames) unload(f)
  for (const f of frames) queue.push(f)
  pump()
})

// ── frames ──────────────────────────────────────────────────────────────────

const frames: Frame[] = []
const queue: Frame[] = []
let selected: Frame | null = null
let live: Frame | null = null

const frameUrl = (s: DesignState) => `/frame.html?state=${encodeURIComponent(s.id)}`

function setStatus(f: Frame, s: Frame['status']) {
  f.status = s
  f.layer.querySelector('.s')!.className = `s ${s}`
  f.el.classList.toggle('loaded', s === 'ready' || s === 'error')
}

function setHeight(f: Frame, h: number) {
  f.screen.style.height = `${Math.max(PHONE_H, Math.ceil(h))}px`
}

function select(f: Frame | null) {
  selected?.el.classList.remove('on')
  selected?.layer.classList.remove('on')
  selected = f
  if (!f) return
  f.el.classList.add('on')
  f.layer.classList.add('on')
  f.layer.scrollIntoView({ block: 'nearest' })
}
function enterLive(f: Frame) {
  leaveLive()
  live = f
  f.el.classList.add('live')
  select(f)
}
function leaveLive() {
  live?.el.classList.remove('live')
  live = null
}

function load(f: Frame) {
  setStatus(f, 'loading')
  f.iframe.src = frameUrl(f.state)
  // A frame that never says it's ready still frees its slot.
  f.timer = setTimeout(() => done(f, 'ready'), 8000)
}
function unload(f: Frame) {
  if (f.timer) clearTimeout(f.timer)
  f.timer = null
  f.iframe.removeAttribute('src')
  f.iframe.src = 'about:blank'
  setStatus(f, 'queued')
  setHeight(f, PHONE_H)
}
function done(f: Frame, s: 'ready' | 'error') {
  if (f.status !== 'loading') return
  if (f.timer) clearTimeout(f.timer)
  f.timer = null
  setStatus(f, s)
  pump()
}
function pump() {
  while (frames.filter(f => f.status === 'loading').length < MAX_LOADING) {
    const next = queue.shift()
    if (!next) return
    if (next.status === 'queued') load(next)
  }
}
function prioritize(f: Frame) {
  if (f.status !== 'queued') return
  const i = queue.indexOf(f)
  if (i >= 0) queue.splice(i, 1)
  queue.unshift(f)
  pump()
}
function reload(f: Frame) {
  unload(f)
  prioritize(f)
  if (f.status === 'queued' && !queue.includes(f)) queue.unshift(f)
  pump()
}

addEventListener('message', e => {
  if (e.origin !== location.origin) return
  const m = e.data as { type?: string; id?: string; height?: number; error?: string }
  const f = frames.find(x => x.state.id === m.id && x.iframe.contentWindow === e.source)
  if (!f) return
  if (m.type === 'design-height' && typeof m.height === 'number') setHeight(f, m.height)
  else if (m.type === 'design-ready') done(f, 'ready')
  else if (m.type === 'design-error') {
    done(f, 'error')
    f.layer.title = m.error ?? 'error'
  }
})

// ── notes ───────────────────────────────────────────────────────────────────

let notes: Note[] = []
let notesOk = true

async function loadNotes() {
  try {
    const r = await fetch('/__design/notes', { cache: 'no-store' })
    if (!r.ok) throw new Error(String(r.status))
    notes = (await r.json()) as Note[]
    notesOk = true
  } catch {
    notesOk = false
  }
  for (const f of frames) drawNotes(f)
  drawSummary()
}

function drawNotes(f: Frame) {
  const mine = notes.filter(n => n.id === f.state.id)
  f.stickies.replaceChildren(
    ...mine.map(n => {
      const del = el('button', { title: 'Delete this note' }, '×')
      del.addEventListener('click', () => void deleteNote(n))
      return el('div', { class: 'sticky' }, n.text, el('time', {}, new Date(n.at).toLocaleString()), del)
    }),
  )
  const c = f.layer.querySelector('.c')
  if (c) c.remove()
  if (mine.length) f.layer.append(el('span', { class: 'c' }, String(mine.length)))
}

async function saveNote(f: Frame, text: string) {
  const r = await fetch('/__design/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: f.state.id, title: `${f.num}. ${f.state.title}`, text }) })
  if (!r.ok) throw new Error(`notes: ${r.status}`)
  notes.push((await r.json()) as Note)
  drawNotes(f)
  drawSummary()
}

async function deleteNote(n: Note) {
  try {
    const r = await fetch(`/__design/notes?at=${encodeURIComponent(n.at)}`, { method: 'DELETE' })
    if (!r.ok) throw new Error(String(r.status))
    notes = (await r.json()) as Note[]
  } catch {
    return toast('Couldn’t delete the note (is the dev server running with the design-notes plugin?)')
  }
  const f = frames.find(x => x.state.id === n.id)
  if (f) drawNotes(f)
  drawSummary()
}

let popFor: Frame | null = null
function closePop() {
  popFor = null
  pop.hidden = true
  pop.replaceChildren()
}

function openPop(f: Frame, anchor: HTMLElement) {
  const ta = el('textarea', { placeholder: 'What should change on this screen?' })
  const save = el('button', { class: 'primary' }, 'Save note')
  const cancel = el('button', {}, 'Cancel')
  const submit = async () => {
    const text = ta.value.trim()
    if (!text) return void ta.focus()
    save.setAttribute('disabled', '')
    try {
      await saveNote(f, text)
      closePop()
    } catch {
      save.removeAttribute('disabled')
      toast('Couldn’t save: restart the dev server so the design-notes plugin (vite.config.ts) is loaded.', 6000)
    }
  }
  save.addEventListener('click', () => void submit())
  cancel.addEventListener('click', closePop)
  ta.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit()
    if (e.key === 'Escape') closePop()
  })
  pop.replaceChildren(el('strong', {}, `${f.num}. ${f.state.title}`), ta, el('div', { class: 'btns' }, el('small', {}, '⌘↩ to save'), cancel, save))
  pop.hidden = false
  popFor = f
  const r = anchor.getBoundingClientRect()
  pop.style.left = `${Math.max(8, Math.min(innerWidth - 316, r.left - 140))}px`
  pop.style.top = `${Math.max(8, Math.min(innerHeight - 220, r.bottom + 8))}px`
  ta.focus()
}
document.addEventListener('pointerdown', e => {
  if (!pop.hidden && !(e.target as HTMLElement).closest('#pop, .note-btn')) closePop()
})

function drawSummary() {
  const n = notes.length
  $('summary').textContent = `${frames.length} frames in ${GROUPS.length} groups, ${SECTIONS.length} layouts · ${n} note${n === 1 ? '' : 's'}${notesOk ? '' : ' · notes off (restart the dev server)'}`
}

// ── build ───────────────────────────────────────────────────────────────────

function addFrame(s: DesignState, num: string, row: HTMLElement) {
  const iframe = el('iframe', { title: s.title, loading: 'eager' })
  iframe.width = String(PHONE_W)
  const screen = el('div', { class: 'screen' }, iframe, el('div', { class: 'placeholder' }, 'Queued…'), el('div', { class: 'fold' }, el('span', {}, '852')), el('div', { class: 'shield', title: 'Double-click to use this screen' }))
  const openBtn = el('button', { title: 'Open in a new tab' }, '↗')
  const reloadBtn = el('button', { title: 'Reload this frame' }, '⟳')
  const noteBtn = el('button', { title: 'Add a note', class: 'note-btn' }, 'Note')
  const stickies = el('div', { class: 'stickies' })
  const frameEl = el(
    'div',
    { class: 'frame', id: `f-${s.id}` },
    el(
      'div',
      { class: 'frame-label' },
      el('div', { class: 'frame-head' }, el('span', { class: 'num' }, num), el('span', { class: 'title', title: s.title }, s.title), openBtn, reloadBtn, noteBtn),
      s.note ? el('div', { class: 'frame-sub', title: s.note }, s.note) : null,
    ),
    screen,
    stickies,
  )
  row.append(frameEl)
  const layer = el('button', { class: 'layer', title: s.id }, el('span', { class: 's' }), el('span', { class: 'n' }, num), el('span', { class: 't' }, s.title))
  layers.append(layer)
  const f: Frame = { state: s, num, el: frameEl, screen, iframe, stickies, layer, status: 'queued', timer: null }
  frames.push(f)
  queue.push(f)
  layer.addEventListener('click', () => focusFrame(f))
  openBtn.addEventListener('click', () => open(frameUrl(s), '_blank'))
  reloadBtn.addEventListener('click', () => reload(f))
  noteBtn.addEventListener('click', () => (popFor === f ? closePop() : openPop(f, noteBtn)))
}

function build() {
  const byId = new Map(ALL_STATES.map(s => [s.id, s]))
  const placed = new Set<string>()
  GROUPS.forEach((g, gi) => {
    // This group's sections, plus any state no section lists.
    const secs = SECTIONS.filter(x => x.group === g.key).map(x => ({ title: x.title, states: x.ids.map(id => byId.get(id)).filter((s): s is DesignState => !!s) }))
    secs.forEach(x => x.states.forEach(s => placed.add(s.id)))
    const loose = ALL_STATES.filter(s => s.group === g.key && !SECTIONS.some(x => x.ids.includes(s.id)))
    if (loose.length) secs.push({ title: 'Unsorted', states: loose })
    const total = secs.reduce((n, x) => n + x.states.length, 0)
    const head = el('div', { class: 'layer-group' }, el('span', {}, `${gi + 1}. ${g.title}`), el('span', {}, String(total)))
    layers.append(head)
    const group = el('section', { class: 'group' }, el('h2', { class: 'group-title' }, `${gi + 1}  ${g.title} `, el('span', {}, `· ${total}`)))
    worldEl.append(group)
    const firstOf = (key: string) => frames.find(f => f.num.startsWith(key))
    head.addEventListener('click', () => {
      const f = firstOf(`${gi + 1}.`)
      if (f) focusFrame(f)
    })
    secs.forEach((sec, si) => {
      const secNum = `${gi + 1}.${si + 1}`
      const sub = el('div', { class: 'layer-section' }, el('span', {}, `${secNum}  ${sec.title}`), el('span', {}, String(sec.states.length)))
      layers.append(sub)
      sub.addEventListener('click', () => {
        const f = firstOf(`${secNum}.`)
        if (f) focusFrame(f)
      })
      const row = el('div', { class: 'row' })
      group.append(el('div', { class: 'subgroup' }, el('h3', { class: 'section-title' }, `${secNum}  ${sec.title} `, el('span', {}, `· ${sec.states.length}`)), row))
      sec.states.forEach((s, fi) => addFrame(s, `${secNum}.${fi + 1}`, row))
    })
  })
  const dupes = ALL_STATES.map(s => s.id).filter((id, i, a) => a.indexOf(id) !== i)
  if (dupes.length) toast(`Duplicate state ids: ${dupes.join(', ')}`, 10_000)
}

build()
apply()
drawSummary()
void loadNotes()
if (!localStorage.getItem(VIEW_KEY + '.seen')) {
  localStorage.setItem(VIEW_KEY + '.seen', '1')
  requestAnimationFrame(fit)
}
pump()
