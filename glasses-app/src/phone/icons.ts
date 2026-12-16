// Lucide icons (ISC), drawn as inline SVG so they work offline inside the Even app's WebView.
import { BatteryMedium, ChevronRight, ClipboardPaste, Copy, createElement, Eye, EyeOff, Glasses, Lock, LockOpen, Mic, PenLine, Play, Plus, RefreshCw, RotateCcw, Share2, Square, Trash2, TriangleAlert, Undo2, Upload, X, type IconNode } from 'lucide'

const ICONS = { BatteryMedium, ChevronRight, ClipboardPaste, Copy, Eye, EyeOff, Glasses, Lock, LockOpen, Mic, PenLine, Play, Plus, RefreshCw, RotateCcw, Share2, Square, Trash2, TriangleAlert, Undo2, Upload, X } satisfies Record<string, IconNode>
export type IconName = keyof typeof ICONS

/** An icon sized to the text around it. Decorative: the button or link next to it carries the words. */
export function icon(name: IconName, size = 16): SVGElement {
  const el = createElement(ICONS[name])
  el.setAttribute('width', String(size))
  el.setAttribute('height', String(size))
  el.setAttribute('stroke-width', '1.75')
  el.setAttribute('aria-hidden', 'true')
  el.classList.add('ph-ic')
  return el
}
