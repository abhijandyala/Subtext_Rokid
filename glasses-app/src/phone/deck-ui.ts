// Small local pieces for the Deck & What it learned flow (material.ts, prep-screens.ts, team.ts): a compact
// inline button, a section label, a file thumbnail, a tab's empty state under the glasses.
// Built on the design system (ui.ts, DESIGN.md); the CSS is injected once as #dl-style.
import { h } from './dom'
import { icon, type IconName } from './icons'
import { emptyState, ensureUiStyles, sheet, type EmptyStateOptions, type Kid } from './ui'
import { glassesHero } from './hero'

type Click = (e: MouseEvent) => void

export function ensureDeckStyles(): void {
  ensureUiStyles()
  if (typeof document === 'undefined' || document.getElementById('dl-style')) return
  const style = document.createElement('style')
  style.id = 'dl-style'
  style.textContent = CSS
  document.head.appendChild(style)
}

/** A compact pill button for inline steps (Check, Confirm, Use, Save): 'go' green, 'ghost' outlined, 'danger' red.
 *  Text only; `icon` is for an icon-only button (label null, with `aria`), e.g. the × that removes a new presenter. */
export function smallButton(label: Kid, onclick?: Click, kind: 'go' | 'ghost' | 'danger' = 'ghost', opts: { icon?: IconName; aria?: string } = {}): HTMLButtonElement {
  ensureDeckStyles()
  const iconOnly = label === null || label === undefined || label === ''
  return h('button', { type: 'button', class: `dl-btn ${kind}`, onclick, 'aria-label': opts.aria }, iconOnly && opts.icon ? icon(opts.icon, 15) : label)
}

/** A row of compact buttons. */
export function buttonRow(...kids: Kid[]): HTMLDivElement {
  ensureDeckStyles()
  return h('div', { class: 'dl-btnrow' }, kids)
}

/** A short muted label over a group ("Presenters", "Time limit"). */
export function sectionLabel(text: Kid, trailing?: Kid): HTMLDivElement {
  ensureDeckStyles()
  return h('div', { class: 'dl-label' }, h('span', null, text), trailing ?? null)
}

/** A tab with nothing to show yet (no deck, reading, all agree): the glasses, then the empty state in the sheet. */
export function heroEmpty(o: EmptyStateOptions, ...after: Kid[]): HTMLDivElement {
  ensureDeckStyles()
  return h('div', { class: 'dl-tab dl-front' }, glassesHero({ size: 'large' }), sheet(emptyState(o), after))
}

/** A small file thumbnail for a list row: the cover picture, or a plain tile with a short format name (PDF, TXT). */
export function thumb(src: string | null | undefined, alt: string, fallback = ''): HTMLElement {
  ensureDeckStyles()
  return src ? h('img', { class: 'dl-thumb', src, alt }) : h('span', { class: 'dl-thumb tile', 'aria-hidden': 'true' }, fallback)
}

/** A plain link that reads like a quiet action ("Go to Deck"). */
export function quietLink(label: Kid, href: string): HTMLAnchorElement {
  ensureDeckStyles()
  return h('a', { class: 'dl-link', href }, label)
}

