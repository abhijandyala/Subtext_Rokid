// The Start tab: one big button. With the G2 (or the simulator) it starts the talk on the glasses; in a plain
// browser tab it starts a rehearsal on this device's microphone, with the cues on the Live screen.
// Rokid (rehearse mode, a plain browser): Start runs the Rokid glasses through the laptop instead; this
// device's microphone is the secondary choice, only where the browser allows it (glasses-start.ts).
import { h } from './dom'
import { glassesStart } from './glasses-start'
import { icon } from './icons'
import type { PrepContext } from './prep-screens'

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

export function startTab(body: HTMLElement, c: PrepContext, rehearse: boolean) {
  if (rehearse) return glassesStart(body, c)
  const g = c.glasses
  const path = `#/talk/${encodeURIComponent(c.talk.talk_id)}`
  const msg = h('p', { class: 'ph-start-msg', role: 'status' })

  if (c.talk.talk_id !== g.talkId) {
    const use = h('button', { class: 'ph-orb', onclick: () => void ((msg.textContent = g.useHere?.(c.talk) ?? ''), msg.textContent || c.refresh()) }, icon('Glasses', 28), h('span', null, 'Use this talk'))
    if (!g.useHere) use.disabled = true
    body.replaceChildren(h('div', { class: 'ph-go' }, use, h('p', { class: 'ph-start-meta' }, rehearse ? 'Another talk is picked here. Switch to this one first.' : 'The glasses run another talk. Switch them to this one first.'), msg))
    return
  }

  if (g.running()) {
    body.replaceChildren(h('div', { class: 'ph-go' }, h('a', { class: 'ph-orb live', href: '#/live' }, h('span', { class: 'ph-orb-dot' }), h('span', null, 'Live')), h('p', { class: 'ph-start-meta' }, 'This talk is running. Open Live to see the cues and End it.')))
    return
  }

  const label = rehearse ? 'Rehearse' : 'Start'
  const start = h('button', { class: 'ph-orb' }, icon('Play', 30), h('span', null, label))
  start.addEventListener('click', async () => {
    start.disabled = true
    start.lastElementChild!.textContent = 'Starting…'
    msg.className = 'ph-start-msg'
    msg.textContent = rehearse ? 'Turning on this device’s microphone. Allow it if the browser asks.' : 'Turning on the glasses’ microphone. This can take a few seconds.'
    const problem = await g.start(true)
    if (problem) {
      start.disabled = false
      start.lastElementChild!.textContent = label
      msg.className = 'ph-start-msg warn'
      msg.textContent = problem
    }
  })

  const points = c.prep.prep?.sections.reduce((n, s) => n + s.points.length, 0) ?? 0
  const limit = c.talk.time_limit_s
  const n = c.prep.unresolved
  body.replaceChildren(
    h(
      'div',
      { class: 'ph-go' },
      h('p', { class: 'ph-start-mode' }, icon(rehearse ? 'Mic' : 'Glasses', 16), rehearse ? 'Rehearse on this device. Cues show on screen.' : 'On the glasses'),
      start,
      h('p', { class: 'ph-start-meta' }, [points ? plural(points, 'point') : 'No points yet', limit ? `${Math.round(limit / 60)} min` : 'no time limit', plural(c.talk.presenters.length, 'presenter')].join(' · ')),
      n > 0 && h('p', { class: 'ph-start-msg warn' }, `${plural(n, 'fact')} unsettled, left out of cues. `, h('a', { href: `${path}/conflicts` }, 'Settle')),
      msg,
    ),
    h('p', { class: 'ph-start-privacy' }, 'The mic listens and a transcript is made. Tell the room. ', h('a', { href: `${path}/before-start` }, 'What’s recorded ›')),
  )
}
