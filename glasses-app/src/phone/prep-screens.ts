// Section 3 P4 + P5: "What the AI knows" and "Fix conflicting facts".
// Both read GET /talks/:id/prep (the latest result that matches the current
// material) and write decisions with POST /talks/:id/corrections. Every
// decision gets a read-back before it's saved (PRD p.8), carries the version
// the speaker saw (a stale one is refused with the latest), and shows when it
// takes effect: Saved → Sent → In use (brief p.1).
import { ApiError, type Correction, type PhoneApi, type PrepView, type SourceRefView, type SourceSummary, type Talk } from './api'
import { h, render } from './dom'
import { icon } from './icons'
import { collapse, expand, turn } from './motion'
import { canRecord, recordClip, toBase64 } from './voice'
import { notionButton } from './review'
import { info, note, pill, textButton } from './ui'
import { buttonRow, ensureDeckStyles, heroEmpty, quietLink, smallButton } from './deck-ui'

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
  const chip = pill(label, c.status === 'in_use' ? 'ok' : c.status === 'replaced' ? 'off' : 'warn')
  chip.title = hint
  return chip
}

/** Waiting for the assistant: the screen refreshes itself while this is true. */
export const waiting = (p: PrepView) => p.pending || p.corrections.some(c => c.status === 'saved' || c.status === 'sent')

/** A read-back before saving (PRD p.8): what will be used, from where. Confirm saves. */
function readBack(question: string, detail: string | null, onConfirm: () => Promise<void>, onCancel: () => void) {
  const msg = note('', 'warn')
  const confirm = smallButton('Confirm', undefined, 'go')
  confirm.addEventListener('click', async () => {
    confirm.disabled = true
    msg.className = 'ui-note neutral'
    msg.textContent = 'Saving…'
    try {
      await onConfirm()
    } catch (err) {
      confirm.disabled = false
      msg.className = 'ui-note warn'
      msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t save that.'
    }
  })
  return h('div', { class: 'ph-readback dl-readback ph-editing' }, h('strong', null, question), detail && h('p', { class: 'dl-sub' }, detail), buttonRow(confirm, smallButton('Cancel', onCancel)), msg)
}

