// Manual measurements: a value or dimensions typed by the user ("12.5", "3.2 × 4.5", "2.1 + 3.6 + 1.7").
// The input is kept as typed and explains the value; it is a small arithmetic expression (numbers,
// + − × ÷ and brackets), parsed here without eval. Pure: no DOM, no engine.
import type { GroupKind } from './model'

/** Longest input kept with a measurement. */
export const MANUAL_INPUT_MAX = 200
/** Largest value accepted (m, m², pcs): a bigger one is a typing mistake, not a quantity. */
export const MANUAL_VALUE_MAX = 1e9
const MAX_DEPTH = 32

export type ManualError = 'empty' | 'syntax' | 'divZero' | 'notPositive' | 'notWhole' | 'tooLong' | 'tooBig'

export type ManualResult = { ok: true; value: number } | { ok: false; error: ManualError }

type Token = { k: 'num'; v: number; s: string } | { k: 'op'; v: '+' | '-' | '*' | '/' } | { k: '(' } | { k: ')' }

// "x" also in Cyrillic (U+0445, U+0425): typed in a Russian layout without switching it
const OPS: Record<string, '+' | '-' | '*' | '/'> = { '+': '+', '-': '-', '−': '-', '–': '-', '*': '*', '×': '*', x: '*', X: '*', 'х': '*', 'Х': '*', '·': '*', '/': '/', '÷': '/', ':': '/' }

/** Tokens of an input; null — a character that is not part of the language. */
function tokenize(text: string): Token[] | null {
  const out: Token[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    // a number: digits with one decimal separator, a point or a comma (both are used in the UI languages)
    const m = /^(?:\d+(?:[.,]\d+)?|[.,]\d+)/.exec(text.slice(i))
    if (m) {
      out.push({ k: 'num', v: Number(m[0].replace(',', '.')), s: m[0] })
      i += m[0].length
      continue
    }
    if (c === '(' || c === ')') out.push({ k: c })
    else if (OPS[c]) out.push({ k: 'op', v: OPS[c] })
    else return null
    i++
  }
  return out
}

/** Recursive descent: expr = term (± term)*; term = factor (×÷ factor)*; factor = ±factor | number | (expr). */
function parse(tokens: Token[]): number | 'syntax' | 'divZero' {
  let pos = 0
  let err: 'syntax' | 'divZero' | undefined
  const peek = () => tokens[pos]
  const expr = (depth: number): number => {
    let v = term(depth)
    for (let t = peek(); !err && t?.k === 'op' && (t.v === '+' || t.v === '-'); t = peek()) {
      pos++
      const r = term(depth)
      v = t.v === '+' ? v + r : v - r
    }
    return v
  }
  const term = (depth: number): number => {
    let v = factor(depth)
    for (let t = peek(); !err && t?.k === 'op' && (t.v === '*' || t.v === '/'); t = peek()) {
      pos++
      const r = factor(depth)
      if (t.v === '/' && r === 0) err ??= 'divZero'
      v = t.v === '*' ? v * r : v / r
    }
    return v
  }
  const factor = (depth: number): number => {
    const t = peek()
    if (err || !t || depth > MAX_DEPTH) return ((err ??= 'syntax'), NaN)
    pos++
    if (t.k === 'num') return t.v
    if (t.k === 'op' && (t.v === '-' || t.v === '+')) {
      const v = factor(depth + 1)
      return t.v === '-' ? -v : v
    }
    if (t.k === '(') {
      const v = expr(depth + 1)
      if (peek()?.k !== ')') return ((err ??= 'syntax'), NaN)
      pos++
      return v
    }
    return ((err ??= 'syntax'), NaN)
  }
  const v = expr(0)
  if (!err && pos < tokens.length) err = 'syntax'
  return err ?? v
}

/** The input as it is kept: trimmed, runs of spaces made one. */
export function normalizeManual(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

/**
 * The value of a manual input for a group of this kind (m, m², pcs). It must be positive and finite;
 * a count must come out whole.
 */
export function evalManual(text: string, kind: GroupKind): ManualResult {
  const s = normalizeManual(text)
  if (!s) return { ok: false, error: 'empty' }
  if (s.length > MANUAL_INPUT_MAX) return { ok: false, error: 'tooLong' }
  const tokens = tokenize(s)
  if (!tokens) return { ok: false, error: 'syntax' }
  const v = parse(tokens)
  if (typeof v !== 'number') return { ok: false, error: v }
  if (!Number.isFinite(v)) return { ok: false, error: 'tooBig' }
  if (!(v > 0)) return { ok: false, error: 'notPositive' }
  if (v > MANUAL_VALUE_MAX) return { ok: false, error: 'tooBig' }
  let value = v
  if (kind === 'count') {
    const n = Math.round(v)
    if (Math.abs(v - n) > 1e-9 * Math.max(1, n)) return { ok: false, error: 'notWhole' }
    value = n
  }
  return { ok: true, value }
}

/** The input is just a number: a value, not dimensions (nothing to explain next to the value). */
export function isPlainManual(input: string): boolean {
  const tokens = tokenize(normalizeManual(input))
  return !!tokens && tokens.length === 1 && tokens[0].k === 'num'
}

/** The input for display: operators as × ÷ − with spaces around them ("3,2*4,5" → "3,2 × 4,5"). */
export function manualText(input: string): string {
  const tokens = tokenize(normalizeManual(input))
  if (!tokens) return normalizeManual(input)
  let out = ''
  let prev: Token | undefined
  for (const t of tokens) {
    if (t.k === 'num') out += t.s
    else if (t.k === '(' || t.k === ')') out += t.k
    else {
      const sign = { '+': '+', '-': '−', '*': '×', '/': '÷' }[t.v]
      // a sign before a number (at the start, after a bracket or another operator) is not spaced
      const unary = !prev || prev.k === '(' || prev.k === 'op'
      out += unary ? sign : ` ${sign} `
    }
    prev = t
  }
  return out
}
