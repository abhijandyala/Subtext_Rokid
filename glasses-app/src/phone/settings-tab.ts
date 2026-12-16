// The Settings tab (docs/rokid/phone-app-plan.md section 4a): the lens preview pinned on top, three
// presets, four folded groups and Review under More. A dot marks a row changed from its preset. Every
// change saves itself (PUT /talks/:id/settings, debounced); Lock for pitch day makes the rows read-only.
// The rules live in settings-model.ts; this only draws them.
import { PRESETS, normalizeSettings, type PresetName, type SubtextSettings } from '../contract/settings'
import { ApiError } from './api'
import { h, render } from './dom'
import { icon } from './icons'
import { lensClasses, linesFor, SAMPLE_VIEW } from './lens-settings'
import { lensPreview } from './look'
import type { PrepContext } from './prep-screens'
import {
  activePreset,
  applyPreset,
  getAt,
  GROUPS,
  groupChanges,
  isChanged,
  optionsFor,
  parseFillers,
  presetLabel,
  resetAll,
  resetGroup,
  ROWS,
  setLocked,
  withPace,
  withValue,
  type Group,
  type Row,
  type Value,
} from './settings-model'

const SAVE_DELAY_MS = 500
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

// The last settings save, across tabs: Start waits for it so it never sends or shows old settings.
let saveChain: Promise<unknown> = Promise.resolve()
let flushPending: (() => void) | null = null
/** Resolves once every settings change made on the Settings tab has been saved (or failed). */
export function settingsSaved(): Promise<void> {
  flushPending?.()
  return saveChain.then(
    () => {},
    () => {},
  )
}

