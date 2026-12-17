# Phone design system

Black page, one green, the Rokid glasses turning in 3D on top, and the screen's one job in a black
bottom sheet. Very little text. Worked example: **Connect to your laptop** (`setupScreen` in `phone.ts`,
route `#/setup`, canvas frames `home-setup-*`).

## Tokens (set on `#phone` in `phone.ts` `injectStyles()`)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#000` | the page |
| `--sheet` / `--surface` | `#0c0f0e` | the bottom sheet, cards |
| `--surface-2` | `#151917` | inputs, raised bits inside the sheet |
| `--line` | `rgba(255,255,255,.08)` | hairlines between rows |
| `--text` | `#f2f5f3` | text |
| `--muted` | `#8b938d` | the one-liner, labels, row sub-lines |
| `--faint` | `#5d655f` | chevrons, placeholders |
| `--hud` | `#4dff88` | **the** green: primary button, current step, ok dots, glow |
| `--hud-soft` | `#b6ffcf` | inline links only |
| `--warn` | `#f3c969` | amber, status dots/pills only |
| `--danger` | `#ff8f85` | delete, end, errors |

No other colours, no gradients (except the green glow under the glasses). Type: Inter Variable.
Title 26/600, one-liner 15 muted, body 15–16, small 13. Sheet radius 28 px (top corners), fields 14 px,
buttons are pills.

## Building blocks (`ui.ts`, `hero.ts`)

```ts
page(...children)                    // a whole screen: [topBar] [glassesHero] sheet(...). Only child of main.
sheet(...children)                   // the black bottom sheet (rounded top, safe-area padding)
screenTitle('Connect to your laptop')// 2–4 words, first in the sheet
oneLiner('Scan the QR from npm run phone-setup.')  // at most ONE line
field('Laptop address', input, fieldMessage())     // label, input, one-line error (set msg.textContent)
primaryButton('Connect', onclick)    // the ONE main action (green pill, keeps class `primary`)
textButton('Forget this laptop', onclick, { danger? })   // quiet secondary
actions(primary, textButton...)      // stacks them
iconButton('Settings', 'Settings', href | onclick)       // round, aria-label required
topBar({ back?: '#/', actions?: [iconButton(...), overflowMenu([...])] })  // no brand, no status text
overflowMenu([{ label, href | onclick, danger?, icon?, badge? }])  // the ⋯ menu: everything that isn't this screen's job
list(row({ title, sub, href | onclick, leading?, trailing? }), ...)  // clean rows: title, one muted line, chevron
stepper([{ label, href, state: 'done'|'current'|'todo', badge? }])   // the pitch path: Deck → What it learned → Start
emptyState({ icon, title, line, action })  // errors and empty lists: icon, 2–4 words, one line, one action
pill('Offline', 'ok'|'warn'|'off'|'danger'|'neutral')  // status is a pill or a dot, never a sentence
note('Saved.', tone)                 // a one-line flash / link error (role status/alert)
info('The mic records. Tell the room.')    // (i) that folds out one extra line
glassesHero({ size: 'large'|'small', status?: 'ok'|'warn'|'off', statusLabel?, spin? })
```

All blocks inject their CSS once (`#ph-ui-style`). Icons: add a Lucide name to `icons.ts` if missing.

### The hero
- `large` (220 px tall, full width): front-door screens: Connect, Home, New pitch, Start, Ready/standby,
  Review summary top, Live when no cue. Place it right after `topBar()` inside `page()`; it floats in the
  space above the sheet.
- `small` (96×64): dense screens (Deck list, What it learned, Facts, Team, Settings, Review details), e.g.
  as `row({ leading: glassesHero({ size: 'small', spin: false }) })` or beside the title. Or none.
- `status` puts a dot under the glasses (green ok, amber warn, grey off). Use it instead of a status line.
- One WebGL context is shared by all heroes; heroes removed from the DOM are cleaned up automatically.
  Reduced motion → still 3/4 view. No WebGL → an SVG drawing. Don't create heroes in loops of rows
  with `spin: true`; small ones should usually be `spin: false`.
