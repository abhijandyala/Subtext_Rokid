// The phone's design system: small building blocks for every screen (see DESIGN.md). Black page, one green,
// the 3D glasses on top (hero.ts), the screen's job in a black bottom sheet. Each block is plain DOM (h()),
// styled by one stylesheet injected once (id 'ph-ui-style'). Colours come from the tokens on #phone
// (phone.ts injectStyles); every var() here has a fallback so a block also works outside #phone.
import { h } from './dom'
import { icon, type IconName } from './icons'
import { layerIn, layerOut, MOTION_CSS } from './motion'

/** Anything h() takes as a child. */
export type Kid = Node | string | number | false | null | undefined | Kid[]
type Click = (e: MouseEvent) => void

/** Inject the design system's stylesheet (once). Called by every block, so screens needn't. */
export function ensureUiStyles(): void {
  if (typeof document === 'undefined' || document.getElementById('ph-ui-style')) return
  const style = document.createElement('style')
  style.id = 'ph-ui-style'
  style.textContent = CSS
  document.head.appendChild(style)
}

/**
 * A whole screen: [topBar], [glassesHero], sheet(...). Fills the viewport; the hero floats in the free
 * space above the sheet and the sheet sits on the bottom edge. Long content just grows the sheet and the
 * page scrolls. Use one per screen, as the only thing rendered into main.
 */
export function page(...children: Kid[]): HTMLDivElement {
  ensureUiStyles()
  return h('div', { class: 'ui-screen' }, children)
}

/** The bottom sheet: black surface, rounded top corners, safe-area padding. Holds the screen's job. */
export function sheet(...children: Kid[]): HTMLElement {
  ensureUiStyles()
  return h('section', { class: 'ui-sheet' }, children)
}

/** The screen's title: 2 to 4 words ("Connect to your laptop"). One per screen, first in the sheet. */
export function screenTitle(text: string): HTMLHeadingElement {
  ensureUiStyles()
  return h('h1', { class: 'ui-title' }, text)
}

/** The one line under the title that says what this screen is for. At most one per screen. */
export function oneLiner(...text: Kid[]): HTMLParagraphElement {
  ensureUiStyles()
  return h('p', { class: 'ui-oneliner' }, text)
}

/** An empty message line for a field: set its textContent to show a short error under the field. */
export function fieldMessage(): HTMLParagraphElement {
  ensureUiStyles()
  return h('p', { class: 'ui-field-msg', role: 'alert' })
}

let fieldIds = 0
/**
 * A labelled input: the label above, the input, then `message` (from fieldMessage()) for a one-line error.
 * The field turns red while its message has text.
 */
export function field(label: string, input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, message?: HTMLElement | null): HTMLDivElement {
  ensureUiStyles()
  if (!input.id) input.id = `ui-field-${++fieldIds}`
  const el = h('div', { class: 'ui-field' }, h('label', { class: 'ui-field-label', for: input.id }, label), input, message ?? null)
  if (message) {
    if (!message.id) message.id = `${input.id}-msg`
    input.setAttribute('aria-describedby', message.id)
    const sync = () => {
      const bad = !!message.textContent
      el.classList.toggle('invalid', bad)
      if (bad) input.setAttribute('aria-invalid', 'true')
      else input.removeAttribute('aria-invalid')
    }
    if (typeof MutationObserver !== 'undefined') new MutationObserver(sync).observe(message, { childList: true, characterData: true, subtree: true })
  }
  return el
}

/** The screen's one main action: a full-width green pill, text only. Keeps the `primary` class (design hooks use it). */
export function primaryButton(label: Kid, onclick?: Click, opts: { disabled?: boolean } = {}): HTMLButtonElement {
  ensureUiStyles()
  return h('button', { type: 'button', class: 'primary ui-primary', onclick, disabled: opts.disabled }, label)
}