export async function settingsTab(body: HTMLElement, c: PrepContext) {
  const talkId = c.talk.talk_id
  let s: SubtextSettings
  let saved = true
  try {
    const doc = await c.api.talkSettings(talkId)
    s = normalizeSettings(doc.settings)
    saved = doc.saved
  } catch (err) {
    render(body, h('div', { class: 'ph-card ph-error' }, h('p', null, err instanceof ApiError ? err.message : 'Couldn’t load the settings.'), h('button', { onclick: () => c.refresh() }, 'Try again')))
    return
  }

  const open = new Set<Group>()
  const preview = h('div', { class: 'ph-set-preview' })
  const content = h('div', { class: 'ph-grid ph-set' })
  const saveState = h('span', { class: 'ph-pill', role: 'status' }, saved ? 'Saved' : 'Your default')
  const toast = h('div', { class: 'ph-toast', hidden: true })
  let confirmUnlock = false

  // ── saving ─────────────────────────────────────────────────────────────────
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: Promise<string | null> | null = null
  // Saves go one at a time, in order, so an older object can't land after a newer one.
  const save = (): Promise<string | null> => {
    const snapshot = s
    const p = saveChain
      .catch(() => {})
      .then(() => c.api.putTalkSettings(talkId, snapshot))
      .then(
        () => ((saveState.className = 'ph-pill ok'), (saveState.textContent = 'Saved'), null),
        err => {
          saveState.className = 'ph-pill warn'
          saveState.textContent = 'Not saved'
          return err instanceof ApiError ? `Settings not saved: ${err.message}` : 'Settings not saved. Try again.'
        },
      )
    saveChain = p
    pending = p
    return p
  }
  // Leaving the tab (e.g. straight to Start) saves a change still waiting for its debounce.
  const flush = () => {
    if (!timer) return
    clearTimeout(timer)
    timer = null
    void save()
  }
  flushPending = flush
  window.addEventListener('hashchange', flush, { once: true })
  const queueSave = () => {
    saveState.className = 'ph-pill'
    saveState.textContent = 'Saving…'
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => ((timer = null), void save()), SAVE_DELAY_MS)
  }
  // Done waits for the last change to be saved.
  c.beforeDone?.push(async () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
      return save()
    }
    return pending ? pending : null
  })

  const change = (next: SubtextSettings, sample = true) => {
    if (next === s) return
    s = next
    queueSave()
    draw(sample)
  }

  // ── drawing ────────────────────────────────────────────────────────────────
  function drawPreview(type: boolean) {
    const box = lensPreview(linesFor(SAMPLE_VIEW, s), { size: 'compact', type, caption: `Sample cue · ${presetLabel(s)}` })
    box.className += ` ${lensClasses(s)}`
    render(preview, box)
  }

  function control(row: Row): HTMLElement {
    const v = getAt(s, row.key)
    const locked = s.locked
    if (row.kind === 'switch') {
      const box = h('input', { type: 'checkbox', role: 'switch', 'aria-label': row.label, class: 'ph-switch' })
      box.checked = v === true
      box.disabled = locked
      box.addEventListener('change', () => change(withValue(s, row.key, box.checked)))
      return box
    }
    if (row.kind === 'number') {
      const which = row.key.endsWith('min_wpm') ? 'min' : 'max'
      const input = h('input', { type: 'number', inputmode: 'numeric', min: '60', max: '250', class: 'ph-secs', 'aria-label': row.label, value: String(v) })
      input.disabled = locked
      input.addEventListener('change', () => change(withPace(s, which, Number(input.value)), false))
      return input
    }
    if (row.kind === 'words') {
      const input = h('input', { type: 'text', placeholder: 'e.g. basically, kind of', 'aria-label': row.label, value: (v as string[]).join(', '), autocomplete: 'off' })
      input.disabled = locked
      input.addEventListener('change', () => change(withValue(s, row.key, parseFillers(input.value)), false))
      return input
    }
    const opts = optionsFor(row, v)
    // Short choices as a segmented control; long ones as a menu.
    if (opts.length <= 4 && opts.every(o => o.label.length <= 12)) {
      return h(
        'div',
        { class: 'ph-seg', role: 'radiogroup', 'aria-label': row.label },
        opts.map(o => {
          const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(o.value === v), class: o.value === v ? 'on' : '' }, o.label)
          b.disabled = locked
          b.addEventListener('click', () => change(withValue(s, row.key, o.value as Value)))
          return b
        }),
      )
    }
    const sel = h('select', { 'aria-label': row.label }, opts.map(o => h('option', { value: String(o.value) }, o.label)))
    sel.value = String(v)
    sel.disabled = locked
    sel.addEventListener('change', () => {
      const o = opts.find(x => String(x.value) === sel.value)
      if (o) change(withValue(s, row.key, o.value as Value))
    })
    return sel
  }

  function rowEl(row: Row) {
    const help = row.key.startsWith('timing.warn_') && !c.talk.time_limit_s ? 'Needs a time limit: set one under Team.' : row.help
    const wide = row.kind === 'words' || (row.kind === 'choice' && !(optionsFor(row, getAt(s, row.key)).length <= 4 && optionsFor(row, getAt(s, row.key)).every(o => o.label.length <= 12)))
    return h(
      'div',
      { class: `ph-set-row${wide ? ' wide' : ''}` },
      h('div', { class: 'ph-set-text' }, h('span', { class: 'ph-set-label' }, isChanged(s, row.key) && h('span', { class: 'ph-set-dot', title: 'Changed from the preset' }), row.label), h('span', { class: 'ph-muted' }, help)),
      control(row),
    )
  }

  function groupEl(g: Group, label: string) {
    const n = groupChanges(s, g)
    const d = h(
      'details',
      { class: 'ph-card ph-set-group' },
      h('summary', null, h('span', null, label), h('span', { class: 'ph-muted' }, n ? plural(n, 'change') : '')),
      ROWS.filter(r => r.group === g).map(rowEl),
      h('button', { class: 'ph-small', disabled: s.locked || n === 0, onclick: () => change(resetGroup(s, g)) }, icon('RotateCcw', 14), `Reset ${label.toLowerCase()} to preset`),
    )
    d.open = open.has(g)
    d.addEventListener('toggle', () => (d.open ? open.add(g) : open.delete(g)))
    return d
  }

  function lockEl() {
    const box = h('input', { type: 'checkbox', role: 'switch', class: 'ph-switch', 'aria-label': 'Lock for pitch day' })
    box.checked = s.locked
    box.addEventListener('change', () => {
      if (box.checked) return void change(setLocked(s, true), false)
      // Unlocking asks once: pitch-day changes are the risky ones.
      box.checked = true
      confirmUnlock = true
      draw(false)
    })
    return h(
      'div',
      { class: 'ph-card ph-grid' },
      h(
        'div',
        { class: 'ph-set-row' },
        h('div', { class: 'ph-set-text' }, h('span', { class: 'ph-set-label' }, icon(s.locked ? 'Lock' : 'LockOpen', 15), 'Lock for pitch day'), h('span', { class: 'ph-muted' }, s.locked ? 'Read-only, so nothing changes by accident.' : 'Makes every row read-only until you unlock.')),
        box,
      ),
      confirmUnlock &&
        h(
          'div',
          { class: 'ph-readback' },
          h('strong', null, 'Unlock the settings?'),
          h('p', { class: 'ph-muted' }, 'Changes apply at the next Start.'),
          h('div', { class: 'ph-btns' }, h('button', { class: 'primary', onclick: () => ((confirmUnlock = false), change(setLocked(s, false), false)) }, 'Unlock'), h('button', { onclick: () => ((confirmUnlock = false), draw(false)) }, 'Keep locked')),
        ),
    )
  }

  function showToast(text: string, undo: () => void) {
    // Outside .ph-main: its screens animate a transform, which would pin a fixed toast to them.
    if (!toast.isConnected) {
      ;(body.closest('#phone') ?? document.body).appendChild(toast)
      addEventListener('hashchange', () => toast.remove(), { once: true })
    }
    render(toast, h('span', null, text), h('button', { onclick: () => ((toast.hidden = true), undo()) }, icon('Undo2', 14), 'Undo'))
    toast.hidden = false
    const shown = toast.firstChild
    setTimeout(() => toast.firstChild === shown && (toast.hidden = true), 8000)
  }

  function draw(sample: boolean) {
    drawPreview(sample)
    const active = activePreset(s)
    const defMsg = h('p', { class: 'ph-ok', role: 'status' })
    render(
      content,
      h('div', { class: 'ph-row' }, h('strong', { class: 'ph-set-head' }, presetLabel(s)), saveState),
      h(
        'div',
        { class: 'ph-presets', role: 'radiogroup', 'aria-label': 'Preset' },
        (Object.keys(PRESETS) as PresetName[]).map(name => {
          const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(active === name), class: `ph-preset${active === name ? ' on' : ''}` }, h('strong', null, PRESETS[name].label), h('span', null, PRESETS[name].blurb))
          b.disabled = s.locked
          b.addEventListener('click', () => change(applyPreset(s, name)))
          return b
        }),
      ),
      active === 'custom' && h('p', { class: 'ph-muted' }, `Custom: ${presetLabel(s)}. The dots show what you changed.`),
      lockEl(),
      GROUPS.filter(g => g.id !== 'review').map(g => groupEl(g.id, g.label)),
      h('details', { class: 'ph-more' }, h('summary', null, 'More'), groupEl('review', 'Review')),
      h(
        'div',
        { class: 'ph-btns' },
        h(
          'button',
          {
            onclick: async () => {
              defMsg.textContent = ''
              try {
                await c.api.putDefaultSettings({ ...s, locked: false })
                defMsg.textContent = 'Saved as your default for new pitches.'
              } catch (err) {
                defMsg.className = 'ph-warn-text'
                defMsg.textContent = err instanceof ApiError ? err.message : 'Couldn’t save your default.'
              }
            },
          },
          'Save as my default',
        ),
        h(
          'button',
          {
            disabled: s.locked,
            onclick: () => {
              const before = s
              change(resetAll(s))
              showToast(`Reset to ${presetLabel(s)}.`, () => change(before))
            },
          },
          icon('RotateCcw', 15),
          'Reset all',
        ),
      ),
      defMsg,
    )
  }

  render(body, preview, content)
  draw(true)
}
