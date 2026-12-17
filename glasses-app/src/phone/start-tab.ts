// The Start tab: one button. With the G2 (or the simulator) it starts the talk on the glasses; in a plain
// browser tab it starts a rehearsal on this device's microphone, with the cues on the Live screen.
// Rokid (rehearse mode, a plain browser): Start runs the Rokid glasses through the laptop instead; this
// device's microphone is the secondary choice, only where the browser allows it (glasses-start.ts).
// Same layout as glasses-start.ts: the glasses on top, the sheet with a title, one line and Start.
import { glassesStart, primaryLink, privacyFoot, setGoLabel, startButton, startLayout, talkMeta, unsettledFlag } from './glasses-start'
import { h } from './dom'
import type { PrepContext } from './prep-screens'
import { actions, note, oneLiner, pill, primaryButton, screenTitle } from './ui'

export function startTab(body: HTMLElement, c: PrepContext, rehearse: boolean) {
  if (rehearse) return glassesStart(body, c)
  const g = c.glasses
  const ui = startLayout(body)
  const msg = note('')
  msg.classList.add('st-msg', 'ph-start-msg')

  if (c.talk.talk_id !== g.talkId) {
    const use = primaryButton('Use this talk', () => void ((msg.textContent = g.useHere?.(c.talk) ?? ''), msg.textContent || c.refresh()), { icon: 'Glasses', disabled: !g.useHere })
    ui.setStatus(pill('Another talk picked', 'off'))
    ui.setSheet(screenTitle('Use this talk'), oneLiner('The glasses run another talk.'), msg, actions(use))
    return
  }

  if (g.running()) {
    ui.setStatus(pill('Live', 'ok'))
    ui.setSheet(screenTitle('This talk is live'), oneLiner('End it from Live.'), primaryLink('Open Live', '#/live', true))
    return
  }

  const label = 'Start'
  const start = startButton(label, async b => {
    b.disabled = true
    setGoLabel(b, 'Starting…')
    msg.className = 'ui-note st-msg ph-start-msg'
    msg.textContent = 'Turning on the mic…'
    const problem = await g.start(true)
    if (problem) {
      b.disabled = false
      setGoLabel(b, label)
      msg.className = 'ui-note warn st-msg ph-start-msg'
      msg.textContent = problem
    }
  })

  const flag = unsettledFlag(c)
  ui.setStatus(pill('On the glasses', 'ok'))
  ui.setSheet(screenTitle('Ready to pitch'), oneLiner(talkMeta(c)), flag && h('div', { class: 'st-flags' }, flag), msg, actions(start), privacyFoot(c.talk))
}
