// Font names as drawings spell them and the replacement table the CAD engine reads. No DOM, no engine.

/** Font name as drawings refer to it: file name without folder and extension, lower case ("RomanS.SHX " → "romans"). */
export function fontKey(raw: string | undefined): string {
  return (raw ?? '')
    .split(/[\\/]/)
    .pop()!
    .trim()
    .replace(/\.(shx|ttf|ttc|otf|woff2?)$/i, '')
    .trim()
    .toLowerCase()
}

/**
 * Replacements chosen per font key ("arial black"), given to every spelling of that font the
 * drawings use ("Arial Black", "ROMANTIC.TTF"): the engine looks a replacement up by the name
 * exactly as the drawing writes it, and a spelling without an entry is drawn with the engine's
 * fallback (a CJK font). Spellings come from drawings, so the table has no prototype.
 */
export function spelledFontMapping(map: Readonly<Record<string, string>>, spellings: Iterable<string>): Record<string, string> {
  const out: Record<string, string> = Object.create(null)
  for (const [k, v] of Object.entries(map)) out[k] = v
  for (const s of spellings) {
    const k = fontKey(s)
    if (!Object.prototype.hasOwnProperty.call(map, k)) continue
    const v = map[k]
    // the engine strips an extension from inline font changes, not from style font files
    for (const n of [s, s.replace(/\.(shx|ttf|ttc|otf|woff2?)$/i, '')]) if (n.trim()) out[n] = v
  }
  return out
}
