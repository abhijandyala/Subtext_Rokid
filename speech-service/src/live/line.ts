// The steady next line's text when the pitch has a script (settings cues.next_line 'always', Dec 19):
// the wearer's own sentence, cut to about two lens rows, never a summary. The lens fits it again to its
// real width (glasses-rokid lib/fit.ts); this only keeps the message short and the cut sensible.

/** About two rows of the lens's line font (glasses-rokid lib/fit.ts wrapRows): most script
 *  sentences go whole; the lens cuts further at a word if its text size needs it. */
export const SCRIPT_LINE_MAX = 90

/** Small words a cut line shouldn't end on ("… customers with" reads as broken). */
const DANGLING = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'that', 'our', 'we', 'is', 'are', 'was', 'were', 'it', 'as', 'so', 'than', 'then'])

/** The first sentence of a script excerpt, cut at a word to at most `max` characters (with "…" if cut). */
export function scriptLine(excerpt: string, max = SCRIPT_LINE_MAX): string {
  const text = excerpt.replace(/\s+/g, ' ').trim()
  const first = (text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text).trim()
  if (first.length <= max) return first
  const words = first.split(' ')
  const kept: string[] = []
  for (const w of words) {
    if ([...kept, w].join(' ').length > max - 1) break
    kept.push(w)
  }
  // A single word longer than the line: the lens will cut it; keep it whole here.
  if (kept.length === 0) return `${words[0]}…`
  while (kept.length > 1 && DANGLING.has(kept[kept.length - 1].toLowerCase().replace(/[^a-z]/g, ''))) kept.pop()
  return `${kept.join(' ').replace(/[,;:–—-]+$/, '')}…`
}
