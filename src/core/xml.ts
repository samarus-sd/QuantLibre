// A minimal XML reader for the parts of Office files (.xlsx): elements, attributes, text, with the offsets of
// every element in the source so that a file can be changed in place. Untrusted input: no DTD (a document type
// is refused, so no entity expansion), a limit on elements, no external anything. Pure: no DOM.

export interface XmlEl {
  /** Name as written, with its prefix ("x:row"). */
  name: string
  /** Name without the namespace prefix ("row"). */
  local: string
  attrs: Record<string, string>
  children: (XmlEl | string)[]
  /** Offsets in the source: the element from "<" to after its end tag; `inner` — between the tags. */
  start: number
  end: number
  innerStart: number
  innerEnd: number
  selfClosing: boolean
}

export class XmlError extends Error {}

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

export function decodeXml(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    }
    return ENT[e] ?? m
  })
}

/** Text for XML: markup characters escaped, characters XML does not allow removed. */
export function encodeXml(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const localName = (n: string) => n.slice(n.indexOf(':') + 1)

/** Parse a document; returns its root element. Throws `XmlError`. */
export function parseXml(src: string, maxElements = 3_000_000): XmlEl {
  const root: XmlEl = { name: '#document', local: '#document', attrs: {}, children: [], start: 0, end: src.length, innerStart: 0, innerEnd: src.length, selfClosing: false }
  const stack: XmlEl[] = [root]
  let count = 0
  let i = 0
  const n = src.length
  while (i < n) {
    const lt = src.indexOf('<', i)
    const textEnd = lt < 0 ? n : lt
    if (textEnd > i) {
      const text = src.slice(i, textEnd)
      if (/\S/.test(text)) stack[stack.length - 1].children.push(decodeXml(text))
    }
    if (lt < 0) break
    i = lt
    if (src.startsWith('<?', i)) {
      const e = src.indexOf('?>', i + 2)
      if (e < 0) throw new XmlError('<?')
      i = e + 2
      continue
    }
    if (src.startsWith('<!--', i)) {
      const e = src.indexOf('-->', i + 4)
      if (e < 0) throw new XmlError('<!--')
      i = e + 3
      continue
    }
    if (src.startsWith('<![CDATA[', i)) {
      const e = src.indexOf(']]>', i + 9)
      if (e < 0) throw new XmlError('CDATA')
      stack[stack.length - 1].children.push(src.slice(i + 9, e))
      i = e + 3
      continue
    }
    if (src.startsWith('<!', i)) throw new XmlError('DOCTYPE')
    if (src[i + 1] === '/') {
      const e = src.indexOf('>', i + 2)
      if (e < 0) throw new XmlError('</')
      const name = src.slice(i + 2, e).trim()
      const top = stack.pop()
      if (!top || top === root || top.name !== name) throw new XmlError(`</${name}>`)
      top.innerEnd = i
      top.end = e + 1
      i = e + 1
      continue
    }
    // a start tag: name, attributes (quoted values may hold ">"), "/>" or ">"
    let j = i + 1
    while (j < n && !/[\s/>]/.test(src[j])) j++
    const name = src.slice(i + 1, j)
    if (!name) throw new XmlError('<')
    const attrs: Record<string, string> = {}
    for (;;) {
      while (j < n && /\s/.test(src[j])) j++
      if (j >= n) throw new XmlError(`<${name}`)
      if (src[j] === '>' || (src[j] === '/' && src[j + 1] === '>')) break
      let k = j
      while (k < n && !/[\s=/>]/.test(src[k])) k++
      const an = src.slice(j, k)
      while (k < n && /\s/.test(src[k])) k++
      if (src[k] !== '=') throw new XmlError(`${name} ${an}`)
      k++
      while (k < n && /\s/.test(src[k])) k++
      const q = src[k]
      if (q !== '"' && q !== "'") throw new XmlError(`${name} ${an}`)
      const e = src.indexOf(q, k + 1)
      if (e < 0) throw new XmlError(`${name} ${an}`)
      if (an !== '__proto__' && an !== 'constructor' && an !== 'prototype') attrs[an] = decodeXml(src.slice(k + 1, e))
      j = e + 1
    }
    if (++count > maxElements) throw new XmlError('size')
    const selfClosing = src[j] === '/'
    const end = selfClosing ? j + 2 : j + 1
    const el: XmlEl = { name, local: localName(name), attrs, children: [], start: i, end, innerStart: end, innerEnd: end, selfClosing }
    stack[stack.length - 1].children.push(el)
    if (!selfClosing) stack.push(el)
    i = end
  }
  if (stack.length !== 1) throw new XmlError(`<${stack[stack.length - 1].name}>`)
  return root
}

/** Child elements by local name. */
export function kids(el: XmlEl, local?: string): XmlEl[] {
  const out: XmlEl[] = []
  for (const c of el.children) if (typeof c !== 'string' && (!local || c.local === local)) out.push(c)
  return out
}

export function kid(el: XmlEl, local: string): XmlEl | undefined {
  for (const c of el.children) if (typeof c !== 'string' && c.local === local) return c
  return undefined
}

/** All text inside an element. */
export function textOf(el: XmlEl): string {
  let s = ''
  for (const c of el.children) s += typeof c === 'string' ? c : textOf(c)
  return s
}

/** An attribute by local name (any prefix). */
export function attr(el: XmlEl, local: string): string | undefined {
  if (el.attrs[local] !== undefined) return el.attrs[local]
  for (const [k, v] of Object.entries(el.attrs)) if (localName(k) === local) return v
  return undefined
}
