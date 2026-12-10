import './styles.css'

import { MlightcadEngine } from './cad/mlightcad/MlightcadEngine'
import { loadFontSettings } from './app/fonts'
import { t } from './i18n'

/**
 * The open mlightcad font repository, pinned to a commit: what the fonts look like does not change under
 * the app (and nothing new is fetched from a moving branch). Update deliberately.
 */
const FONT_REPOSITORY = 'https://cdn.jsdelivr.net/gh/mlightcad/cad-data@a2610bce7800582cadf2ba205e6abaf98f84bce0/'
import { startApp } from './ui/app'

// Engine selection is the single place where a CAD engine is plugged in.
// Fonts: the repository (a company server via VITE_QL_ASSETS_URL, otherwise the open mlightcad
// repository on jsDelivr — only fonts are downloaded), or only fonts kept in this browser: an empty
// local catalog, no requests to the internet.
const fontsFromBrowserOnly = loadFontSettings().source === 'browser'
const engine = new MlightcadEngine({
  workersUrl: new URL('./workers/', document.baseURI).href,
  assetsBaseUrl: fontsFromBrowserOnly
    ? new URL('./local-assets/', document.baseURI).href
    : import.meta.env.VITE_QL_ASSETS_URL || FONT_REPOSITORY,
  pdfAssetsUrl: new URL('./pdfjs/', document.baseURI).href
})

startApp(document.getElementById('app')!, engine).catch(e => {
  console.error(e)
  document.body.textContent = t('app.startFailed', { error: (e as Error).message })
})

// Dev-only debug handle (stripped from production builds).
if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__qlEngine = engine