/** A quiet secondary action: text only (e.g. "Forget this laptop"). danger: red, for destructive ones. */
export function textButton(label: Kid, onclick?: Click, opts: { danger?: boolean } = {}): HTMLButtonElement {
  ensureUiStyles()
  return h('button', { type: 'button', class: `ui-textbtn${opts.danger ? ' danger' : ''}`, onclick }, label)
}

/** A round icon-only button with an aria-label. `action`: a click handler, or an href (renders a link). */
export function iconButton(name: IconName, ariaLabel: string, action: Click | string): HTMLButtonElement | HTMLAnchorElement {
  ensureUiStyles()
  if (typeof action === 'string') return h('a', { class: 'ui-icon', href: action, 'aria-label': ariaLabel, title: ariaLabel }, icon(name, 22))
  return h('button', { type: 'button', class: 'ui-icon', 'aria-label': ariaLabel, title: ariaLabel, onclick: action }, icon(name, 22))
}

export interface TopBarOptions {
  /** Where the back chevron goes (omit on Home). */
  back?: string
  /** The back link's accessible name (default "Back"). */
  backLabel?: string
  /** One or two icon buttons on the right (iconButton, overflowMenu). */
  actions?: Kid[]
}

/** The top row: a back chevron on the left, at most two icon buttons on the right. No brand, no status text. */
export function topBar(opts: TopBarOptions = {}): HTMLElement {
  ensureUiStyles()
  return h(
    'div',
    { class: 'ui-topbar' },
    opts.back ? iconButton('ChevronLeft', opts.backLabel ?? 'Back', opts.back) : h('span', { class: 'ui-topbar-gap' }),
    h('div', { class: 'ui-topbar-actions' }, opts.actions ?? null),
  )
}

export interface MenuItem {
  label: string
  /** A link (closes the menu as it goes)... */
  href?: string
  /** ...or an action (the menu closes first). */
  onclick?: () => void
  /** Red, for destructive items. */
  danger?: boolean
  /** A small count after the label (e.g. facts that disagree). */
  badge?: string | number | null
}

/**
 * A "more" (...) icon button that opens a small sheet of items: everything that's reachable but not this
 * screen's job (phone check, team, delete, past pitches). Falsy items are skipped.
 */
