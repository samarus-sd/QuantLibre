// Formulas: a small expression language for quantities — the quantity or rate of a workbook row, a group's
// own quantity (kg per metre × length), project variables. Parsed by recursive descent, never `eval`.
//
//   numbers      12   1.5   1,5 (a comma between digits is a decimal comma)
//   operators    + − × ÷ ^ and * / -, brackets
//   names        qty, n, perimeter, wallArea… (what the place of the formula gives), project variables
//   groups       {Walls}: the quantity of the group of that name
//   functions    min(a; b; …) max(…) abs(x) sqrt(x) round(x; d) roundup(x; d) rounddown(x; d) pi()
//
// Arguments are separated by ";" (or by "," that is not a decimal comma). Names are case-insensitive and may
// use any letters. Pure: no DOM, no engine.

/** Longest formula and name accepted. */
export const FORMULA_MAX = 500
export const NAME_MAX = 40

export type FormulaError = 'syntax' | 'name' | 'group' | 'cycle' | 'divZero' | 'range' | 'args' | 'tooLong' | 'empty'

export type FormulaResult = { ok: true; value: number } | { ok: false; error: FormulaError; detail?: string }

/** An error while evaluating: carries the error up through nested formulas (a variable, a group). */
export class FormulaFail extends Error {
  constructor(
    readonly error: FormulaError,
    readonly detail?: string
  ) {
    super(detail ? `${error}: ${detail}` : error)
  }
}

/** Names a formula may use besides variables, by where it is written. */
export const CONTEXT_NAMES = ['qty', 'n', 'perimeter', 'baseArea', 'wallArea', 'planArea', 'heightLength', 'volume'] as const
export type ContextName = (typeof CONTEXT_NAMES)[number]

const FUNCS: Record<string, { min: number; max: number; fn: (a: number[]) => number }> = {
  min: { min: 1, max: 100, fn: a => Math.min(...a) },
  max: { min: 1, max: 100, fn: a => Math.max(...a) },
  abs: { min: 1, max: 1, fn: a => Math.abs(a[0]) },
  sqrt: { min: 1, max: 1, fn: a => (a[0] < 0 ? NaN : Math.sqrt(a[0])) },
  round: { min: 1, max: 2, fn: a => roundTo(a[0], a[1] ?? 0, 'round') },
  roundup: { min: 1, max: 2, fn: a => roundTo(a[0], a[1] ?? 0, 'up') },
  rounddown: { min: 1, max: 2, fn: a => roundTo(a[0], a[1] ?? 0, 'down') },
  pi: { min: 0, max: 0, fn: () => Math.PI }
}

/** Names that cannot be variables: what formulas give by place, and the functions. */
export const RESERVED_NAMES = new Set([...CONTEXT_NAMES.map(s => s.toLowerCase()), ...Object.keys(FUNCS)])

/** Rounding like a spreadsheet: `d` decimals (negative — tens, hundreds); up and down away from / towards zero. */
function roundTo(v: number, d: number, how: 'round' | 'up' | 'down'): number {
  const digits = Math.trunc(d)
  if (digits < -9 || digits > 9) return NaN
  const k = 10 ** digits
  // float noise (2.0000000001 × 100) must not round up
  const x = Math.round(Math.abs(v) * k * 1e6) / 1e6
  const r = how === 'round' ? Math.round(x) : how === 'up' ? Math.ceil(x) : Math.floor(x)
  return (Math.sign(v) * r) / k
}

type Node =
  | { t: 'num'; v: number }
  | { t: 'name'; name: string }
  | { t: 'group'; name: string }
  | { t: 'neg'; a: Node }
  | { t: 'bin'; op: '+' | '-' | '*' | '/' | '^'; a: Node; b: Node }
  | { t: 'call'; fn: string; args: Node[] }

type Tok = { k: 'num'; v: number } | { k: 'name'; v: string } | { k: 'group'; v: string } | { k: 'op'; v: string }

const NAME_START = /[\p{L}_]/u
const NAME_CHAR = /[\p{L}\p{N}_]/u

