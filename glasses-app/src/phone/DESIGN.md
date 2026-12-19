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
overflowMenu([{ label, href | onclick, danger?, badge? }])  // the ⋯ menu: everything that isn't this screen's job (text items)
list(row({ title, sub, href | onclick, leading?, trailing? }), ...)  // clean rows: title, one muted line, chevron (leading: a real picture only, e.g. a page thumbnail)
stepper([{ label, href, state: 'done'|'current'|'todo', short?, badge? }])   // the pitch path: Deck → What it learned → Start
                                     // the current step is the big one (wide column, 6 px green bar, 16/600 label);
                                     // the others are short 4 px bars with 13 px muted labels, `short` ("Learned")
                                     // while not current (the full label stays the link's name). No label is cut at 320 px.
emptyState({ title, line, action })  // errors and empty lists: 2–4 words, one line, one action
pill('Offline', 'ok'|'warn'|'off'|'danger'|'neutral')  // status is a pill or a dot, never a sentence
note('Saved.', tone)                 // a one-line flash / link error (role status/alert)
info('The mic records. Tell the room.')    // (i) that folds out one extra line
glassesHero({ size: 'large'|'small', status?: 'ok'|'warn'|'off', statusLabel?, spin?, pose?: 'held', display?,
              scene?: 'laptop', laptopScreen?: 'connect'|'offline'|'expired', backdrop?: 'wordmark' })
```

All blocks inject their CSS once (`#ph-ui-style`).

**No decorative icons.** Text carries the meaning: no icon tiles before rows, no icons inside text buttons
(Start, New pitch, Delete...), menu items or empty states, and no emoji in copy. Icons are only for controls
that are an icon and nothing else (back chevron, ⚙, ⋯, eye/hide on Live, the (i) of `info()`, an × with an
aria-label) and the › chevrons on rows and links. Add a Lucide name to `icons.ts` if one of those needs it.

### The hero
- `large` (220 px tall, full width): front-door screens: Connect, Home, New pitch, Start, Ready/standby,
  Review summary top, Live when no cue. Place it right after `topBar()` inside `page()`; it floats in the
  space above the sheet.
- `small` (96×64): dense screens (Deck list, What it learned, Facts, Team, Settings, Review details), beside
  the title. Or none.
