// Section 3 P4 + P5: "What the AI knows" and "Fix conflicting facts".
// Both read GET /talks/:id/prep (the latest result that matches the current
// material) and write decisions with POST /talks/:id/corrections. Every
// decision gets a read-back before it's saved (PRD p.8), carries the version
// the speaker saw (a stale one is refused with the latest), and shows when it
// takes effect: Saved → Sent → In use (brief p.1).
import { ApiError, type Correction, type PhoneApi, type PrepView, type SourceRefView, type SourceSummary, type Talk } from './api'
import { h, render } from './dom'
import { icon } from './icons'
import { canRecord, recordClip, toBase64 } from './voice'
import { notionButton } from './review'

export interface PrepContext {
  api: PhoneApi
  talk: Talk
  prep: PrepView
  sources: SourceSummary[]
  go(hash: string): void
  /** Re-read and redraw this tab. */
  refresh(): void
  glasses: GlassesControl
  /** Done saves these first (unsaved team and timing); each returns a problem to show, or null. */
  beforeDone?: Array<() => Promise<string | null>>
}

/** The glasses session (main.ts). Only the talk the glasses are set up for can start. */
export interface GlassesControl {
  readonly talkId: string
  running(): boolean
  /** Switch the glasses to this talk; returns a problem to show, or null. Absent where it can't switch. */
  useHere?: (talk: Talk) => string | null
  /** Switch to this talk quietly (no notice, no redraw), e.g. right before Rehearse on this device. */
  pick?: (talk: Talk) => boolean
  /** Starts (or opens the before-Start notice first, unless `noticeShown`); returns a problem to show, or null. */
  start(noticeShown?: boolean): Promise<string | null>
}

type Conflict = PrepView['conflicts'][number]
type Point = NonNullable<PrepView['prep']>['sections'][number]['points'][number]

const talkPath = (c: PrepContext) => `#/talk/${encodeURIComponent(c.talk.talk_id)}`
const sourceName = (c: PrepContext, id: string) => c.sources.find(s => s.source_id === id)?.name ?? 'a removed source'
const sourceLink = (c: PrepContext, r: SourceRefView) => `${talkPath(c)}/source/${encodeURIComponent(r.source_id)}?at=${encodeURIComponent(r.ref)}`
const quote = (s?: string) => (s ? `“${s}”` : '')
const clockAgo = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

const STATUS: Record<Correction['status'], [string, string]> = {
  saved: ['Saved', 'not sent yet: the assistant is offline'],
  sent: ['Sent', 'waiting for the assistant to use it'],
  in_use: ['In use', 'live prompts use this'],
  replaced: ['Replaced', 'a newer decision took over'],
}
export function statusChip(c: Correction) {
  const [label, hint] = STATUS[c.status]
  return h('span', { class: `ph-pill ${c.status === 'in_use' ? 'ok' : c.status === 'replaced' ? '' : 'warn'}`, title: hint }, label)
}

/** Waiting for the assistant: the screen refreshes itself while this is true. */
export const waiting = (p: PrepView) => p.pending || p.corrections.some(c => c.status === 'saved' || c.status === 'sent')

/** A read-back before saving (PRD p.8): what will be used, from where. Confirm saves. */
function readBack(question: string, detail: string | null, onConfirm: () => Promise<void>, onCancel: () => void) {
  const msg = h('p', { class: 'ph-warn-text', role: 'status' })
  const confirm = h('button', { class: 'primary' }, 'Confirm')
  confirm.addEventListener('click', async () => {
    confirm.disabled = true
    msg.textContent = 'Saving…'
    try {
      await onConfirm()
    } catch (err) {
      confirm.disabled = false
      msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t save that.'
    }
  })
  return h('div', { class: 'ph-readback ph-editing' }, h('strong', null, question), detail && h('p', { class: 'ph-muted' }, detail), h('div', { class: 'ph-btns' }, confirm, h('button', { onclick: onCancel }, 'Cancel')), msg)
}