- Don't re-render a screen that holds a hero on every poll: swap only the parts that changed (see
  `startLayout()` in `glasses-start.ts`: `setStatus` / `setSheet`). A hero made while the model is already
  loaded shows at once (no fade), so a full redraw doesn't blink, but it still restarts the sheet's slide-in.
- Design canvas: `frame.ts` calls `heroSnapshots()` when framed, so each frame draws its glasses once and
  hands the WebGL context back (browsers keep ~16 alive per page). `frame.html?state=…` opened alone turns.

### Inside a pitch (the shell in `talkScreen`)
Top bar (back, ⚙, ⋯), the pitch title, the stepper; the step's content goes in `.hm-body` under it.
- A "front" step (Start, or an empty tab: no deck yet, reading, all facts agree): the glasses floating in
  the free space, then `sheet(...)` as a direct child of `.hm-body` (it runs edge to edge and meets the
  bottom). `startLayout(body)` and `heroEmpty(...)` (`deck-ui.ts`) do this.
- A dense step (deck files, what it learned, facts, team, settings): rows straight on the page.
- The green Done bar is the step's one primary. It's left off on Start (its own Start button) and on an
  empty Deck (Upload is the one action). Inline choices inside a step are outlined (`smallButton` ghost);
  only a confirm step is green.

## Copy and layout rules

1. One screen = one job. A 2–4 word title and at most one one-line explanation. Cut every other
   sentence. A sentence needed for safety becomes one small line or goes behind `info()`.
2. Front-door screens: large hero + sheet pinned to the bottom. Dense screens: small hero or none,
   content in the sheet (it grows and the page scrolls).
3. Black, one green, white text, one grey. Red only for destructive/error. Amber only for status dots.
4. Header: no brand row, no status text. Back chevron (not on Home) + at most two icon buttons right
   (⚙ settings, ⋯ more). Laptop/AI problems show as a tiny pill top-centre (`drawHeader`, already done).
5. No text tab bars. A pitch is a path: `stepper()` Deck → What it learned → Start. Settings is a ⚙
   icon. Team/timing/teammate notes, Facts that disagree, Past pitches, Phone check, Setup, Delete,
   Notion, What's recorded → `overflowMenu()` or one quiet `row()`. Facts that disagree keeps a `badge`
   on the stepper/Start since it affects cues.
6. One primary per screen (`primaryButton`, in the sheet). Secondary = `textButton` or icons. Never a
   stack of three big buttons.
7. Lists: `list(row(...))`. No cards inside cards, no checklists with an explanation under each item.
8. Errors / empty: `emptyState`, e.g. "Laptop offline · Check the laptop is on and on this Wi-Fi · Try again"
   (see `errorCard` in `phone.ts`).
9. Keep every function reachable and working: behaviour, API calls, validation, hold-to-end, undo,
   locks. Buttons stay buttons; icon buttons have aria-labels.
10. Mobile-first at 393×852, no horizontal scroll.

## Worked example: Connect

```ts
render(main, page(
  topBar({ actions: [overflowMenu([{ label: 'Check what this phone can do', href: '#/probe', icon: 'Info' }])] }),
  glassesHero({ size: 'large' }),
  sheet(
    linkProblem && note(linkProblem, 'danger'),
    screenTitle('Connect to your laptop'),
    oneLiner('Scan the QR from npm run phone-setup.'),
    field('Laptop address', service, serviceMsg),
    field('Phone token', token, tokenMsg),
    actions(primaryButton('Connect', connect), conn && textButton('Forget this laptop', forget)),
  ),
))
```

Before: a brand row with a green dot and "Not set up", a card with three sentences, two buttons and a
link under the card. After: the glasses, a title, one line, two fields, one button.

## Working on a flow
- Keep design-canvas hooks (`src/design/states/*.ts` `after`) working: they click by selector and text
  (`button.primary` + label, `input[type=url]`, `p[role=status]`, `.ph-notice`, `button.danger`...). If
  you change markup or copy they rely on, update the hook in the states file for your flow.
- Screen-specific CSS: inject your own `<style>` from your module (unique id) rather than growing
  `phone.ts` `injectStyles()`. Old `.ph-*` classes still work (restyled black/green) while you migrate.
