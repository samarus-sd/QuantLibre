// Font settings and replacement policy. A drawing font that is neither in the font repository nor in
// this browser is drawn with a replacement: the one the user chose for it, otherwise a default by kind
// (TrueType → a sans font, SHX → a single-stroke font) — never a font of another script.
import type { CadFont } from '../cad/engine'
import { fontKey } from '../cad/fontNames'

export interface FontSettings {
  /** repository — fonts from the font repository (internet or a company server); browser — only fonts kept in this browser. */
  source: 'repository' | 'browser'
  /** Replacements chosen by the user: drawing font → font to draw with. */
  map: Record<string, string>
  /** Replacement for missing TrueType fonts without a choice. */
  defaultTtf: string
  /** Replacement for missing SHX fonts without a choice. */
  defaultShx: string
}

export const DEFAULT_FONT_SETTINGS: FontSettings = { source: 'repository', map: {}, defaultTtf: 'arial', defaultShx: 'simplex' }

const KEY = 'quantlibre.fonts'
const NAME = /^[\p{L}\p{N} _@.()&+-]{1,64}$/u
/** A font name from outside (settings, files): allowed characters and never a name of the object prototype. */
const validName = (v: unknown): v is string => typeof v === 'string' && NAME.test(v) && v !== '__proto__' && v !== 'constructor' && v !== 'prototype'

/** Per-viewer setting (localStorage may be unavailable: then defaults). Untrusted: checked field by field. */
export function loadFontSettings(): FontSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<FontSettings> | null
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_FONT_SETTINGS }
    const map: Record<string, string> = {}
    if (raw.map && typeof raw.map === 'object')
      for (const [k, v] of Object.entries(raw.map)) if (validName(k) && validName(v)) map[k] = v
    const name = (v: unknown, d: string) => (validName(v) ? v : d)
    return {
      source: raw.source === 'browser' ? 'browser' : 'repository',
      map,
      defaultTtf: name(raw.defaultTtf, DEFAULT_FONT_SETTINGS.defaultTtf),
      defaultShx: name(raw.defaultShx, DEFAULT_FONT_SETTINGS.defaultShx)
    }
  } catch {
    return { ...DEFAULT_FONT_SETTINGS }
  }
}

export function saveFontSettings(s: FontSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    /* session only */
  }
}

/**
 * Replacements to give the engine: the user's choices, and for the other missing fonts the default
 * of their kind when that font is available. Fonts without an available replacement are left to
 * the engine's own fallback.
 */
export function replacementMap(
  fonts: readonly CadFont[],
  available: ReadonlySet<string>,
  s: FontSettings,
  replaced?: Map<string, string>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(s.map)) if (available.has(v)) out[k] = v
  for (const f of fonts) {
    if (out[f.name] || replaced?.has(f.name)) continue
    // A font needs a replacement when it is not loaded and there is nowhere to load it from. The engine
    // reports such a font as "missing" or, after a redraw with the replacement, "waiting": by status alone
    // the map would flip back and forth, and every change redraws the whole drawing.
    if (f.status === 'loaded' || (f.status === 'waiting' && available.has(f.name))) continue
    const def = f.kind === 'shx' ? s.defaultShx : s.defaultTtf
    if (available.has(def) && def !== f.name) {
      out[f.name] = def
      replaced?.set(f.name, def)
    }
  }
  // Replacements decided earlier in the session stay: a mapping of a font the drawing does not use costs
  // nothing, and a map that does not change between drawings does not redraw them.
  if (replaced) for (const [k, v] of replaced) if (!out[k]) out[k] = v
  return out
}

/** Font name from a font file name, as drawings refer to fonts ("RomanS.SHX" → "romans"). The engine uses the same rule. */
export const fontNameOfFile = (file: string): string => fontKey(file)

export const FONT_FILE_RE = /\.(shx|ttf|otf|woff)$/i

// ------------------------------------------------------------------ replacement table as a file
// One replacement per line, "drawing font;font to draw with", as in the font mapping files of CAD
// systems (acad.fmp): names may carry a folder and an extension ("romans.shx;simplex.shx"). Lines
// starting with "#" and empty lines are skipped.

/** Largest table file read (bytes) and most lines taken from it: the file comes from outside. */
export const FONT_TABLE_MAX_BYTES = 256 * 1024
export const FONT_TABLE_MAX_LINES = 5000

export interface ParsedFontTable {
  map: Record<string, string>
  /** Lines that are not "font;replacement" with two different valid font names. */
  skipped: number
  /** Entry lines after the first 5000, not read. */
  overflow: number
}

/** Read a replacement table. Untrusted text: every name is checked, at most 5000 entry lines. */
export function parseFontTable(text: string): ParsedFontTable {
  const map: Record<string, string> = {}
  let skipped = 0
  let entries = 0
  let overflow = 0
  for (const raw of text.replace(/^﻿/, '').split(/\r\n|\r|\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (++entries > FONT_TABLE_MAX_LINES) {
      overflow++
      continue
    }
    const at = line.indexOf(';')
    const from = at > 0 ? fontNameOfFile(line.slice(0, at)) : ''
    const to = at > 0 ? fontNameOfFile(line.slice(at + 1)) : ''
    if (!validName(from) || !validName(to) || from === to) {
      skipped++
      continue
    }
    map[from] = to
  }
  return { map, skipped, overflow }
}

/** Write a replacement table, sorted by drawing font. */
export function writeFontTable(map: Readonly<Record<string, string>>): string {
  return (
    Object.entries(map)
      .filter(([k, v]) => validName(k) && validName(v))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k};${v}`)
      .join('\n') + '\n'
  )
}