// ── P4: What the AI knows ─────────────────────────────────────────────────────
export function outlineTab(body: HTMLElement, c: PrepContext) {
  const p = c.prep
  const presenter = (id?: string) => c.talk.presenters.find(x => x.presenter_id === id)?.name
  const pointVersion = (id: string) => Math.max(0, ...p.corrections.filter(x => x.point_id === id).map(x => x.version))
  const pointDecision = (id: string) => p.corrections.filter(x => x.point_id === id).at(-1)
  const removed = p.corrections.filter(x => x.point_id && x.resolution === 'exclude' && x.status !== 'replaced')
  const pendingEdits = p.corrections.filter(x => x.point_id && (x.status === 'saved' || x.status === 'sent')).length

  const pointCard = (pt: Point) => {
    const box = h('li', { class: 'ph-point' })
    const d = pointDecision(pt.point_id)
    const draw = (mode: 'view' | 'fix' | 'drop' | 'fixing', value = '') => {
      const actions = h(
        'div',
        { class: 'ph-btns small' },
        h('button', { class: 'ph-small', onclick: () => draw('fix') }, 'Fix'),
        h('button', { class: 'ph-small', onclick: () => draw('drop') }, 'Don’t use'),
      )
      const save = async (resolution: 'custom_value' | 'exclude', v?: string) => {
        try {
          await c.api.call('POST', `/talks/${encodeURIComponent(c.talk.talk_id)}/corrections`, { point_id: pt.point_id, resolution, ...(v ? { value: v } : {}), version: pointVersion(pt.point_id) })
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            c.refresh()
            throw new ApiError(409, 'This was changed a moment ago. The latest is shown now.')
          }
          throw err
        }
        c.refresh()
      }
      let editor: Node | null = null
      if (mode === 'fix') {
        const input = h('input', { value: pt.summary, maxLength: 200, 'aria-label': 'Corrected wording' })
        editor = h(
          'div',
          { class: 'ph-editing ph-grid' },
          h('label', null, 'What should it say?', input),
          h('div', { class: 'ph-btns' }, h('button', { class: 'primary', onclick: () => input.value.trim() && input.value.trim() !== pt.summary && draw('fixing', input.value.trim()) }, 'Check'), h('button', { onclick: () => draw('view') }, 'Cancel')),
        )
      } else if (mode === 'fixing') {
        editor = readBack(`Use ${quote(value)} instead of ${quote(pt.summary)}?`, 'It replaces this point for this talk only. Your source files don’t change.', () => save('custom_value', value), () => draw('view'))
      } else if (mode === 'drop') {
        editor = readBack(`Stop using ${quote(pt.summary)}?`, 'The glasses won’t prompt with it. The source keeps the text.', () => save('exclude'), () => draw('view'))
      }
      render(
        box,
        h('div', { class: 'ph-row' }, pointText(pt.summary), d && d.status !== 'replaced' && statusChip(d)),
        pt.details.length > 0 && h('div', { class: 'ph-chips' }, pt.details.map(x => h('span', { class: 'ph-chip' }, x))),
        pt.sources.map(r => h('a', { class: 'ph-source', href: sourceLink(c, r) }, `${sourceName(c, r.source_id)} · ${r.ref}`, r.excerpt && h('span', { class: 'ph-muted' }, ` ${quote(r.excerpt)}`))),
        editor ?? actions,
      )
    }
    draw('view')
    return box
  }

  if (!p.prep) {
    render(
      body,
      h('div', { class: 'ph-card' }, p.pending ? 'Learning your points and numbers… they appear here in a few seconds.' : p.assistant === 'off' ? 'No assistant is connected to this laptop.' : c.sources.length ? 'Waiting for the assistant.' : 'Upload your pitch deck first: it learns your points from it.'),
    )
    return
  }
  const sections = p.prep.sections
  render(
    body,
    pendingEdits > 0 && h('p', { class: 'ph-warn-text' }, `${pendingEdits} change${pendingEdits === 1 ? '' : 's'} waiting for the assistant…`),
    h('p', { class: 'ph-muted' }, `${sections.reduce((n, s) => n + s.points.length, 0)} points in ${sections.length} sections. These are what the glasses can cue: tap Fix on anything it got wrong.`),
    h(
      'ol',
      { class: 'ph-list' },
      sections.map(s =>
        h(
          'li',
          { class: 'ph-card' },
          h('div', { class: 'ph-row' }, h('h2', null, s.title), h('span', { class: 'ph-muted' }, [presenter(s.presenter_id), s.est_duration_s ? `~${s.est_duration_s} s` : null].filter(Boolean).join(' · '))),
          s.points.length ? h('ul', { class: 'ph-points' }, s.points.map(pointCard)) : h('p', { class: 'ph-muted' }, 'No points.'),
        ),
      ),
    ),
    removed.length > 0 && h('p', { class: 'ph-muted' }, `You removed ${removed.length} point${removed.length === 1 ? '' : 's'}.`),
    p.prep.unreadable.length > 0 &&
      h(
        'section',
        { class: 'ph-card' },
        h('strong', null, 'Couldn’t be read'),
        h('p', { class: 'ph-muted' }, 'Pictures only: nothing on them is used.'),
        p.prep.unreadable.map(r => h('a', { class: 'ph-source', href: sourceLink(c, r) }, `${sourceName(c, r.source_id)} · ${r.ref}`)),
      ),
    h('a', { href: `${talkPath(c)}/paste/note` }, '+ Add a fact in my own words'),
  )
}