function tokenize(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      let j = i
      while (/[0-9]/.test(src[j] ?? '')) j++
      // one decimal point or comma, only between digits for a comma
      if ((src[j] === '.' || src[j] === ',') && /[0-9]/.test(src[j + 1] ?? '')) {
        j++
        while (/[0-9]/.test(src[j] ?? '')) j++
      } else if (src[j] === '.') j++
      const text = src.slice(i, j).replace(',', '.')
      const v = Number(text)
      if (!Number.isFinite(v)) throw new FormulaFail('syntax', text)
      // "1.2.3", "1,2,3": a second separator right after a number is not a list
      if ((src[j] === '.' || (src[j] === ',' && /[0-9]/.test(src[j + 1] ?? ''))) && /[0-9]/.test(src[j + 1] ?? '')) throw new FormulaFail('syntax', src.slice(i, j + 2))
      out.push({ k: 'num', v })
      i = j
      continue
    }
    if (NAME_START.test(c)) {
      let j = i + 1
      while (j < src.length && NAME_CHAR.test(src[j])) j++
      out.push({ k: 'name', v: src.slice(i, j) })
      i = j
      continue
    }
    if (c === '{') {
      const j = src.indexOf('}', i + 1)
      if (j < 0) throw new FormulaFail('syntax', '{')
      const name = src.slice(i + 1, j).trim()
      if (!name) throw new FormulaFail('syntax', '{}')
      out.push({ k: 'group', v: name })
      i = j + 1
      continue
    }
    const op = c === '×' || c === '·' || c === '∙' ? '*' : c === '÷' || c === ':' ? '/' : c === '−' || c === '–' ? '-' : c
    if ('+-*/^();,'.includes(op)) {
      out.push({ k: 'op', v: op === ',' ? ';' : op })
      i++
      continue
    }
    throw new FormulaFail('syntax', c)
  }
  return out
}

const MAX_DEPTH = 64

/** Parse a formula; throws `FormulaFail`. */
export function parseFormula(src: string): Node {
  if (src.length > FORMULA_MAX) throw new FormulaFail('tooLong')
  const toks = tokenize(src)
  if (!toks.length) throw new FormulaFail('empty')
  let pos = 0
  let depth = 0
  const peek = () => toks[pos]
  const isOp = (v: string) => toks[pos]?.k === 'op' && toks[pos].v === v
  const expect = (v: string) => {
    if (!isOp(v)) throw new FormulaFail('syntax', describe(toks[pos]) || v)
    pos++
  }
  const enter = () => {
    if (++depth > MAX_DEPTH) throw new FormulaFail('tooLong')
  }
  function expr(): Node {
    enter()
    let a = term()
    while (isOp('+') || isOp('-')) {
      const op = toks[pos++].v as '+' | '-'
      a = { t: 'bin', op, a, b: term() }
    }
    depth--
    return a
  }
  function term(): Node {
    let a = unary()
    while (isOp('*') || isOp('/')) {
      const op = toks[pos++].v as '*' | '/'
      a = { t: 'bin', op, a, b: unary() }
    }
    return a
  }
  function unary(): Node {
    enter()
    let r: Node
    if (isOp('-')) {
      pos++
      r = { t: 'neg', a: unary() }
    } else if (isOp('+')) {
      pos++
      r = unary()
    } else r = power()
    depth--
    return r
  }
  function power(): Node {
    const a = primary()
    if (isOp('^')) {
      pos++
      return { t: 'bin', op: '^', a, b: unary() }
    }
    return a
  }
  function primary(): Node {
    const tk = peek()
    if (!tk) throw new FormulaFail('syntax', '…')
    if (tk.k === 'num') {
      pos++
      return { t: 'num', v: tk.v }
    }
    if (tk.k === 'group') {
      pos++
      return { t: 'group', name: tk.v }
    }
    if (tk.k === 'name') {
      pos++
      if (isOp('(')) {
        const fn = tk.v.toLowerCase()
        const f = FUNCS[fn]
        if (!f) throw new FormulaFail('name', tk.v)
        pos++
        const args: Node[] = []
        if (!isOp(')')) {
          args.push(expr())
          while (isOp(';')) {
            pos++
            args.push(expr())
          }
        }
        expect(')')
        if (args.length < f.min || args.length > f.max) throw new FormulaFail('args', tk.v)
        return { t: 'call', fn, args }
      }
      return { t: 'name', name: tk.v }
    }
    if (tk.v === '(') {
      pos++
      const e = expr()
      expect(')')
      return e
    }
    throw new FormulaFail('syntax', tk.v)
  }
  const root = expr()
  if (pos < toks.length) throw new FormulaFail('syntax', describe(toks[pos]))
  return root
}

function describe(t: Tok | undefined): string {
  if (!t) return ''
  return t.k === 'num' ? String(t.v) : t.k === 'group' ? `{${t.v}}` : t.v
}

