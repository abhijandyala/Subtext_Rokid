// The way into the Script screen (script-screen.ts) from other screens: What it learned has a row for it,
// Settings a quiet link under "Next line on the lens". Kept apart from the screen so those screens don't
// load it. `back` is the screen to return to (its full hash), so the Script screen's back arrow goes there.
import { h } from './dom'
import { icon } from './icons'

/** #/talk/<id>/script, returning to `back`. */
export function scriptHref(talkId: string, back: string): string {
  return `#/talk/${encodeURIComponent(talkId)}/script?back=${encodeURIComponent(back)}`
}

/** Where the Script screen's back arrow goes: `back` if it is a screen of this pitch, else What it learned. */
export function scriptBack(talkId: string, back: string | null): string {
  const path = `#/talk/${encodeURIComponent(talkId)}`
  return back && (back === path || back.startsWith(`${path}/`) || back.startsWith(`${path}?`)) && !back.startsWith(`${path}/script`) ? back : `${path}/outline`
}

/** What a back target is called (the back arrow's accessible name). */
export function scriptBackLabel(back: string): string {
  const tab = back.split('?')[0].split('/')[3] ?? ''
  return tab === 'settings' ? 'Glasses settings' : tab === 'start' ? 'Start' : tab === 'material' ? 'Deck' : 'What it learned'
}

/** The row on What it learned: "Script", how many lines, and a chevron. */
export function scriptRow(talkId: string, lines: number, back: string): HTMLAnchorElement {
  ensureEntryStyles()
  return h(
    'a',
    { class: 'sc-entry', href: scriptHref(talkId, back) },
    h('span', { class: 'sc-entry-text' }, h('span', { class: 'sc-entry-title' }, 'Script'), h('span', { class: 'sc-entry-sub' }, `${lines} line${lines === 1 ? '' : 's'} the lens will show. Hear each one.`)),
    h('span', { class: 'sc-entry-chev', 'aria-hidden': 'true' }, icon('ChevronRight', 16)),
  )
}

/** The quiet link under Settings' "Next line on the lens". */
export function scriptLink(talkId: string, back: string): HTMLAnchorElement {
  ensureEntryStyles()
  return h('a', { class: 'sc-entry-link', href: scriptHref(talkId, back) }, 'See your script', h('span', { 'aria-hidden': 'true' }, icon('ChevronRight', 14)))
}

function ensureEntryStyles() {
  if (typeof document === 'undefined' || document.getElementById('sc-entry-style')) return
  const style = document.createElement('style')
  style.id = 'sc-entry-style'
  style.textContent = `
  #phone a.sc-entry { display: flex; align-items: center; gap: 12px; min-height: 60px; padding: 12px 14px 12px 16px; border-radius: 18px; background: var(--surface-2, #151917);
    border: 1px solid rgba(77,255,136,0.18); color: var(--text, #f2f5f3); text-decoration: none; box-sizing: border-box; }
  #phone a.sc-entry:active { background: rgba(255,255,255,0.06); }
  .sc-entry-text { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .sc-entry-title { font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
  .sc-entry-sub { font-size: 13px; line-height: 1.35; color: var(--muted, #8b938d); }
  .sc-entry-chev { flex: none; display: grid; color: var(--hud, #4dff88); }
  #phone a.sc-entry-link { display: inline-flex; align-items: center; gap: 4px; min-height: 36px; color: var(--hud-soft, #b6ffcf); font-size: 14px; font-weight: 500; text-decoration: none; }
  #phone a.sc-entry-link .ph-ic { vertical-align: 0; }
  `
  document.head.appendChild(style)
}