export function overflowMenu(items: Array<MenuItem | null | undefined | false>, opts: { label?: string; icon?: IconName } = {}): HTMLButtonElement {
  ensureUiStyles()
  const label = opts.label ?? 'More'
  const btn = h('button', { type: 'button', class: 'ui-icon', 'aria-label': label, title: label, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, icon(opts.icon ?? 'Ellipsis', 22))
  btn.addEventListener('click', () => openMenu(btn, items.filter((i): i is MenuItem => !!i), label))
  return btn
}

function openMenu(btn: HTMLButtonElement, items: MenuItem[], label: string) {
  const host = btn.closest('#phone') ?? document.body
  let layer: HTMLElement | null = null
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
  function close() {
    if (!layer) return
    // Slides back down; it stops taking taps at once.
    void layerOut(layer, backdrop, panel)
    layer = null
    btn.setAttribute('aria-expanded', 'false')
    removeEventListener('hashchange', close)
    document.removeEventListener('keydown', onKey)
    if (btn.isConnected) btn.focus()
  }
  const entry = (it: MenuItem) => {
    const body = [h('span', { class: 'ui-menu-label' }, it.label), it.badge ? h('span', { class: 'ui-badge' }, String(it.badge)) : null]
    const cls = `ui-menu-item${it.danger ? ' danger' : ''}`
    if (it.href) return h('a', { class: cls, role: 'menuitem', href: it.href, onclick: () => setTimeout(close, 0) }, body)
    return h('button', { type: 'button', class: cls, role: 'menuitem', onclick: () => (close(), it.onclick?.()) }, body)
  }
  const panel = h('div', { class: 'ui-menu', role: 'menu', 'aria-label': label }, items.map(entry), h('button', { type: 'button', class: 'ui-menu-item ui-menu-cancel', onclick: close }, 'Cancel'))
  const backdrop = h('div', { class: 'ui-menu-backdrop', onclick: close })
  layer = h('div', { class: 'ui-menu-layer' }, backdrop, panel)
  host.appendChild(layer)
  layerIn(backdrop, panel)
  btn.setAttribute('aria-expanded', 'true')
  addEventListener('hashchange', close)
  document.addEventListener('keydown', onKey)
  panel.querySelector<HTMLElement>('[role=menuitem]')?.focus()
}

export interface RowOptions {
  title: Kid
  /** One muted line under the title. */
  sub?: Kid
  href?: string
  onclick?: Click
  /** Before the text: a picture that is content (a page thumbnail), never a decorative icon. */
  leading?: Kid
  /** After the text; default a chevron when the row goes somewhere. Pass null for nothing. */
  trailing?: Kid
  danger?: boolean
}

/** A list row: title, one muted line, chevron. A link (href), a button (onclick), or plain. Put rows in list(). */
export function row(o: RowOptions): HTMLElement {
  ensureUiStyles()
  const goes = !!(o.href || o.onclick)
  const body = [
    o.leading !== undefined && o.leading !== null ? h('span', { class: 'ui-row-lead' }, o.leading) : null,
    h('span', { class: 'ui-row-text' }, h('span', { class: 'ui-row-title' }, o.title), o.sub !== undefined && o.sub !== null && o.sub !== false ? h('span', { class: 'ui-row-sub' }, o.sub) : null),
    o.trailing !== undefined ? o.trailing : goes ? h('span', { class: 'ui-row-chev' }, icon('ChevronRight', 18)) : null,
  ]
  const cls = `ui-row${o.danger ? ' danger' : ''}`
  if (o.href) return h('a', { class: cls, href: o.href }, body)
  if (o.onclick) return h('button', { type: 'button', class: cls, onclick: o.onclick }, body)
  return h('div', { class: cls }, body)
}

/** Rows with hairlines between them. */
export function list(...rows: Kid[]): HTMLDivElement {
  ensureUiStyles()
  return h('div', { class: 'ui-list' }, rows)
}

export interface Step {
  label: string
  href: string
  state: 'done' | 'current' | 'todo'
  /** A shorter label shown while it isn't the current step ("Learned"); the full label stays its name. */
  short?: string
  /** A small count on the step (e.g. facts that disagree, on Start). */
  badge?: string | number | null
}

/**
 * The pitch's path (Deck, What it learned, Start) as bars with labels; each is a link. The step you're on is
 * the big one: a wider column, a taller green bar and a 16 px label; the others shrink to short bars with small
 * muted labels. Every column is at least as wide as its label (nothing is cut off at 320 px); the current one
 * takes most of the spare width. On a step change motion.ts glides the bars and labels to their new places.
 */
export function stepper(steps: Step[], ariaLabel = 'Steps'): HTMLElement {
  ensureUiStyles()
  const cols = steps.map(s => (s.state === 'current' ? 'minmax(max-content, 2.4fr)' : 'minmax(max-content, 1fr)')).join(' ')
  return h(
    'nav',
    { class: 'ui-stepper', 'aria-label': ariaLabel },
    h(
      'ol',
      { style: `grid-template-columns: ${cols}` },
      steps.map(s =>
        h(
          'li',
          null,
          h(
            'a',
            { class: `ui-step ${s.state}`, href: s.href, 'aria-current': s.state === 'current' ? 'step' : null },
            h('span', { class: 'ui-step-bar', 'aria-hidden': 'true' }),
            h(
              'span',
              { class: 'ui-step-label' },
              s.short ? [h('span', { class: 'ui-step-full' }, s.label), h('span', { class: 'ui-step-short', 'aria-hidden': 'true' }, s.short)] : s.label,
              s.badge ? h('span', { class: 'ui-badge' }, String(s.badge)) : null,
            ),
          ),
        ),
      ),
    ),
  )
}

export interface EmptyStateOptions {
  /** 2 to 4 words ("Laptop offline"). */
  title: string
  /** One line: what to do ("Check the laptop is on this Wi-Fi."). */
  line?: Kid
  /** One action: a ready element, or a label with a handler or href (drawn as the primary button / a link). */
  action?: HTMLElement | { label: string; onclick?: Click; href?: string } | null
}

/** Errors and empty lists: a short title, one line, one action. */
export function emptyState(o: EmptyStateOptions): HTMLDivElement {
  ensureUiStyles()
  const a = o.action
  const action = !a ? null : a instanceof HTMLElement ? a : a.href ? h('a', { class: 'ui-primary-link', href: a.href }, a.label) : primaryButton(a.label, a.onclick)
  return h(
    'div',
    { class: 'ui-empty' },
    h('p', { class: 'ui-empty-title' }, o.title),
    o.line !== undefined && o.line !== null ? h('p', { class: 'ui-empty-line' }, o.line) : null,
    action && h('div', { class: 'ui-empty-action' }, action),
  )
}

export type Tone = 'ok' | 'warn' | 'off' | 'danger' | 'neutral'

/** A tiny status pill with a dot ("Offline", "Saved"). Status is a pill or a dot, never a sentence. */
export function pill(text: string, tone: Tone = 'neutral'): HTMLSpanElement {
  ensureUiStyles()
  return h('span', { class: `ui-pill ${tone}` }, text)
}

/** A one-line notice (a flash after an action, a link error). role=status; danger/warn use role=alert. */
export function note(text: Kid, tone: Tone = 'neutral'): HTMLParagraphElement {
  ensureUiStyles()
  // Made empty, it's a slot for a message set later (an error after a tap): that drops in when it arrives.
  const live = text === '' || text === null || text === undefined || text === false
  return h('p', { class: `ui-note ${tone}${live ? ' ui-note--live' : ''}`, role: tone === 'danger' || tone === 'warn' ? 'alert' : 'status' }, text)
}

/** An (i) that folds out one extra line: for a sentence that must exist but needn't be read every time. */
export function info(text: Kid, label = 'More info'): HTMLDetailsElement {
  ensureUiStyles()
  return h('details', { class: 'ui-info' }, h('summary', { 'aria-label': label, title: label }, icon('Info', 18)), h('p', null, text))
}

/** Stack the sheet's buttons: the primary, then any text buttons, centred. */
export function actions(...buttons: Kid[]): HTMLDivElement {
  ensureUiStyles()
  return h('div', { class: 'ui-actions' }, buttons)
}

// Tokens (phone.ts sets them on #phone): --bg #000 · --sheet #0c0f0e · --surface-2 #151917 · --line ·
// --text #f2f5f3 · --muted #8b938d · --faint #5d655f · --hud (the green) #4dff88 · --warn (amber, status
// dots only) · --danger (red: delete, end, errors).
const CSS = `
  .ui-screen { display: flex; flex-direction: column; min-height: 100vh; min-height: 100dvh; box-sizing: border-box; padding-top: env(safe-area-inset-top); }
  .ui-screen > .ui-hero--large { margin: auto auto 0; }
  /* The held glasses fill the space between the top bar and the sheet, the hand and glasses in its middle. */
  .ui-screen > .ui-hero--held, .ui-screen > .ui-hero--laptop { flex: 1 1 auto; margin: 0; }
  .ui-screen > .ui-hero--large + .ui-sheet { margin-top: auto; }
  .ui-sheet { margin-top: auto; display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); box-sizing: border-box; background: var(--sheet, #0c0f0e);
    border-radius: 28px 28px 0 0; border-top: 1px solid rgba(255,255,255,0.07); padding: 26px 20px calc(22px + env(safe-area-inset-bottom)); }
  .ui-sheet > * { margin: 0; }
  .ui-title { margin: 0; font-size: 26px; line-height: 1.15; font-weight: 600; letter-spacing: -0.03em; color: var(--text, #f2f5f3); }
  .ui-oneliner { margin: -6px 0 2px; font-size: 15px; line-height: 1.4; color: var(--muted, #8b938d); }
  .ui-oneliner code { font-size: 13px; }

  /* Fields */
  .ui-field { display: grid; gap: 6px; }
  .ui-field-label { font-size: 13px; font-weight: 500; color: var(--muted, #8b938d); }
  #phone .ui-field input, #phone .ui-field textarea, #phone .ui-field select { width: 100%; box-sizing: border-box; min-height: 50px; padding: 0 14px; border-radius: 14px;
    background: var(--surface-2, #151917); border: 1px solid rgba(255,255,255,0.06); color: var(--text, #f2f5f3); font: inherit; font-size: 16px; box-shadow: none; }
  #phone .ui-field textarea { padding: 12px 14px; }
  #phone .ui-field input:focus, #phone .ui-field textarea:focus, #phone .ui-field select:focus { outline: none; border-color: rgba(77,255,136,0.55); box-shadow: 0 0 0 3px rgba(77,255,136,0.12); }
  #phone .ui-field.invalid input, #phone .ui-field.invalid textarea { border-color: rgba(255,143,133,0.6); }
  .ui-field-msg { margin: 0; font-size: 13px; line-height: 1.35; color: var(--danger, #ff8f85); }
  .ui-field-msg:empty { display: none; }

  /* Buttons */
  #phone button.ui-primary { width: 100%; min-height: 52px; padding: 0 22px; border-radius: 999px; border: 0; background: var(--hud, #4dff88); color: #000;
    font-size: 16px; font-weight: 600; letter-spacing: -0.01em; box-shadow: 0 12px 32px -16px rgba(77,255,136,0.7); display: inline-flex; align-items: center; justify-content: center; gap: 8px; cursor: pointer; }
  #phone button.ui-primary:disabled { opacity: .45; box-shadow: none; }
  #phone a.ui-primary-link { display: inline-flex; align-items: center; justify-content: center; width: 100%; box-sizing: border-box; min-height: 52px; gap: 8px; font-size: 16px; padding: 0 22px; border-radius: 999px; background: var(--hud, #4dff88); color: #000; font-weight: 600; text-decoration: none; }
  #phone button.ui-textbtn { justify-self: center; min-height: 40px; padding: 0 10px; border: 0; border-radius: 10px; background: none; box-shadow: none; color: var(--muted, #8b938d);
    font-size: 14px; font-weight: 500; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
  #phone button.ui-textbtn.danger { color: var(--danger, #ff8f85); }
  #phone .ui-icon { flex: none; width: 40px; height: 40px; min-height: 40px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--text, #f2f5f3);
    display: inline-grid; place-items: center; text-decoration: none; box-shadow: none; cursor: pointer; }
  #phone .ui-icon:active, #phone .ui-icon[aria-expanded=true] { background: rgba(255,255,255,0.08); }
  .ui-icon .ph-ic { vertical-align: 0; }
  #phone :focus-visible { outline: 2px solid rgba(77,255,136,0.7); outline-offset: 2px; }
  .ui-actions { display: grid; gap: 4px; justify-items: stretch; }
  .ui-actions > .ui-textbtn { justify-self: center; }

  /* Top bar */
  .ui-topbar { display: flex; align-items: center; justify-content: space-between; min-height: 52px; padding: 6px 8px 0; box-sizing: border-box; }
  .ui-topbar-gap { width: 40px; }
  .ui-topbar-actions { display: flex; gap: 2px; margin-left: auto; }

  /* Overflow menu: a small sheet from the bottom (it slides up and the backdrop fades: motion.ts layerIn) */
  .ui-menu-layer { position: fixed; inset: 0; z-index: 30; }
  .ui-menu-backdrop { position: absolute; inset: 0; background: rgba(0,0,0,0.6); }
  .ui-menu { position: absolute; left: 0; right: 0; bottom: 0; max-width: 520px; margin: 0 auto; display: grid; gap: 2px; box-sizing: border-box;
    background: #111413; border-radius: 24px 24px 0 0; border-top: 1px solid rgba(255,255,255,0.08); padding: 10px 10px calc(12px + env(safe-area-inset-bottom));
    font-family: 'Inter Variable', -apple-system, system-ui, sans-serif; }
  .ui-menu::before { content: ''; justify-self: center; width: 36px; height: 4px; border-radius: 2px; background: rgba(255,255,255,0.18); margin: 0 0 8px; }
  #phone .ui-menu-item { display: flex; align-items: center; gap: 12px; width: 100%; box-sizing: border-box; min-height: 52px; padding: 0 14px; border: 0; border-radius: 14px; background: none; box-shadow: none;
    color: var(--text, #f2f5f3); font: inherit; font-size: 16px; font-weight: 500; text-align: left; text-decoration: none; cursor: pointer; justify-content: flex-start; }
  #phone .ui-menu-item:active, #phone .ui-menu-item:focus-visible { background: rgba(255,255,255,0.06); outline: none; }
  #phone .ui-menu-item.danger { color: var(--danger, #ff8f85); }
  #phone .ui-menu-cancel { justify-content: center; color: var(--muted, #8b938d); margin-top: 4px; }
  .ui-menu-label { flex: 1; min-width: 0; }

  /* Rows */
  .ui-list { display: grid; }
  .ui-list > * + * { box-shadow: inset 0 1px 0 var(--line, rgba(255,255,255,0.08)); }
  #phone .ui-row { display: flex; align-items: center; gap: 14px; width: 100%; min-height: 60px; padding: 12px 2px; box-sizing: border-box; border: 0; border-radius: 0; background: none;
    color: var(--text, #f2f5f3); font: inherit; font-weight: 400; text-align: left; text-decoration: none; justify-content: flex-start; cursor: pointer; }
  #phone div.ui-row { cursor: default; }
  .ui-row-text { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .ui-row-title { font-size: 16px; font-weight: 550; letter-spacing: -0.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ui-row-sub { font-size: 13px; color: var(--muted, #8b938d); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ui-row.danger .ui-row-title { color: var(--danger, #ff8f85); }
  .ui-row-lead { flex: none; display: grid; place-items: center; color: var(--muted, #8b938d); }
  .ui-row-chev { flex: none; color: var(--faint, #5d655f); display: grid; }

  /* Stepper */
  /* The current step is the big one (wider column, 6 px bar, 16 px label); the others are short bars with
     13 px muted labels. The bars sit in one 6 px row, so the thin ones line up with the thick one's middle. */
  .ui-stepper ol { list-style: none; margin: 0; padding: 0; display: grid; column-gap: 14px; align-items: start; }
  .ui-stepper li { min-width: 0; }
  #phone a.ui-step { display: grid; grid-template-rows: 6px auto; row-gap: 9px; padding: 6px 0 4px; color: var(--muted, #8b938d); text-decoration: none;
    font-size: 13px; font-weight: 500; letter-spacing: -0.005em; line-height: 20px; }
  .ui-step-bar { align-self: center; height: 4px; border-radius: 2px; background: rgba(255,255,255,0.12); }
  .ui-step.done .ui-step-bar { background: rgba(77,255,136,0.45); }
  .ui-step.current .ui-step-bar { height: 6px; border-radius: 3px; background: var(--hud, #4dff88); box-shadow: 0 0 12px rgba(77,255,136,0.55); }
  #phone a.ui-step.current { color: var(--text, #f2f5f3); font-size: 16px; font-weight: 600; letter-spacing: -0.015em; }
  .ui-step-label { justify-self: start; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
  /* A step with a short label shows it while it isn't current; the full label is still read out. */
  .ui-step-short { display: none; }
  .ui-step:not(.current) .ui-step-short { display: inline; }
  .ui-step:not(.current) .ui-step-full { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .ui-badge { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px; box-sizing: border-box; border-radius: 9px; background: var(--hud, #4dff88); color: #000; font-size: 11px; font-weight: 700; }

  /* Empty and error states */
  .ui-empty { display: grid; justify-items: center; text-align: center; gap: 6px; padding: 20px 8px 6px; }
  .ui-sheet > .ui-empty { padding-left: 0; padding-right: 0; }
  .ui-empty-title { margin: 0; font-size: 19px; font-weight: 600; letter-spacing: -0.02em; color: var(--text, #f2f5f3); }
  .ui-empty-line { margin: 0; font-size: 14px; color: var(--muted, #8b938d); max-width: 32ch; }
  .ui-empty-action { margin-top: 14px; width: 100%; display: grid; justify-items: center; }

  /* Pills, notes, info */
  .ui-pill { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 10px; box-sizing: border-box; border-radius: 999px; background: rgba(255,255,255,0.07);
    font-size: 12px; font-weight: 500; color: var(--muted, #8b938d); white-space: nowrap; }
  .ui-pill::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .ui-pill.ok { color: var(--hud, #4dff88); } .ui-pill.warn { color: var(--warn, #f3c969); } .ui-pill.danger { color: var(--danger, #ff8f85); } .ui-pill.off { color: var(--faint, #5d655f); }
  .ui-note { margin: 0; font-size: 14px; line-height: 1.4; color: var(--muted, #8b938d); }
  .ui-note.ok { color: var(--hud, #4dff88); } .ui-note.warn { color: var(--warn, #f3c969); } .ui-note.danger { color: var(--danger, #ff8f85); }
  .ui-note:empty { display: none; }
  .ui-info { display: inline-block; }
  .ui-info summary { list-style: none; display: inline-grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; color: var(--muted, #8b938d); cursor: pointer; }
  .ui-info summary::-webkit-details-marker { display: none; }
  .ui-info[open] summary { color: var(--text, #f2f5f3); }
  .ui-info p { margin: 4px 0 0; font-size: 13px; color: var(--muted, #8b938d); }

  /* The glasses hero (hero.ts). --pill: the strip kept at the bottom for the status pill (0 without one). */
  .ui-hero { position: relative; flex: none; --pill: 0px; }
  .ui-hero--large { width: 100%; height: 220px; }
  .ui-hero--small { display: inline-block; width: 96px; height: 64px; vertical-align: middle; }
  .ui-hero--held { height: auto; min-height: clamp(220px, 36vh, 300px); }
  /* A laptop behind the glasses needs more room: it takes the free space, like the held pose. */
  .ui-hero--laptop { height: auto; min-height: clamp(250px, 38vh, 330px); }
  /* One pill under the glasses (status + statusLabel): where Home's "Glasses ready" pill sits. */
  .ui-hero--pill { --pill: 46px; }
  .ui-hero--large.ui-hero--pill:not(.ui-hero--held):not(.ui-hero--laptop) { height: calc(220px + var(--pill)); }
  .ui-hero--held.ui-hero--pill { min-height: calc(clamp(220px, 36vh, 300px) + var(--pill)); }
  .ui-hero--laptop.ui-hero--pill { min-height: calc(clamp(250px, 38vh, 330px) + var(--pill)); }
  .ui-hero-pill { position: absolute; left: 0; right: 0; bottom: 14px; height: 32px; display: flex; align-items: center; justify-content: center; pointer-events: none; }
  /* The laptop scene is drawn at most 340 px tall, centred in a taller hero, with its pill right under it. */
  .ui-hero--laptop .ui-hero-canvas { top: max(0px, (100% - var(--pill) - 340px) / 2); height: min(340px, 100% - var(--pill)); }
  .ui-hero--laptop .ui-hero-pill { bottom: calc(14px + max(0px, (100% - var(--pill) - 340px) / 2)); }
  /* The held pose's arm runs off the canvas: fade it out at the bottom and left instead of a hard cut. */
  .ui-hero--held .ui-hero-canvas { -webkit-mask-image: linear-gradient(#000 70%, transparent 98%), linear-gradient(to right, transparent 1%, #000 20%); -webkit-mask-composite: source-in; mask-image: linear-gradient(#000 70%, transparent 98%), linear-gradient(to right, transparent 1%, #000 20%); mask-composite: intersect; }
  /* With the laptop the arm still fades at the left, but sooner, so the laptop's edges stay whole. */
  .ui-hero--held.ui-hero--laptop .ui-hero-canvas { -webkit-mask-image: linear-gradient(#000 78%, transparent 99%), linear-gradient(to right, transparent 0%, #000 13%); mask-image: linear-gradient(#000 78%, transparent 99%), linear-gradient(to right, transparent 0%, #000 13%); }
  .ui-hero-canvas, .ui-hero-svg { position: absolute; left: 0; top: 0; width: 100%; height: calc(100% - var(--pill)); display: block; }
  /* Until the first 3D frame only the glow shows, then the canvas fades in. The drawing (--flat) is a fallback
     only: no WebGL, or no 3D frame after several seconds; if the 3D then arrives, the two cross-fade. */
  .ui-hero-canvas { opacity: 0; transition: opacity .3s ease; }
  .ui-hero-svg { opacity: 0; transition: opacity .3s ease; }
  .ui-hero--large .ui-hero-svg { left: 14%; top: 18%; width: 72%; height: calc(64% - var(--pill)); }
  .ui-hero--laptop .ui-hero-svg { left: 8%; top: 6%; width: 84%; height: calc(88% - var(--pill)); }
  .ui-hero--flat .ui-hero-svg { opacity: 1; }
  .ui-hero--3d .ui-hero-canvas { opacity: 1; }
  .ui-hero--instant .ui-hero-canvas, .ui-hero--instant .ui-hero-svg { transition: none; }
  .ui-hero--3d .ui-hero-svg { opacity: 0; }
  .ui-hero-glow { position: absolute; left: 50%; bottom: calc(8% + var(--pill)); width: 64%; height: 24%; transform: translateX(-50%); border-radius: 50%; pointer-events: none;
    background: radial-gradient(closest-side, rgba(77,255,136,0.24), rgba(77,255,136,0.07) 55%, transparent); filter: blur(8px); }
  .ui-hero--small .ui-hero-glow { bottom: 2%; filter: blur(4px); }
  /* Held up in the air there's no floor: the glow is a soft light behind the glasses instead. */
  .ui-hero--held .ui-hero-glow { bottom: auto; top: 50%; left: 64%; width: 62%; height: 40%; transform: translate(-50%, -50%);
    background: radial-gradient(closest-side, rgba(77,255,136,0.13), rgba(77,255,136,0.045) 60%, transparent); filter: blur(22px); opacity: 0; transition: opacity .3s ease; }
  .ui-hero--held.ui-hero--3d .ui-hero-glow { opacity: 1; }
  /* With the laptop the glow is the screen's light on the dark around it: wide, faint, behind the laptop. */
  .ui-hero--laptop .ui-hero-glow { bottom: auto; top: calc((100% - var(--pill)) * 0.45); left: 52%; width: 86%; height: 56%; transform: translate(-50%, -50%);
    background: radial-gradient(closest-side, rgba(77,255,136,0.09), rgba(77,255,136,0.03) 60%, transparent); filter: blur(26px); opacity: 0; transition: opacity .3s ease; }
  .ui-hero--laptop.ui-hero--3d .ui-hero-glow { opacity: 1; }
  /* The wordmark backdrop: a big quiet "Subtext" behind the glasses, a little wider than the screen. */
  .ui-hero-wordmark { position: absolute; left: 50%; top: 27%; width: calc(100% - 28px); height: auto; transform: translate(-50%, -50%); pointer-events: none; overflow: visible;
    opacity: 0; transition: opacity .6s ease; }
  .ui-hero-wordmark--in { opacity: 1; }

  @media (prefers-reduced-motion: reduce) { .ui-hero-canvas, .ui-hero-svg, .ui-hero-wordmark { transition: none; } }

  /* Motion (motion.ts): tokens, the snapshot / reduced-motion switches, notes dropping in. */
  ${MOTION_CSS}
`