/** What a formula can refer to: names (variables, place names) and groups; undefined — unknown. */
export interface FormulaEnv {
  name(name: string): number | undefined
  group?(name: string): number | undefined
}

const LIMIT = 1e15

/** Evaluate a parsed formula; throws `FormulaFail`. */
export function evalNode(n: Node, env: FormulaEnv): number {
  const v = ev(n, env)
  if (!Number.isFinite(v) || Math.abs(v) > LIMIT) throw new FormulaFail('range')
  return v
}

function ev(n: Node, env: FormulaEnv): number {
  switch (n.t) {
    case 'num':
      return n.v
    case 'name': {
      // pi as a constant as well as pi()
      const v = n.name.toLowerCase() === 'pi' ? Math.PI : env.name(n.name)
      if (v === undefined) throw new FormulaFail('name', n.name)
      return v
    }
    case 'group': {
      const v = env.group?.(n.name)
      if (v === undefined) throw new FormulaFail('group', n.name)
      return v
    }
    case 'neg':
      return -ev(n.a, env)
    case 'call': {
      const v = FUNCS[n.fn].fn(n.args.map(a => ev(a, env)))
      if (!Number.isFinite(v)) throw new FormulaFail('range', n.fn)
      return v
    }
    case 'bin': {
      const a = ev(n.a, env)
      const b = ev(n.b, env)
      switch (n.op) {
        case '+':
          return a + b
        case '-':
          return a - b
        case '*':
          return a * b
        case '/':
          if (b === 0) throw new FormulaFail('divZero')
          return a / b
        case '^': {
          const r = a ** b
          if (!Number.isFinite(r)) throw new FormulaFail('range', '^')
          return r
        }
      }
    }
  }
}

/** Parsed formulas, by text (formulas are evaluated again on every change of the project). */
const parsed = new Map<string, Node | FormulaFail>()

function parsedOf(src: string): Node {
  let n = parsed.get(src)
  if (!n) {
    try {
      n = parseFormula(src)
    } catch (e) {
      if (!(e instanceof FormulaFail)) throw e
      n = e
    }
    if (parsed.size > 5000) parsed.clear()
    parsed.set(src, n)
  }
  if (n instanceof FormulaFail) throw n
  return n
}

/** Evaluate a formula text; throws `FormulaFail` (used where errors of nested formulas must pass through). */
export function evaluate(src: string, env: FormulaEnv): number {
  return evalNode(parsedOf(src.trim()), env)
}

/** Evaluate a formula text, catching its errors. */
export function evalFormula(src: string, env: FormulaEnv): FormulaResult {
  try {
    return { ok: true, value: evaluate(src, env) }
  } catch (e) {
    if (e instanceof FormulaFail) return { ok: false, error: e.error, detail: e.detail }
    throw e
  }
}

/** Only the syntax (names are not looked up). */
export function checkSyntax(src: string): FormulaResult {
  try {
    parsedOf(src.trim())
    return { ok: true, value: 0 }
  } catch (e) {
    if (e instanceof FormulaFail) return { ok: false, error: e.error, detail: e.detail }
    throw e
  }
}

/** Names and groups a formula refers to (empty for a formula that does not parse). */
export function formulaRefs(src: string): { names: string[]; groups: string[] } {
  const names = new Set<string>()
  const groups = new Set<string>()
  let root: Node
  try {
    root = parsedOf(src.trim())
  } catch {
    return { names: [], groups: [] }
  }
  const walk = (n: Node) => {
    if (n.t === 'name') names.add(n.name)
    else if (n.t === 'group') groups.add(n.name)
    else if (n.t === 'neg') walk(n.a)
    else if (n.t === 'bin') {
      walk(n.a)
      walk(n.b)
    } else if (n.t === 'call') n.args.forEach(walk)
  }
  walk(root)
  return { names: [...names], groups: [...groups] }
}

/** A formula that is just a number ("12.5", "1,5"): shown and exported as a plain value. */
export function plainNumber(src: string): number | undefined {
  const s = src.trim()
  if (!/^-?(\d+([.,]\d+)?|\.\d+)$/.test(s)) return undefined
  return Number(s.replace(',', '.'))
}

/** A name a variable may have: a letter or "_" first, then letters, digits, "_"; not a reserved name. */
export function isVariableName(name: string): boolean {
  if (!name || name.length > NAME_MAX) return false
  if (!NAME_START.test(name[0]) || ![...name].every(c => NAME_CHAR.test(c))) return false
  return !RESERVED_NAMES.has(name.toLowerCase())
}