/** "Lost place · Even when speakers know…": the short name in bold, the rest as plain text. */
function pointText(summary: string) {
  const i = summary.indexOf(' · ')
  return i > 0 && i < 40 ? h('span', null, h('strong', null, summary.slice(0, i)), ` · ${summary.slice(i + 3)}`) : h('span', null, summary)
}

// ── P5: Fix conflicting facts ────────────────────────────────────────────────
/** "30 (Sample script · para 6)", "31 (your value)" or "not used". */
export function describeDecision(d: Correction, conflict: Conflict | undefined, nameOf: (id: string) => string): string {
  if (d.resolution === 'exclude') return 'not used'
  if (d.resolution === 'custom_value') return `${d.value} (your value)`
  const o = conflict?.options[d.option_index ?? -1]
  return o ? `${o.value} (${nameOf(o.source.source_id)} · ${o.source.ref})` : `option ${(d.option_index ?? 0) + 1}`
}

export function conflictsTab(body: HTMLElement, c: PrepContext, notices: Map<string, string>) {
  const p = c.prep
  if (!p.conflicts.length) {
    render(body, h('div', { class: 'ph-card' }, p.pending ? 'Checking your material for facts that disagree…' : 'No conflicting facts. Every number agrees across your sources.'))
    return
  }
  const nameOf = (id: string) => sourceName(c, id)
  const card = (k: Conflict) => {
    const box = h('li', { class: 'ph-card' })
    // P13: say the value ("thirty", "make it thirty one", "don't use it"). It's heard by the speech
    // service, read back here, and saved only on Confirm, like a tapped choice.
    const voiceMsg = h('p', { class: 'ph-muted', role: 'status' })
    const heard = async (blob: Blob) => {
      voiceMsg.textContent = 'Listening to what you said…'
      try {
        const r = await c.api.call<{ heard: string; proposal: null | { resolution: 'use_option' | 'custom_value' | 'exclude'; option_index?: number; value?: string } }>(
          'POST',
          `/talks/${encodeURIComponent(c.talk.talk_id)}/conflicts/${encodeURIComponent(k.conflict_id)}/voice`,
          { audio_base64: await toBase64(blob), mime: blob.type },
        )
        const said = r.heard ? `You said “${r.heard.replace(/[.!?]+$/, '')}”.` : 'Nothing was heard.'
        const p = r.proposal
        if (!p) return void (voiceMsg.textContent = `${said} That didn’t sound like a value: try again, or use the buttons.`)
        const subject = k.subject.toLowerCase()
        const o = p.resolution === 'use_option' ? k.options[p.option_index ?? -1] : undefined
        draw({
          confirm: {
            body: p.resolution === 'use_option' ? { resolution: 'use_option', option_index: p.option_index } : p.resolution === 'custom_value' ? { resolution: 'custom_value', value: p.value } : { resolution: 'exclude' },
            question: `${said} ${p.resolution === 'exclude' ? `Don’t use “${subject}” at all?` : `Use ${o ? o.value : p.value} for “${subject}” in this talk?`}`,
            detail: o ? `From ${nameOf(o.source.source_id)} · ${o.source.ref}.` : p.resolution === 'custom_value' ? 'Your value. It takes priority over every source for this talk.' : 'Neither value will be used for live prompts.',
          },
        })
      } catch (err) {
        voiceMsg.textContent = err instanceof ApiError ? err.message : 'Couldn’t send the recording.'
      }
    }
    const sayIt = async () => {
      if (!canRecord()) {
        // No recording here: pick a recording instead (a phone's voice-memo app works).
        const pick = h('input', { type: 'file', accept: 'audio/*', capture: 'user', class: 'ph-hidden' })
        pick.addEventListener('change', () => pick.files?.[0] && void heard(pick.files[0]))
        box.appendChild(pick)
        return pick.click()
      }
      try {
        const rec = await recordClip()
        voiceMsg.textContent = ''
        render(voiceMsg, 'Recording: say the value, then ', h('button', { class: 'primary', onclick: () => rec.stop() }, 'Done'))
        void heard(await rec.done)
      } catch {
        voiceMsg.textContent = 'The microphone isn’t available here. Use the buttons instead.'
      }
    }
    const draw = (mode: 'view' | 'choose' | 'other' | { confirm: { body: Record<string, unknown>; question: string; detail: string } }) => {
      const choose = () =>
        h(
          'div',
          { class: 'ph-grid' },
          k.options.map((o, i) =>
            h(
              'div',
              { class: 'ph-option' },
              h('span', { class: 'ph-value' }, o.value),
              h('a', { class: 'ph-source', href: sourceLink(c, o.source) }, `${nameOf(o.source.source_id)} · ${o.source.ref}`, o.source.excerpt && h('span', { class: 'ph-muted' }, ` ${quote(o.source.excerpt)}`)),
              h('div', { class: 'ph-btns' }, h('button', { onclick: () => draw({ confirm: { body: { resolution: 'use_option', option_index: i }, question: `Use ${o.value} for “${k.subject.toLowerCase()}” in this talk?`, detail: `From ${nameOf(o.source.source_id)} · ${o.source.ref}. The other value won’t be used.` } }) }, `Use ${o.value}`)),
            ),
          ),
          h(
            'div',
            { class: 'ph-btns' },
            h('button', { onclick: () => draw('other') }, 'Other value…'),
            h('button', { onclick: () => void sayIt() }, icon('Mic'), 'Say it'),
          ),
          h(
            'div',
            { class: 'ph-btns stack' },
            h('button', { onclick: () => draw({ confirm: { body: { resolution: 'exclude' }, question: `Don’t use “${k.subject.toLowerCase()}” at all?`, detail: 'Neither value will be used for live prompts.' } }) }, 'Don’t use this fact'),
            k.decision && h('button', { onclick: () => draw('view') }, 'Cancel'),
          ),
        )
      let main: Node
      if (mode === 'view' && k.decision) {
        main = h(
          'div',
          { class: 'ph-grid' },
          h(
            'div',
            { class: 'ph-row' },
            k.decision.resolution === 'exclude' ? h('span', null, h('strong', null, 'Not used'), ' in this talk') : h('span', null, 'Using ', h('strong', null, describeDecision(k.decision, k, nameOf))),
            statusChip(k.decision),
          ),
          h('p', { class: 'ph-muted' }, `Decided ${k.decision.via === 'telegram' ? 'in Telegram' : 'on the phone'} ${clockAgo(k.decision.at)} · ${k.decision.resolution === 'exclude' && k.decision.status === 'in_use' ? 'live prompts leave it out' : STATUS[k.decision.status][1]}`),
          h('div', { class: 'ph-btns small' }, h('button', { class: 'ph-small', onclick: () => draw('choose') }, 'Change')),
        )
      } else if (mode === 'view' || mode === 'choose') main = choose()
      else if (mode === 'other') {
        const input = h('input', { placeholder: 'e.g. 31', maxLength: 200, 'aria-label': 'Value to use' })
        main = h(
          'div',
          { class: 'ph-editing ph-grid' },
          h('label', null, `What’s right for “${k.subject.toLowerCase()}”?`, input),
          h(
            'div',
            { class: 'ph-btns' },
            h('button', { class: 'primary', onclick: () => input.value.trim() && draw({ confirm: { body: { resolution: 'custom_value', value: input.value.trim() }, question: `Use ${input.value.trim()} for “${k.subject.toLowerCase()}” in this talk?`, detail: 'Your value. It takes priority over every source for this talk.' } }) }, 'Check'),
            h('button', { onclick: () => draw(k.decision ? 'view' : 'choose') }, 'Cancel'),
          ),
        )
      } else {
        const { body: b, question, detail } = mode.confirm
        main = readBack(
          question,
          detail,
          async () => {
            try {
              await c.api.call('POST', `/talks/${encodeURIComponent(c.talk.talk_id)}/corrections`, { conflict_id: k.conflict_id, ...b, version: k.version })
              notices.delete(k.conflict_id)
            } catch (err) {
              if (err instanceof ApiError && err.status === 409) {
                // PRD p.8: a stale selection prompts a refresh and keeps the latest decision.
                const latest = err.body?.latest as Correction | null
                notices.set(k.conflict_id, latest ? `This was changed ${latest.via === 'telegram' ? 'in Telegram' : 'on another screen'} a moment ago: ${describeDecision(latest, k, nameOf)}. Keep it, or change it below.` : 'This was changed a moment ago. Here’s the latest.')
              } else throw err
            }
            c.refresh()
          },
          () => draw(k.decision ? 'view' : 'choose'),
        )
      }
      const notice = notices.get(k.conflict_id)
      if (typeof mode === 'object') voiceMsg.textContent = ''
      render(box, h('div', { class: 'ph-row' }, h('h2', null, k.subject), !k.decision && h('span', { class: 'ph-pill warn' }, 'Unresolved')), notice && h('p', { class: 'ph-warn-text', role: 'alert' }, notice), main, voiceMsg)
    }
    draw('view')
    return box
  }
  const notionMsg = h('p', { class: 'ph-muted', role: 'status' })
  render(
    body,
    h('ul', { class: 'ph-list' }, p.conflicts.map(card)),
    h('div', { class: 'ph-btns' }, notionButton(c.api, `/talks/${encodeURIComponent(c.talk.talk_id)}/notion/facts`, 'Save decided facts to Notion', notionMsg)),
    notionMsg,
  )
}