const CSS = `
  .dl-tab { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); }
  .dl-tab > * { margin: 0; }
  /* Empty tabs: the glasses float in the free space, the empty state sits in the sheet on the bottom edge
     (as on Start). Inside the pitch shell the sheet runs edge to edge and meets the Done bar, tinted to match. */
  .dl-front { flex: 1; display: flex; flex-direction: column; gap: 0; }
  .hm-body > .dl-front { margin: 0 -16px -24px; }
  .dl-front > .ui-hero--large { height: 200px; margin: auto 0; }
  .dl-front > .ui-sheet { margin-top: auto; }
  .dl-front .ui-empty { padding-top: 0; }
  .ui-screen:has(.dl-front) > .ph-donebar { background: var(--sheet, #0c0f0e); padding-top: 4px; }
  .dl-label { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 6px 0 -8px; font-size: 13px; font-weight: 600; color: var(--muted, #8b938d); }
  .dl-sub { margin: 0; font-size: 13px; line-height: 1.4; color: var(--muted, #8b938d); }
  .dl-warn { color: var(--warn, #f3c969); }
  /* Right after a save: a big thin SAVED holds the top half; the sheet starts under it and slides over it on scroll. */
  .dl-saved { position: sticky; top: 0; z-index: 0; flex: none; display: flex; justify-content: center; padding: 6px 0 26px; line-height: 1; }
  .dl-saved span { font-size: clamp(56px, 18vw, 84px); font-weight: 600; letter-spacing: 0.14em; text-indent: 0.14em; text-transform: uppercase; color: var(--hud, #4dff88);
    animation: dl-saved-in .5s cubic-bezier(.2,.8,.2,1) both; }
  .dl-saved + .ui-sheet { position: relative; z-index: 1; margin-top: 0; box-shadow: 0 -18px 40px rgba(0,0,0,0.55); }
  @keyframes dl-saved-in { from { opacity: 0; letter-spacing: 0.32em; } }
  html[data-motion="off"] .dl-saved span { animation: none; }
  @media (prefers-reduced-motion: reduce) { .dl-saved span { animation: none; } }

  #phone button.dl-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 38px; padding: 0 16px; border-radius: 999px;
    font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; box-shadow: none; text-decoration: none; width: auto; }
  #phone button.dl-btn.go { background: var(--hud, #4dff88); color: #000; border: 0; }
  #phone button.dl-btn.ghost { background: transparent; color: var(--text, #f2f5f3); border: 1px solid rgba(255,255,255,0.14); }
  #phone button.dl-btn.danger { background: transparent; color: var(--danger, #ff8f85); border: 1px solid rgba(255,143,133,0.35); }
  #phone button.dl-btn:disabled { opacity: .45; }
  #phone button.dl-btn .ph-ic { vertical-align: 0; }
  .dl-btnrow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }

  .dl-thumb { flex: none; width: 56px; height: 34px; border-radius: 7px; object-fit: cover; background: #fff; display: block; }
  .dl-thumb.tile { display: grid; place-items: center; background: var(--surface-2, #151917); color: var(--muted, #8b938d); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; }
  #phone a.dl-link { display: inline-flex; align-items: center; gap: 6px; color: var(--hud-soft, #b6ffcf); font-size: 14px; font-weight: 500; text-decoration: none; }

  /* Deck: the three ways to add, as one quiet row */
  .dl-add { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%; }
  #phone .dl-add > button { display: grid; justify-items: center; align-content: center; gap: 6px; min-height: 44px; height: 44px; padding: 0 10px; border-radius: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border: 1px solid rgba(255,255,255,0.07);
    background: var(--surface-2, #151917); color: var(--text, #f2f5f3); font: inherit; font-size: 15px; font-weight: 500; box-shadow: none; cursor: pointer; width: 100%; margin: 0; }
  .dl-quiet-row { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 0 6px; }
  .dl-quiet-row .ui-info { display: inline-flex; flex-direction: column; align-items: center; }
  .dl-quiet-row .ui-info[open] { flex-basis: 100%; }
  .dl-quiet-row .ui-info p { text-align: center; max-width: 34ch; }

  .dl-hint { display: flex; align-items: center; gap: 4px; margin-top: -8px !important; min-height: 32px; }
  .dl-hint .ui-info[open] { display: block; }
  .ui-sheet > .ph-donebar { margin: 0; padding-top: 18px; background: linear-gradient(to bottom, rgba(12,15,14,0), var(--sheet, #0c0f0e) 45%); }

  /* One file: its parts, flat */
  #phone input.dl-title-input { width: 100%; box-sizing: border-box; margin: 0; padding: 0 0 2px; border: 0; border-bottom: 1px dashed rgba(255,255,255,0.14); border-radius: 0;
    background: none; box-shadow: none; color: var(--text, #f2f5f3); font: inherit; font-size: 24px; font-weight: 600; letter-spacing: -0.03em; min-height: 0; }
  #phone input.dl-title-input:focus { outline: none; border-bottom-color: rgba(77,255,136,0.6); box-shadow: none; }
  .dl-units { list-style: none; margin: 0; padding: 0; display: grid; }
  .dl-units > li { display: grid; gap: 10px; padding: 16px 0; border-top: 1px solid var(--line, rgba(255,255,255,0.08)); scroll-margin-top: 16px; }
  .dl-units > li:first-child { border-top: 0; padding-top: 4px; }
  .dl-units > li.ph-here .dl-unit-head { color: var(--hud, #4dff88); }
  .dl-units > li.ph-here .ph-page { outline: 2px solid var(--hud, #4dff88); outline-offset: 2px; }
  .dl-unit-head { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--muted, #8b938d); }
  .dl-unit-head > span:first-child { text-transform: capitalize; }
  .dl-units .ph-unit-text { margin: 0; white-space: pre-wrap; font-size: 15px; line-height: 1.45; color: #d6dcd7; }
  .dl-units details summary, details.dl-fold > summary { font-size: 13px; color: var(--muted, #8b938d); cursor: pointer; }
  .dl-units details[open] summary { margin-bottom: 8px; }
  .dl-units li.empty { opacity: .6; }
  #phone .dl-units > li.ph-unit { background: none; border-color: var(--line, rgba(255,255,255,0.08)); border-left: 0; border-right: 0; border-bottom: 0; border-radius: 0; }
  .dl-units .ph-page { box-shadow: none; border: 0; }
  .dl-type { display: grid; gap: 10px; }

  /* What it learned */
  .dl-sec { display: grid; }
  .dl-sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; padding: 8px 0 2px; }
  #phone .dl-sec-head h2, #phone .dl-fact-head h2 { margin: 0; font-family: inherit; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: var(--muted, #8b938d); }
  #phone .dl-fact-head h2 { font-size: 13px; color: var(--text, #f2f5f3); text-transform: none; letter-spacing: -0.01em; font-size: 16px; }
  .dl-sec-head span { font-size: 12px; color: var(--faint, #5d655f); white-space: nowrap; }
  .dl-points { list-style: none; margin: 0; padding: 0; display: grid; }
  /* What it learned: what needs you first, a summary with a time bar, then one closed card per section. */
  .dl-att { display: grid; gap: 2px; padding: 14px 16px 6px; border-radius: 18px; background: rgba(243,201,105,0.07); border: 1px solid rgba(243,201,105,0.22); }
  #phone .dl-att h2.dl-att-title { margin: 0 0 4px; font-family: inherit; font-size: 15px; font-weight: 600; text-transform: none; letter-spacing: -0.01em; color: var(--warn, #f3c969); }
  #phone a.dl-att-row { display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 8px 0; border-top: 1px solid rgba(255,255,255,0.06); color: var(--text, #f2f5f3); text-decoration: none; }
  .dl-att-title + .dl-att-row { border-top: 0; }
  .dl-att-text { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .dl-att-text strong { font-size: 15px; font-weight: 600; }
  .dl-att-text span { font-size: 13px; color: var(--muted, #8b938d); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dl-att-go { flex: none; font-size: 14px; font-weight: 600; color: var(--warn, #f3c969); }
  .dl-att-ok { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 14px; color: var(--muted, #8b938d); }
  .dl-ok-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--hud, #4dff88); box-shadow: 0 0 8px rgba(77,255,136,0.6); }
  .dl-summary { display: grid; gap: 10px; }
  .dl-summary-line { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
  .dl-summary-line .dl-sub { font-size: 14px; }
  .dl-progress { flex: none; font-size: 13px; color: var(--hud, #4dff88); }
  .dl-timebar { display: flex; gap: 3px; height: 6px; }
  .dl-timebar span { min-width: 3px; border-radius: 3px; }
  .dl-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--muted, #8b938d); }
  .dl-legend span { display: inline-flex; align-items: center; gap: 6px; }
  .dl-legend i { width: 8px; height: 8px; border-radius: 2px; }
  .dl-cards { display: grid; gap: 8px; }
  .dl-card { border-radius: 18px; background: var(--surface-2, #151917); border: 1px solid rgba(255,255,255,0.05); overflow: hidden; }
  .dl-card > summary { list-style: none; display: flex; align-items: center; gap: 12px; padding: 10px 12px 10px 10px; cursor: pointer; min-height: 64px; box-sizing: border-box; }
  .dl-card > summary::-webkit-details-marker { display: none; }
  .dl-card-thumb { flex: none; width: 64px; height: 36px; border-radius: 7px; object-fit: cover; background: #0c0f0e; }
  .dl-card-thumb.tile { display: grid; place-items: center; font-size: 13px; font-weight: 600; color: var(--faint, #5d655f); border: 1px solid rgba(255,255,255,0.06); box-sizing: border-box; }
  .dl-card-text { flex: 1; min-width: 0; display: grid; gap: 3px; }
  .dl-card-title { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.25; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .dl-card-sub { font-size: 12.5px; color: var(--muted, #8b938d); }
  #phone button.dl-check { flex: none; width: 30px; height: 30px; min-height: 0; padding: 0; border-radius: 50%; border: 1.5px solid rgba(255,255,255,0.18); background: none; box-shadow: none; display: grid; place-items: center; transition: background .15s, border-color .15s; }
  #phone button.dl-check[aria-pressed=true] { background: var(--hud, #4dff88); border-color: var(--hud, #4dff88); }
  #phone button.dl-check[aria-pressed=true]::after { content: ''; width: 10px; height: 5px; border: solid #04160b; border-width: 0 0 2px 2px; transform: translateY(-1px) rotate(-45deg); }
  .dl-card.checked .dl-card-title { color: var(--muted, #8b938d); }
  .dl-card .dl-chev { margin-top: 0; }
  .dl-card[open] > summary .dl-chev { transform: rotate(90deg); }
  .dl-card > .dl-points, .dl-card > .dl-card-empty { padding: 0 14px 4px; border-top: 1px solid rgba(255,255,255,0.05); }
  .dl-card-empty { padding: 12px 14px !important; }
  .dl-point-text { display: grid; gap: 3px; }
  .dl-point-text strong { font-size: 15px; }
  .dl-point-line { font-size: 13.5px; line-height: 1.4; color: var(--muted, #8b938d); }
  .dl-point-line.solo { font-size: 15px; color: var(--text, #f2f5f3); }
  .dl-num { color: var(--text, #f2f5f3); font-weight: 600; background: rgba(77,255,136,0.1); border-radius: 4px; padding: 0 3px; }
  .dl-points > .ph-point { display: grid; gap: 0; padding: 0; border-top: 1px solid var(--line, rgba(255,255,255,0.08)); }
  .dl-points > .ph-point:first-child { border-top: 0; }
  #phone button.dl-point-head { display: flex; align-items: flex-start; gap: 10px; width: 100%; min-height: 50px; padding: 13px 0; border: 0; border-radius: 0; background: none; box-shadow: none;
    color: var(--text, #f2f5f3); font: inherit; font-size: 15px; line-height: 1.4; font-weight: 400; text-align: left; justify-content: flex-start; cursor: pointer; }
  .dl-point-text { flex: 1; min-width: 0; }
  .dl-point-text strong { font-weight: 600; }
  .dl-point-head .ui-pill { margin-top: 1px; }
  .dl-chev { flex: none; color: var(--faint, #5d655f); display: grid; margin-top: 1px; transition: transform .2s; }
  .dl-point-head[aria-expanded=true] .dl-chev { transform: rotate(90deg); }
  .dl-point-body { display: grid; gap: 10px; padding: 0 0 16px; }
  .dl-point-body .ph-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .dl-point-body .ph-chip { padding: 3px 9px; border-radius: 8px; background: rgba(255,255,255,0.05); font-family: inherit; font-size: 12.5px; color: var(--muted, #8b938d); }
  .dl-card .dl-point-body { padding-bottom: 14px; }
  .dl-card .dl-point-head .dl-chev { display: none; }
  #phone a.dl-src { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--muted, #8b938d); text-decoration: none; }
  #phone a.dl-src::after { content: '›'; color: var(--faint, #5d655f); }
  .dl-edit { display: grid; gap: 10px; }
  .dl-edit label { display: grid; gap: 6px; font-size: 13px; color: var(--muted, #8b938d); }
  #phone .dl-edit input, #phone .dl-edit textarea { width: 100%; box-sizing: border-box; min-height: 46px; padding: 0 14px; border-radius: 14px; background: var(--surface-2, #151917);
    border: 1px solid rgba(255,255,255,0.06); color: var(--text, #f2f5f3); font: inherit; font-size: 16px; box-shadow: none; }
  #phone .dl-edit textarea { padding: 12px 14px; }
  #phone .dl-edit input:focus, #phone .dl-edit textarea:focus { outline: none; border-color: rgba(77,255,136,0.55); box-shadow: 0 0 0 3px rgba(77,255,136,0.12); }
  #phone .ph-readback.dl-readback { display: grid; gap: 10px; padding: 14px; border-radius: 16px; background: rgba(77,255,136,0.06); border: 1px solid rgba(77,255,136,0.22); }
  .dl-readback > strong { font-size: 15px; font-weight: 600; line-height: 1.4; }

  /* Facts that disagree */
  .dl-facts { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
  .dl-fact { display: grid; gap: 12px; padding: 16px; border-radius: 20px; background: var(--surface-2, #151917); }
  .dl-fact-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .dl-fact-head h2 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
  .dl-fact .ph-option { display: flex; align-items: center; gap: 12px; padding: 12px 0 0; border-top: 1px solid var(--line, rgba(255,255,255,0.08)); }
  .dl-fact .ph-option:first-child { border-top: 0; padding-top: 0; }
  .dl-opts { display: grid; gap: 0; }
  .dl-opt-text { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .dl-opt-text .ph-value { font-size: 22px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.15; }
  .dl-fact .dl-more { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding-top: 10px; border-top: 1px solid var(--line, rgba(255,255,255,0.08)); }
  /* The one way out besides Use: slim, so it never competes with it. */
  #phone .dl-fact .dl-more .dl-btn { min-height: 28px; padding: 0 12px; font-size: 12.5px; font-weight: 500; }
  #phone .dl-fact .ph-option .dl-btn { min-height: 36px; padding: 0 18px; }
  .dl-more { display: flex; flex-wrap: wrap; gap: 0 2px; margin: -4px -10px -6px; }
  #phone .dl-more .ui-textbtn { min-height: 36px; font-size: 13px; }
  .dl-grid { display: grid; gap: 8px; }
  .dl-decided { display: flex; align-items: center; gap: 10px; }
  .dl-decided > span:first-child { flex: 1; min-width: 0; font-size: 15px; }
  .dl-notion { display: grid; justify-items: center; }
  #phone .dl-notion > button.ph-hidden { display: none; }
  #phone .dl-notion > button { width: auto; min-height: 40px; padding: 0 10px; border: 0; background: none; box-shadow: none; color: var(--muted, #8b938d); font-size: 14px; font-weight: 500; }

  /* Team */
  .dl-group { display: grid; gap: 8px; }
  .dl-person { display: flex; align-items: center; gap: 8px; }
  #phone .dl-tab input:not([type=radio]):not([type=checkbox]), #phone .dl-tab select { min-height: 46px; padding: 0 14px; border-radius: 14px; background: var(--surface-2, #151917);
    border: 1px solid rgba(255,255,255,0.06); color: var(--text, #f2f5f3); font: inherit; font-size: 16px; box-shadow: none; box-sizing: border-box; }
  #phone .dl-tab input:focus, #phone .dl-tab select:focus { outline: none; border-color: rgba(77,255,136,0.55); }
  #phone .dl-person > input { flex: 1 1 0; width: auto; min-width: 0; }
  #phone .dl-person > button.dl-btn { width: 46px; height: 46px; padding: 0; flex: none; }
  #phone label.dl-wear { position: relative; flex: none; display: inline-flex; align-items: center; gap: 6px; height: 46px; padding: 0 12px; box-sizing: border-box; border-radius: 14px;
    border: 1px solid rgba(255,255,255,0.1); color: var(--muted, #8b938d); font-size: 13px; font-weight: 500; cursor: pointer; }
  #phone .dl-wear input { position: absolute; opacity: 0; pointer-events: none; width: 1px; height: 1px; }
  #phone label.dl-wear:has(input:checked) { color: #000; background: var(--hud, #4dff88); border-color: transparent; }
  .dl-wear:has(input:focus-visible) { outline: 2px solid var(--hud, #4dff88); outline-offset: 2px; }
  .dl-switch-row { display: flex; align-items: center; gap: 10px; min-height: 46px; }
  .dl-switch-row > span { flex: 1; font-size: 15px; }
  .dl-switch-row .dl-unit { color: var(--muted, #8b938d); font-size: 14px; flex: none; }
  #phone label.dl-switch { position: relative; flex: none; width: 50px; height: 30px; display: block; }
  #phone .dl-switch input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; margin: 0; cursor: pointer; }
  .dl-switch i { position: absolute; inset: 0; border-radius: 15px; background: rgba(255,255,255,0.16); transition: background .2s; pointer-events: none; }
  .dl-switch i::after { content: ''; position: absolute; top: 3px; left: 3px; width: 24px; height: 24px; border-radius: 50%; background: #fff; transition: transform .2s; }
  .dl-switch input:checked + i { background: var(--hud, #4dff88); }
  .dl-switch input:checked + i::after { transform: translateX(20px); }
  .dl-switch input:focus-visible + i { outline: 2px solid var(--hud, #4dff88); outline-offset: 2px; }
  #phone .dl-tab input.dl-num { width: 72px; flex: none; text-align: center; padding: 0 6px; }
  .dl-secrow { display: flex; align-items: center; gap: 8px; min-height: 54px; border-top: 1px solid var(--line, rgba(255,255,255,0.08)); }
  .dl-secrow:first-child { border-top: 0; }
  .dl-secrow > span { flex: 1; min-width: 0; font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #phone .dl-secrow select { flex: none; max-width: 100px; min-height: 40px; padding: 0 10px; }
  #phone .dl-secrow input.dl-num { width: 60px; min-height: 40px; }
  .dl-mate-trail { display: inline-flex; align-items: center; gap: 4px; }
  .dl-invite { display: grid; justify-items: center; gap: 10px; text-align: center; padding: 4px 0; }
  .dl-invite .ph-qr { width: 184px; height: 184px; background: #fff; border-radius: 16px; padding: 8px; box-sizing: border-box; }
  #phone .dl-invite a { font-size: 13px; color: var(--hud-soft, #b6ffcf); word-break: break-all; }
  .dl-invite-form { display: grid; gap: 8px; }
  .dl-invite-form > * { width: 100%; }

`