// ── P4: What the AI knows ─────────────────────────────────────────────────────
export function outlineTab(body: HTMLElement, c: PrepContext) {
  ensureDeckStyles()
  const p = c.prep
  const presenter = (id?: string) => c.talk.presenters.find(x => x.presenter_id === id)?.name
  const pointVersion = (id: string) => Math.max(0, ...p.corrections.filter(x => x.point_id === id).map(x => x.version))
  const pointDecision = (id: string) => p.corrections.filter(x => x.point_id === id).at(-1)
  const removed = p.corrections.filter(x => x.point_id && x.resolution === 'exclude' && x.status !== 'replaced')
  const pendingEdits = p.corrections.filter(x => x.point_id && (x.status === 'saved' || x.status === 'sent')).length

  // A point is one row: its words and (once changed) a status pill. Tap it to see where it came from and
  // to Fix it or stop using it.
  const pointRow = (pt: Point) => {
    const box = h('li', { class: 'ph-point' })
    const d = pointDecision(pt.point_id)
    let expanded = false
    const draw = (mode: 'view' | 'fix' | 'drop' | 'fixing', value = '') => {
      if (mode !== 'view') expanded = true
      const save = async (resolution: 'custom_value' | 'exclude', v?: string) => {
        try {
          await c.api.call('POST', `/talks/${encodeURIComponent(c.talk.talk_id)}/corrections`, { point_id: pt.point_id, resolution, ...(v ? { value: v } : {}), version: pointVersion(pt.point_id) })
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            c.refresh()
            throw new ApiError(409, 'Changed a moment ago. The latest is shown now.')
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
          { class: 'ph-editing dl-edit' },
          h('label', null, 'What should it say?', input),
          buttonRow(smallButton('Check', () => input.value.trim() && input.value.trim() !== pt.summary && draw('fixing', input.value.trim()), 'go'), smallButton('Cancel', () => draw('view'))),
        )
      } else if (mode === 'fixing') {
        editor = readBack(`Use ${quote(value)} instead?`, 'For this pitch only. Your files don’t change.', () => save('custom_value', value), () => draw('view'))
      } else if (mode === 'drop') {
        editor = readBack(`Stop using ${quote(pt.summary)}?`, 'The glasses won’t cue it. Your files keep it.', () => save('exclude'), () => draw('view'))
      }
      const head = h(
        'button',
        { type: 'button', class: 'dl-point-head', 'aria-expanded': String(expanded), onclick: () => toggle() },
        h('span', { class: 'dl-point-text' }, pointText(pt.summary)),
        d && d.status !== 'replaced' ? statusChip(d) : null,
        h('span', { class: 'dl-chev', 'aria-hidden': 'true' }, icon('ChevronRight', 16)),
      )
      render(
        box,
        head,
        expanded &&
          h(
            'div',
            { class: 'dl-point-body' },
            pt.details.length > 0 && h('div', { class: 'ph-chips' }, pt.details.map(x => h('span', { class: 'ph-chip' }, x))),
            pt.sources.map(r => h('a', { class: 'dl-src', href: sourceLink(c, r) }, `${sourceName(c, r.source_id)} · ${r.ref}`)),
            editor ?? buttonRow(smallButton('Fix', () => draw('fix'), 'ghost'), smallButton('Don’t use', () => draw('drop'))),
          ),
      )
    }
    // Open: the details grow in and the chevron turns. Close: they shrink away first (motion.ts).
    const toggle = () => {
      if (expanded) {
        expanded = false
        box.querySelector('.dl-point-head')?.setAttribute('aria-expanded', 'false')
        void collapse(box.querySelector<HTMLElement>('.dl-point-body')).then(() => !expanded && draw('view'))
        return
      }
      expanded = true
      draw('view')
      expand(box.querySelector<HTMLElement>('.dl-point-body'))
      turn(box.querySelector('.dl-chev'))
    }
    draw('view')
    return box
  }

  if (!p.prep) {
    render(
      body,
      p.pending
        ? heroEmpty({ title: 'Reading your deck', line: 'Points appear in a few seconds.' })
        : p.assistant === 'off'
          ? heroEmpty({ title: 'No assistant', line: 'None is connected to this laptop.' })
          : c.sources.length
            ? heroEmpty({ title: 'Waiting for the assistant', line: 'Points appear once it’s back.' })
            : heroEmpty({ title: 'No deck yet', line: 'It learns your points from it.', action: quietLink('Go to Deck', `${talkPath(c)}/material`) }),
    )
    return
  }
  const sections = p.prep.sections
  const total = sections.reduce((n, s) => n + s.points.length, 0)
  render(
    body,
    h(
      'div',
      { class: 'dl-tab' },
      h(
        'div',
        { class: 'dl-hint' },
        h('p', { class: 'dl-sub' }, `${total} point${total === 1 ? '' : 's'} the glasses can cue`, pendingEdits > 0 && h('span', { class: 'dl-warn' }, ` · ${pendingEdits} change${pendingEdits === 1 ? '' : 's'} sending…`)),
        info('Tap a point to fix it or stop using it.', 'How to fix a point'),
      ),
      sections.map(s =>
        h(
          'section',
          { class: 'dl-sec' },
          h('div', { class: 'dl-sec-head' }, h('h2', null, s.title), h('span', null, [presenter(s.presenter_id), s.est_duration_s ? `~${s.est_duration_s} s` : null].filter(Boolean).join(' · '))),
          s.points.length ? h('ul', { class: 'dl-points' }, s.points.map(pointRow)) : h('p', { class: 'dl-sub' }, 'No points.'),
        ),
      ),
      removed.length > 0 && h('p', { class: 'dl-sub' }, `${removed.length} point${removed.length === 1 ? '' : 's'} not used.`),
      p.prep.unreadable.length > 0 &&
        h(
          'section',
          { class: 'dl-sec' },
          h('div', { class: 'dl-sec-head' }, h('h2', null, 'Can’t be read'), h('span', null, 'pictures only')),
          p.prep.unreadable.map(r => h('a', { class: 'dl-src', href: sourceLink(c, r) }, `${sourceName(c, r.source_id)} · ${r.ref}`)),
        ),
      quietLink('Add a fact', `${talkPath(c)}/paste/note`),
    ),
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
  ensureDeckStyles()
  const p = c.prep
  if (!p.conflicts.length) {
    render(body, p.pending ? heroEmpty({ title: 'Checking your facts', line: 'This takes a few seconds.' }) : heroEmpty({ title: 'All facts agree', line: 'Every number matches across your files.' }))
    return
  }
  const nameOf = (id: string) => sourceName(c, id)
  const card = (k: Conflict) => {
    const box = h('li', { class: 'dl-fact' })
    const subject = k.subject.toLowerCase()
    // P13: say the value ("thirty", "make it thirty one", "don't use it"). It's heard by the speech
    // service, read back here, and saved only on Confirm, like a tapped choice.
    const voiceMsg = h('p', { class: 'dl-sub', role: 'status' })
    const heard = async (blob: Blob) => {
      voiceMsg.textContent = 'Listening…'
      try {
        const r = await c.api.call<{ heard: string; proposal: null | { resolution: 'use_option' | 'custom_value' | 'exclude'; option_index?: number; value?: string } }>(
          'POST',
          `/talks/${encodeURIComponent(c.talk.talk_id)}/conflicts/${encodeURIComponent(k.conflict_id)}/voice`,
          { audio_base64: await toBase64(blob), mime: blob.type },
        )
        const said = r.heard ? `You said “${r.heard.replace(/[.!?]+$/, '')}”.` : 'Nothing was heard.'
        const p = r.proposal
        if (!p) return void (voiceMsg.textContent = `${said} Try again, or tap a value.`)
        const o = p.resolution === 'use_option' ? k.options[p.option_index ?? -1] : undefined
        draw({
          confirm: {
            body: p.resolution === 'use_option' ? { resolution: 'use_option', option_index: p.option_index } : p.resolution === 'custom_value' ? { resolution: 'custom_value', value: p.value } : { resolution: 'exclude' },
            question: `${said} ${p.resolution === 'exclude' ? `Don’t use “${subject}”?` : `Use ${o ? o.value : p.value}?`}`,
            detail: o ? `From ${nameOf(o.source.source_id)} · ${o.source.ref}.` : p.resolution === 'custom_value' ? 'Your value wins over every file.' : 'Neither value is used.',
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
        render(voiceMsg, h('span', { class: 'dl-btnrow' }, 'Say the value… ', smallButton('Done', () => rec.stop(), 'go')))
        void heard(await rec.done)
      } catch {
        voiceMsg.textContent = 'No microphone here. Tap a value instead.'
      }
    }
    const draw = (mode: 'view' | 'choose' | 'other' | { confirm: { body: Record<string, unknown>; question: string; detail: string } }) => {
      // The values side by side: tap Use on one. Typing or saying another, or dropping the fact, are quieter.
      const choose = () =>
        h(
          'div',
          { class: 'dl-opts' },
          k.options.map((o, i) =>
            h(
              'div',
              { class: 'ph-option' },
              h('div', { class: 'dl-opt-text' }, h('span', { class: 'ph-value' }, o.value), h('a', { class: 'dl-src', href: sourceLink(c, o.source), title: o.source.excerpt ? quote(o.source.excerpt) : undefined }, `${nameOf(o.source.source_id)} · ${o.source.ref}`)),
              smallButton('Use', () => draw({ confirm: { body: { resolution: 'use_option', option_index: i }, question: `Use ${o.value} for “${subject}”?`, detail: `From ${nameOf(o.source.source_id)} · ${o.source.ref}. The other value isn’t used.` } }), 'ghost', { aria: `Use ${o.value}` }),
            ),
          ),
          h(
            'div',
            { class: 'dl-more' },
            textButton('Other value', () => draw('other')),
            textButton('Say it', () => void sayIt()),
            textButton('Don’t use', () => draw({ confirm: { body: { resolution: 'exclude' }, question: `Don’t use “${subject}” at all?`, detail: 'Neither value is used.' } })),
            k.decision && textButton('Cancel', () => draw('view')),
          ),
        )
      let main: Node
      if (mode === 'view' && k.decision) {
        const d = k.decision
        const o = d.resolution === 'use_option' ? k.options[d.option_index ?? -1] : undefined
        const value = d.resolution === 'exclude' ? 'Not used' : d.resolution === 'custom_value' ? d.value : o ? o.value : describeDecision(d, k, nameOf)
        const from = d.resolution === 'custom_value' ? 'Your value' : o ? `${nameOf(o.source.source_id)} · ${o.source.ref}` : null
        main = h(
          'div',
          { class: 'dl-decided' },
          h(
            'div',
            { class: 'dl-opt-text' },
            h('span', { class: 'ph-value' }, value),
            h('span', { class: 'dl-sub' }, [from, d.via === 'telegram' ? 'in Telegram' : 'on the phone', clockAgo(d.at)].filter(Boolean).join(' · ')),
            h('span', null, statusChip(d)),
          ),
          smallButton('Change', () => draw('choose')),
        )
      } else if (mode === 'view' || mode === 'choose') main = choose()
      else if (mode === 'other') {
        const input = h('input', { placeholder: 'e.g. 31', maxLength: 200, 'aria-label': 'Value to use' })
        main = h(
          'div',
          { class: 'ph-editing dl-edit' },
          h('label', null, `What’s right for “${subject}”?`, input),
          buttonRow(
            smallButton('Check', () => input.value.trim() && draw({ confirm: { body: { resolution: 'custom_value', value: input.value.trim() }, question: `Use ${input.value.trim()} for “${subject}”?`, detail: 'Your value wins over every file.' } }), 'go'),
            smallButton('Cancel', () => draw(k.decision ? 'view' : 'choose')),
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
                notices.set(k.conflict_id, `Changed ${latest?.via === 'telegram' ? 'in Telegram' : 'elsewhere'} just now. Here’s the latest.`)
              } else throw err
            }
            c.refresh()
          },
          () => draw(k.decision ? 'view' : 'choose'),
        )
      }
      const notice = notices.get(k.conflict_id)
      if (typeof mode === 'object') voiceMsg.textContent = ''
      render(box, h('div', { class: 'dl-fact-head' }, h('h2', null, k.subject), !k.decision && pill('Open', 'warn')), notice && note(notice, 'warn'), main, voiceMsg)
    }
    draw('view')
    return box
  }
  const notionMsg = h('p', { class: 'dl-sub', role: 'status', style: 'text-align: center' })
  const open = p.conflicts.filter(k => !k.decision).length
  render(
    body,
    h(
      'div',
      { class: 'dl-tab' },
      h('p', { class: 'dl-sub' }, open ? `${open} to settle` : 'All settled'),
      h('ul', { class: 'dl-facts' }, p.conflicts.map(card)),
      h('div', { class: 'dl-notion' }, notionButton(c.api, `/talks/${encodeURIComponent(c.talk.talk_id)}/notion/facts`, 'Save decided facts to Notion', notionMsg)),
      notionMsg,
    ),
  )
}