- `status` + `statusLabel` show ONE pill centred under the glasses (`pill(statusLabel, status)`, the same
  place and look as Home's "Glasses ready · 78%"); the hero grows by a 46 px strip for it. Use it instead
  of a status line. `status` without a label only goes in the hero's accessible name: there is no separate
  status dot any more (small heroes never show a pill).
- `display: false` dims the green cue in the lens (glasses that aren't connected; Home passes it from the
  glasses pill). It defaults to off when `status` is `'off'`.
- `pose: 'held'` (Connect only): a hand pinches the right temple behind "Subtext" (thumb under, index
  over, the other fingers curled in) and the glasses bob slowly instead of turning; the hero fills the space
  between the top bar and the sheet with the hand and glasses in its middle, a cool rim light along the top
  of the frame and a green light behind them (no floor glow: they're in the air), and the arm fades out at
  the left. The hand is the W3C generic hand glTF (`@webxr-input-profiles/assets`, MIT), fetched only when
  a held hero draws; `hero.ts` shortens and thickens its fingers, poses it, smooths it, flushes the skin at
  the fingertips and knuckles, adds joint creases and gives it nails; its material adds a pore-scale bump,
  uneven shine and a warm red edge (`skinDetail()`). The far lens stays well inside the right edge (the
  hand runs off the left). Snapshots and reduced motion show it still.
- `scene: 'laptop'` (Connect, the laptop error screens): a thin space-grey laptop, built in code (no model
  files), stands still behind and below the glasses, lid open ~108 degrees; the glasses stay in front (held
  and bobbing with `pose: 'held'`, else floating in a slow three-quarter sway, no full turn). Its screen is a
  drawn CanvasTexture, unlit by the scene (it glows): `laptopScreen: 'connect'` (default) shows the green dot +
  "Subtext", a decorative QR tile (a seeded QR-like pattern) and "Scan with your phone" in the green;
  `'offline'` dims it to a slashed Wi-Fi mark and "Not connected" in amber (laptop unreachable); `'expired'`
  dims the QR and crosses it out with an amber X, "Link expired" (setup link refused, a 401: not a network
  problem, so no Wi-Fi mark). The error screens also pass `display: false`, so the lens cue is dimmed and the
  whole scene reads as disconnected. Over it is black glass with soft
  reflections; the deck has drawn keys and a trackpad; a small light from the screen (green, or amber when
  offline) lands on the back of the glasses. The laptop sits further back so the glasses stay the hero. The
  hero takes the free space like `held`, but the 3D is drawn at most 340 px tall, centred, with its pill right
  under it. The arm's left fade is shorter so the laptop's edges stay whole. The flat drawing is a laptop
  with the glasses in front. Layout numbers: `LAPTOP` in `hero.ts`.
- `backdrop: 'wordmark'` (Home, first time): a big, quiet "Subtext" behind the glasses (an SVG `<text>`
  in Unbounded 700, `@fontsource/unbounded` 5.3.1, OFL-1.1, the Latin 700 woff2 only, ~21 KB, fetched only
  when a wordmark shows), the width of the screen less 14 px each side, at the glasses' top edge: a
  muted-green gradient fill (#2c4e39 at the top to #132419 where the glasses cross it; about 1.6-2:1 on
  black, so it reads on a real phone yet stays behind the glasses) and a faint green hairline (painted under
  the fill). It fades in once the face
  has loaded. This is the only place Unbounded is used; everything else stays Inter.
- One WebGL context is shared by all heroes; heroes removed from the DOM are cleaned up automatically.
  Reduced motion → still 3/4 view. The glasses don't spin continuously: they hold at one 3/4 view, turn,
  and hold at the other (`turnAt` in hero.ts: across the front one way, round the back the next). Large
  heroes that turn alone (no hand, laptop or wordmark) show the hologram while they hold: a green sheet of
  outlined icons and "Next point" out in front of the lenses, riding with the glasses, off during each turn.
  `glasses-lab.html?a=<radians>` freezes one large hero at an angle for a close look (`&h=0` hologram off,
  `&zoom=2&sx=&sy=` magnified, `?live=1` the real motion). Until its first 3D frame a hero shows only its glow, then the canvas
  fades in; the SVG drawing is a fallback only (no WebGL / three.js failed, or no frame after 6.5 s, 30 s on
  the design canvas). A lost context keeps each hero's last frame (or its drawing) and
  the renderer is rebuilt a moment later. Don't create heroes in loops of rows
  with `spin: true`; small ones should usually be `spin: false`.
- Don't re-render a screen that holds a hero on every poll: swap only the parts that changed (see
  `startLayout()` in `glasses-start.ts`: `setStatus` / `setSheet`). A hero made while the model is already
  loaded shows at once (no fade), so a full redraw doesn't blink, but it still restarts the sheet's slide-in.
- The model is built in code (`glassesModel()` in `hero.ts`, no model files): a wrapped, fully rounded
  acetate front (extruded, creased normals), swept temples with a squircle section that are thick at the
  hinge and slim toward the ear, nose pads, hinge barrels, a camera on the wearer's right top corner, two-layer
  lenses (smoked tint + additive reflections, coating sheen) and a faint green waveguide cue in the right
  lens. Lit by a baked studio environment (softbox + strip lights) plus key/rim lights so the black frame
  reads on the black page. It renders at the hero's CSS size x devicePixelRatio (cap 3; snapshots at least 2x).
- Posing it (e.g. a hand holding it): the Group's parts are named (`front`, `lens-right`, `temple-right`,
  `label`, …) and `grip-right` / `grip-left` are empty anchors on the temples' outer faces
  (`RIGHT_TEMPLE_GRIP_T` along them, `TEMPLE_GRIP_SIZE` thick): parent the hand to `grip-right`.
- Design canvas: `frame.ts` calls `heroSnapshots()` when framed, so each frame draws its glasses once and
  hands the WebGL context back (browsers keep ~16 alive per page). Frames take turns: at most 4 hold a
  context at once (slots shared on the top window), only while a hero in view needs drawing, so frames out
  of view show just the glow (the drawing after 30 s) until you pan to them. `frame.html?state=…` opened alone turns.

