// Internationalisation. Pure module (no DOM): used by the core, tools and UI.
// English is the source language and the default; add a locale = add a dictionary with the same keys.
import { en, type MessageKey } from './en'
import { es } from './es'
import { ru } from './ru'

export type { MessageKey }

/** Order = order in the language menu. `cad` — locale passed to the CAD engine's own UI. */
export const LOCALES = {
  en: { name: 'English', intl: 'en-GB', cad: 'en', messages: en as Record<MessageKey, string> },
  es: { name: 'Español', intl: 'es-ES', cad: 'en', messages: es },
  ru: { name: 'Русский', intl: 'ru-RU', cad: 'en', messages: ru }
} as const

export type Locale = keyof typeof LOCALES

let current: Locale = 'en'
const listeners = new Set<(l: Locale) => void>()

export function isLocale(v: unknown): v is Locale {
  return typeof v === 'string' && v in LOCALES
}

/** Initial locale: saved choice, otherwise English (the product language), not the browser's. */
export function detectLocale(saved?: string | null): Locale {
  return isLocale(saved) ? saved : 'en'
}

/**
 * The CAD engine's own visible texts (its notification centre, messages, progress) in a language:
 * the `cadui.<path>` keys without the prefix. The engine has no Spanish or Russian of its own.
 */
export function engineTexts(l: Locale = current): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(LOCALES[l].messages)) if (k.startsWith('cadui.')) out[k.slice('cadui.'.length)] = v
  return out
}

export function getLocale(): Locale {
  return current
}

export function intlLocale(): string {
  return LOCALES[current].intl
}

export function setLocale(l: Locale): void {
  if (l === current) return
  current = l
  listeners.forEach(fn => fn(l))
}

export function onLocaleChange(fn: (l: Locale) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/**
 * Translate a key; `{name}` placeholders are replaced from params. Plural forms follow the language's
 * rules (Intl.PluralRules): `{n, plural, one {# zone} other {# zones}}` — `#` is the number; `=0 {…}` matches
 * the exact number; a category missing in the message falls back to `other`. Missing keys fall back to English.
 */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return tIn(current, key, params)
}

/** Translate into a given language, whatever the interface shows (names that must mean the same in every language). */
export function tIn(locale: Locale, key: MessageKey, params?: Record<string, string | number>): string {
  const msg = LOCALES[locale].messages[key] ?? en[key] ?? key
  if (!params) return msg
  return fill(plurals(msg, params, locale), params)
}

const PLURAL = /\{(\w+), plural,((?:\s*=?\w+\s*\{[^{}]*\})+)\s*\}/g
const pluralRules = new Map<string, Intl.PluralRules>()

function plurals(msg: string, params: Record<string, string | number>, lang: Locale): string {
  if (!msg.includes(', plural,')) return msg
  const locale = LOCALES[lang].intl
  let rules = pluralRules.get(locale)
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(locale)))
  return msg.replace(PLURAL, (m, name: string, body: string) => {
    const v = params[name]
    if (v === undefined) return m
    const forms = new Map([...body.matchAll(/(=?\w+)\s*\{([^{}]*)\}/g)].map(x => [x[1], x[2]] as const))
    const form = forms.get(`=${Number(v)}`) ?? forms.get(rules!.select(Number(v))) ?? forms.get('other') ?? ''
    return form.replace(/#/g, String(v))
  })
}

function fill(msg: string, params: Record<string, string | number>): string {
  return msg.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m))
}

/** Decimal separator of the interface language: what spreadsheets of that language expect. */
export function decimalSeparator(): '.' | ',' {
  const part = new Intl.NumberFormat(LOCALES[current].intl).formatToParts(1.5).find(p => p.type === 'decimal')
  return part?.value === ',' ? ',' : '.'
}

/** Translate a dynamic key (e.g. built from data) with a fallback when it is unknown. */
export function tOr(key: string, fallback: string, params?: Record<string, string | number>): string {
  return key in en ? t(key as MessageKey, params) : fallback
}
