// Entrada de cliente que inyecta `@sentry/astro` (`clientInitPath` en
// `astro.config.ts`). El SDK y `sentry.client.config.js` se cargan cuando la
// página ya ha cargado y el navegador queda libre (o antes, con el primer fallo
// de API que reportar: `src/lib/client/sentry-loader.ts`), no en el arranque:
// así no comparten red ni hilo principal con el primer render.
//
// Los errores no capturados antes de esa carga se guardan aquí y se envían al
// iniciar el SDK. La traza de carga de página no se pierde: el SDK la abre
// desde el origen de tiempos de la navegación y lee las métricas web de los
// observadores con `buffered`.
import { loadSentry } from './src/lib/client/sentry-loader'

const early = []
const remember = (event) => {
  early.push(event.type === 'unhandledrejection' ? event.reason : (event.error ?? event.message))
}
window.addEventListener('error', remember)
window.addEventListener('unhandledrejection', remember)

function start() {
  void loadSentry().then((Sentry) => {
    window.removeEventListener('error', remember)
    window.removeEventListener('unhandledrejection', remember)
    for (const error of early.splice(0)) Sentry.captureException(error)
  })
}

function whenIdle() {
  if ('requestIdleCallback' in window) window.requestIdleCallback(start, { timeout: 4000 })
  else setTimeout(start, 1000)
}

if (document.readyState === 'complete') whenIdle()
else window.addEventListener('load', whenIdle, { once: true })