### Inside a pitch (the shell in `talkScreen`)
Top bar (back, ⚙, ⋯), the pitch title, the stepper; the step's content goes in `.hm-body` under it.
- A "front" step (Start, or an empty tab: no deck yet, reading, all facts agree): the glasses floating in
  the free space, then `sheet(...)` as a direct child of `.hm-body` (it runs edge to edge and meets the
  bottom). `startLayout(body)` and `heroEmpty(...)` (`deck-ui.ts`) do this.
- A dense step (deck files, what it learned, facts, team, settings): rows straight on the page.
- The green Done bar is the step's one primary. It's left off on Start (its own Start button) and on an
  empty Deck (Upload is the one action). Inline choices inside a step are outlined (`smallButton` ghost);
  only a confirm step is green.
- Your script (`#/talk/:id/script?back=<hash>`, `script-screen.ts`): opened from What it learned's Script
  row, Settings' "See your script" and ⋯; back and Done return to `back`. "One at a time" shows the lens
  as the glasses draw the steady line (`script-lens.ts`, a copy of the glasses' row wrapping), with the green
  play button as its one loud control (the phone's own voice); "All lines" lists them by slide. Edits are
  point corrections, and "Back to written line" is a later use_option on the point (the service's undo);
  `script-lint.ts`, a copy of the service's lint (spoken.ts, kept equal by its test), adds a quiet amber
  "Sounds written" chip. Points the service sends no line for (slide furniture, a teammate's part) aren't listed.

## Motion (`motion.ts`)

One system, no ad-hoc transitions. Tokens: `MOTION.fast` 160 ms (exits, small things), `base` 220 ms (fades,
popovers, folds, toasts, a step's content), `slow` 280 ms (the sheet on a screen change); one ease for
everything that enters, `cubic-bezier(.2,.8,.2,1)`, one for exits, `cubic-bezier(.4,0,1,1)`; the sheet rises
`MOTION.rise` 32 px. The same tokens are CSS vars (`--m-fast`, `--m-base`, `--m-slow`, `--m-ease`, `--m-exit`).

- **Screens**: `screenMotion(main)` (wired in `route()`): on a real navigation the top bar stays put, the
  hero/top area fades in and the sheet slides up 32 px; Back is shorter (16 px, 220 ms). Between the pitch
  steps (Deck / What it learned / Start) the stepper's bars and labels glide to their new places (FLIP from
  the leaving screen, scaled about each element's left edge and vertical middle so text never hops: the green
  bar slides over and grows, the old step shrinks back; a label whose words change doesn't travel, it fades in
  where it lands) and the step's content moves sideways 18 px in the step's direction, its sheet slides
  up. On a real navigation the top bar's controls that the last screen didn't have (a pitch's back and ⚙ coming
  from Home, the ⋯ gaining its dot) fade in with the screen; the ones it had stay put. A screen whose 3D hero
  hasn't drawn yet holds its entrance on the first frame until the hero has drawn (`ui-hero--3d`, at most
  ~250 ms), so a slow first WebGL draw doesn't swallow the slide. A redraw of the screen already showing (polling, refresh after a save, same
  hash) doesn't move. A state change drawn in place (Start: looking → ready; glasses Live: starting → live)
  cross-fades its sheet content (`contentIn`) instead of sliding again.
- **⋯ menu and confirm sheets**: `layerIn` / `layerOut`: the dim fades, the panel slides up from the bottom
  edge and back down on close (it stops taking taps the moment it starts leaving). A layer opened from a
  leaving one (⋯ → Delete this pitch) takes over its dim at full strength instead of fading a second one in:
  only the panels move (the menu slides down over the confirm rising behind it).
- **Popovers** (a `<details>` whose content is `position: absolute`, e.g. the Live status chip, Home's (i)):
  scale + fade from their anchor; set `transform-origin` (top right in the corner).
- **Folds**: every `<details>` under `#phone` grows/shrinks its content and turns its `*-chev` with it
  (`installFolds`, one delegated listener). Folds drawn by re-rendering (a learned point) call
  `expand` / `collapse` / `turn`. Setting `.open` in code stays instant.
- **Toasts**: `toastIn` / `toastOut`, slide up 16 px in, down out; `hidden` is set once it's gone. A toast
  never lands on the control that made it: Settings' toast takes the place of its Save as my default / Reset
  all row (`fadeAway` the row, then `toastIn` after `MOTION.fast`; the row fades back once the toast is gone).
- **Messages**: a `note('')` (empty: a slot filled later) and field errors drop in when they get text; a note
  drawn with its screen doesn't. Text that changes every second (clock, live cue) never animates; the lens ↔
  idle glasses swap only cross-fades.
- Rules: transform/opacity only (height for folds), under 300 ms, nothing delays a click and nothing sets
  `pointer-events: none` except a layer that is leaving. Off (final state at once) with
  `prefers-reduced-motion` and in the design frame harness (`frame.ts` calls `setMotion(false)`; add
  `&motion=1` to a `frame.html` URL to watch the motion on one frame). Use the helpers rather than new CSS
  keyframes; the CSS ones that exist (`m-drop`) are switched off by the same rules.

## Copy and layout rules

1. One screen = one job. A 2–4 word title and at most one one-line explanation. Cut every other
   sentence. A sentence needed for safety becomes one small line or goes behind `info()`.
2. Front-door screens: large hero + sheet pinned to the bottom. Dense screens: small hero or none,
   content in the sheet (it grows and the page scrolls).
3. Black, one green, white text, one grey. Red only for destructive/error. Amber only for status dots.
4. Header: no brand row, no status text. Back chevron (not on Home) + at most two icon buttons right
   (⚙ settings, ⋯ more). Laptop/AI problems show as a tiny pill top-centre (`drawHeader`, already done),
   except on a screen whose glasses already say it in their pill (the laptop error screens: `errorCard`
   sets `heroSaysStatus`; the rule is `headerPill()` in `header-status.ts`).
5. No text tab bars. A pitch is a path: `stepper()` Deck → What it learned → Start. Settings is a ⚙
   icon. Team/timing/teammate notes, Facts that disagree, Past pitches, Phone check, Setup, Delete,
   Notion, What's recorded → `overflowMenu()` or one quiet `row()`. Facts that disagree keeps a `badge`
   on the stepper/Start since it affects cues.
6. One primary per screen (`primaryButton`, in the sheet). Secondary = `textButton` or icons. Never a
   stack of three big buttons.
7. Lists: `list(row(...))`. No cards inside cards, no checklists with an explanation under each item.
   Home's pitches: each row is the name and "Opened today / yesterday / Dec 14" (this phone's last open,
   `opened.ts`, localStorage `phone.opened`; never opened here: "Added today …", from when it was made),
   newest first; the glasses' state stays the pill under the hero.
8. Errors / empty: `emptyState`, e.g. "Laptop offline · Check the laptop is on and on this Wi-Fi · Try again"
   (see `errorCard` in `phone.ts`: the held glasses in front of the laptop, its screen showing no connection
   or, for an expired link, the crossed-out QR; the lens dimmed; one short pill under them). Sheet subtitles
   fit one line at 393 px.
11. Settings: ⚙ inside a pitch changes that pitch (`settingsTab`); `#/settings` (Home's Settings button
   and ⋯ menu) is the same screen on the defaults for new pitches (`defaultSettingsTab`, GET/PUT
   /settings/default), without the pitch-day lock and "Save as my default".
   Under the presets sits the glance card (`glanceEl`): three meters (silence first, on the lens, between
   cues), the ten cue types as tags (off ones struck through) and the time-cue line, so Calm, Standard and
   Coach me read apart and any single change shows there too. Picking a preset, or changing the wait, plays
   the wait on the sample lens ("You pause · 2 s", then the cue). The sample is a cue of the first type that
   is on (`sampleView`), and the debug line shows on it when Debug is on. `settings-audit.test.ts` flips
   every row in `ROWS` and fails if the glasses, the speech service and the review all come out the same.
9. Keep every function reachable and working: behaviour, API calls, validation, hold-to-end, undo,
   locks. Buttons stay buttons; icon buttons have aria-labels.
10. Mobile-first at 393×852, no horizontal scroll.

## Worked example: Connect

```ts
render(main, page(
  topBar({ actions: [overflowMenu([{ label: 'Check what this phone can do', href: '#/probe' }])] }),
  glassesHero({ size: 'large', pose: 'held', scene: 'laptop', laptopScreen: 'connect' }),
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
