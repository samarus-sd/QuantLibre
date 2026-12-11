import { defineConfig, loadEnv, type Plugin } from 'vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'

import vercel from './vercel.json'

// Worker bundles of the CAD engine are served from /workers next to the app.
// The DWG parser (LibreDWG, GPL-3.0) is a separate, replaceable component.
const WORKERS = [
  'node_modules/@mlightcad/libredwg-converter/dist/libredwg-parser-worker.js',
  'node_modules/@mlightcad/libredwg-converter/dist/libredwg-web.wasm',
  'node_modules/@mlightcad/cad-simple-viewer/dist/mtext-renderer-worker.js'
]

/**
 * PDF.js of the PDF import (`@mlightcad/cad-pdf-plugin` bundles PDF.js 5.7.284): its worker, CMaps and standard
 * fonts are served from /pdfjs next to the app — the app's strict policy applies there (no 'unsafe-eval'), and
 * nothing is fetched from a CDN. `pdfjs-dist` is pinned to the version the plugin bundles: the worker must match.
 */
const PDFJS = [
  { src: 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs', dest: 'pdfjs' },
  { src: 'node_modules/pdfjs-dist/cmaps', dest: 'pdfjs' },
  { src: 'node_modules/pdfjs-dist/standard_fonts', dest: 'pdfjs' },
  // decoders of JPEG 2000 and JBIG2 pictures (scans) and of colour profiles; not quickjs-eval (PDF scripts)
  ...['jbig2.wasm', 'jbig2_nowasm_fallback.js', 'openjpeg.wasm', 'openjpeg_nowasm_fallback.js', 'qcms_bg.wasm'].map(f => ({
    src: `node_modules/pdfjs-dist/wasm/${f}`,
    dest: 'pdfjs/wasm'
  }))
]

/**
 * The PDF plugin carries the PDF.js worker inline, as a 1 MB `data:` URL, which the app's Content-Security-Policy
 * refuses (and which would weigh on the bundle). It is replaced by the copy in /pdfjs, whose URL the engine sets
 * in `globalThis.__qlPdfWorkerSrc` before loading the plugin. The plugin also gives PDF.js no `wasmUrl`, so JPEG
 * 2000 and JBIG2 pictures (scans) could not be decoded: it is added from `globalThis.__qlPdfWasmUrl`. The build
 * stops if the plugin no longer looks so.
 */
function pdfWorkerFromApp(): Plugin {
  const inline = /const (\w+) = new URL\("data:text\/javascript;base64,[A-Za-z0-9+/=]+"(?:, import\.meta\.url)?\);\s*(\w+)\.workerSrc = \1\.href;/
  const params = /(function \w+\(\w+\) \{\s*return \{\s*data: \w+,\s*\.\.\.\w+\(\w+\),\s*cMapPacked: !0)/
  return {
    name: 'quantlibre-pdf-worker',
    transform(code, id) {
      if (!/cad-pdf-plugin[\\/]dist[\\/]cad-pdf-plugin-cad-pdf-plugin-[\w-]+\.js$/.test(id.split('?')[0])) return null
      if (!inline.test(code)) throw new Error('@mlightcad/cad-pdf-plugin: the inline PDF.js worker was not found — check vite.config.ts')
      if (!params.test(code)) throw new Error('@mlightcad/cad-pdf-plugin: the PDF.js document parameters were not found — check vite.config.ts')
      return { code: code.replace(inline, '$2.workerSrc = globalThis.__qlPdfWorkerSrc || "";').replace(params, '$1, wasmUrl: globalThis.__qlPdfWasmUrl'), map: null }
    }
  }
}

type HeaderRule = { source: string; headers: { key: string; value: string }[] }
const RULES = (vercel as { headers: HeaderRule[] }).headers.map(r => ({ re: new RegExp(`^${r.source}$`), headers: r.headers }))

/**
 * Headers of a path by the rules of vercel.json (one source for production and the local dev / preview
 * servers, so what is tested locally is what is deployed). Rules apply by path, as on Vercel: the app gets
 * the strict Content-Security-Policy; the engine's workers (served from /workers) get one that also allows
 * 'unsafe-eval', which the WebAssembly glue of the DWG parser needs — before, workers had no policy at all.
 */
export function headersFor(path: string, local = false): Record<string, string> {
  const out: Record<string, string> = {}
  for (const r of RULES) if (r.re.test(path)) for (const h of r.headers) out[h.key] = h.value
  // HSTS is meaningless on http://127.0.0.1; cache rules would only get in the way of development
  if (local) {
    delete out['Strict-Transport-Security']
    delete out['Cache-Control']
  }
  return out
}

/** The dev and preview servers send the vercel.json headers by path (Vite's own `headers` apply to every path). */
function vercelHeaders(): Plugin {
  type Middlewares = { use(fn: (req: unknown, res: unknown, next: () => void) => void): unknown }
  const wire = (m: Middlewares) =>
    m.use((req, res, next) => {
      const path = ((req as { url?: string }).url ?? '/').split('?')[0]
      for (const [k, v] of Object.entries(headersFor(path, true))) (res as { setHeader(k: string, v: string): unknown }).setHeader(k, v)
      next()
    })
  return {
    name: 'quantlibre-headers',
    // before the plugin that serves /workers: its responses (including 304 on a reload) must carry the
    // headers, or the cross-origin isolated page refuses the worker and parsing hangs silently
    enforce: 'pre',
    configureServer: server => void wire(server.middlewares as unknown as Middlewares),
    configurePreviewServer: server => void wire(server.middlewares as unknown as Middlewares)
  }
}

/**
 * The Content-Security-Policy is defined in vercel.json (HTTP headers, by path). The page gets the app's
 * policy as a meta tag too (without frame-ancestors, not allowed there) so that it also applies on any
 * static host. A font repository set by VITE_QL_ASSETS_URL must be allowed by every policy: the build
 * stops otherwise.
 */
function cspFromVercel(assetsUrl: string | undefined): Plugin {
  const policy = headersFor('/')['Content-Security-Policy'] ?? ''
  const policies = RULES.flatMap(r => r.headers.filter(h => h.key === 'Content-Security-Policy').map(h => h.value))
  return {
    name: 'quantlibre-csp',
    transformIndexHtml(html) {
      if (assetsUrl) {
        let origin: string
        try {
          origin = new URL(assetsUrl).origin
        } catch {
          throw new Error('VITE_QL_ASSETS_URL is not a valid URL')
        }
        if (!policies.every(p => p.includes(origin)))
          throw new Error(`VITE_QL_ASSETS_URL: add ${origin} to connect-src and font-src of every Content-Security-Policy in vercel.json`)
      }
      const meta = policy
        .split(';')
        .map(d => d.trim())
        .filter(d => d && !d.startsWith('frame-ancestors'))
        .join('; ')
      return html.replace(/(<meta http-equiv="Content-Security-Policy" content=")[^"]*(")/, `$1${meta}$2`)
    }
  }
}

/**
 * Visit statistics of the deployed app (Vercel Web Analytics: no cookies, no stored IP addresses, page views only).
 * The script is served by Vercel from the app's own origin, so the strict Content-Security-Policy needs no change.
 * It is added only to builds made on Vercel (`VERCEL=1`): local builds and the dev server send nothing.
 */
function vercelAnalytics(onVercel: boolean): Plugin {
  return {
    name: 'quantlibre-analytics',
    apply: 'build',
    transformIndexHtml: () =>
      onVercel ?[{ tag: 'script', attrs: { defer: true, src: '/_vercel/insights/script.js' }, injectTo: 'head' }] : []
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_')
  return {
    base: './',
    plugins: [
      vercelHeaders(),
      viteStaticCopy({ targets: [...WORKERS.map(src => ({ src, dest: 'workers' })), ...PDFJS] }),
      pdfWorkerFromApp(),
      cspFromVercel(env.VITE_QL_ASSETS_URL),
      vercelAnalytics(loadEnv(mode, '.', 'VERCEL').VERCEL === '1')
    ],
    // not pre-bundled in development, so that `pdfWorkerFromApp` sees its files there too
    optimizeDeps: { exclude: ['@mlightcad/cad-pdf-plugin'] },
    server: { host: '127.0.0.1', port: 5180, strictPort: true },
    preview: { host: '127.0.0.1', port: 5181, strictPort: true },
    build: {
      target: 'es2022',
      // no source maps in production: the deployed app does not publish its sources
      sourcemap: false,
      chunkSizeWarningLimit: 8000
    },
    test: {
      include: ['tests/**/*.test.ts'],
      environment: 'node'
    }
  }
}) as never
