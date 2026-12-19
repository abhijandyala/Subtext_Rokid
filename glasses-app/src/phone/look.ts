// The phone's visual pieces, after Even Realities (the lens as a glowing HUD on a dot grid), Subvocal
// (soft rounded surfaces, words that type themselves in) and Rokid (a quiet gradient glow).
import interLatin from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url'
import '@fontsource/jetbrains-mono/latin-500.css'
import { h } from './dom'

/** Inter, Latin only, bundled (the Even app's WebView may be offline from the internet). */
export const FONT_FACE = `@font-face { font-family: 'Inter Variable'; font-style: normal; font-display: swap; font-weight: 100 900; src: url(${interLatin}) format('woff2-variations'); }`

const reduced = () => {
  try {
    // The design canvas turns motion off (motion.ts setMotion): draw the cue whole there, never half-typed.
    if (document.documentElement.getAttribute('data-motion') === 'off') return true
    return matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** Type `text` into `el` a few characters at a time, the way the lens fills in. Returns a cancel. */
export function typeIn(el: HTMLElement, text: string, msPerChar = 18): () => void {
  if (reduced() || !text) {
    el.textContent = text
    return () => {}
  }
  let i = 0
  el.textContent = ''
  el.classList.add('typing')
  const t = setInterval(() => {
    i = Math.min(text.length, i + 2)
    el.textContent = text.slice(0, i)
    if (i >= text.length) {
      clearInterval(t)
      el.classList.remove('typing')
    }
  }, msPerChar * 2)
  return () => clearInterval(t)
}

export interface LensLines {
  /** The small line above ("NEXT · SLIDE 3"). */
  label?: string | null
  cue?: string | null
  mate?: string | null
  status?: string | null
}

/** What the glasses show, drawn like the G2's display: green on dark glass, over a faint dot grid. */
export function lensPreview(lines: LensLines, o: { caption?: string; type?: boolean; size?: 'hero' | 'compact' } = {}) {
  const cue = h('div', { class: 'lens-cue' })
  const box = h(
    'div',
    { class: `lens ${o.size ?? 'hero'}`, role: 'img', 'aria-label': `On the glasses: ${[lines.label, lines.cue, lines.mate, lines.status].filter(Boolean).join('. ')}` },
    h('div', { class: 'lens-glass' }, lines.label && h('div', { class: 'lens-label' }, lines.label), cue, lines.mate && h('div', { class: 'lens-mate' }, lines.mate), h('div', { class: 'lens-status' }, lines.status ?? 'Listening')),
    o.caption && h('div', { class: 'lens-caption' }, h('span', { class: 'lens-dot' }), o.caption),
  )
  if (o.type && lines.cue) typeIn(cue, lines.cue)
  else cue.textContent = lines.cue ?? ''
  return box
}

/** The pitch clock in the lens's top-right corner, or bottom-right when the lines sit at the top (settings lens.timer): "3:12", or "+0:12" emphasised
 *  once over. Its text is updated in place as the clock ticks. */
export const lensCorner = (t: { text: string; over: boolean }, corner: 'top' | 'bottom' = 'top') =>
  h('div', { class: `lens-timer${t.over ? ' over' : ''}${corner === 'bottom' ? ' at-bottom' : ''}`, 'aria-label': `Timer ${t.text}` }, t.text)

/** A thin progress ring with "n/m" inside. */
export function ring(done: number, total: number, size = 44) {
  const r = (size - 5) / 2
  const c = 2 * Math.PI * r
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`)
  svg.setAttribute('aria-hidden', 'true')
  const circle = (cls: string, dash?: string) => {
    const el = document.createElementNS(ns, 'circle')
    el.setAttribute('cx', String(size / 2))
    el.setAttribute('cy', String(size / 2))
    el.setAttribute('r', String(r))
    el.setAttribute('class', cls)
    if (dash) el.setAttribute('stroke-dasharray', dash)
    return el
  }
  svg.append(circle('ring-track'), circle('ring-fill', `${(c * done) / Math.max(1, total)} ${c}`))
  return h('div', { class: 'ring', title: `${done} of ${total} done` }, svg, h('span', null, `${done}/${total}`))
}
