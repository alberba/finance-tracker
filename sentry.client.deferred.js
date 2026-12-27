// Entrada de cliente que inyecta `@sentry/astro` (`clientInitPath` en
// `astro.config.ts`). El SDK y `sentry.client.config.js` se cargan cuando la
// página ya se ve y el navegador queda libre (o antes, con el primer fallo
// de API que reportar: `src/lib/client/sentry-loader.ts`), no en el arranque:
// así no comparten red ni hilo principal con el primer render.
//
// Los errores no capturados antes de esa carga se guardan aquí y se envían al
// iniciar el SDK. La traza de carga de página no se pierde: el SDK la abre
// desde el origen de tiempos de la navegación y lee las métricas web de los
// observadores con `buffered`.
//
// En local (`loadSentry` da `undefined`) no se carga ni se envía nada.
import { whenShown } from './src/lib/client/page-shown'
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
    for (const error of early.splice(0)) Sentry?.captureException(error)
  })
}

function whenIdle() {
  if ('requestIdleCallback' in window) window.requestIdleCallback(start, { timeout: 4000 })
  else setTimeout(start, 1000)
}

// Con la página ya a la vista. Si el arranque no llega a terminar, el SDK carga
// igualmente: es justo cuando más falta hace.
let scheduled = false
function schedule() {
  if (scheduled) return
  scheduled = true
  whenIdle()
}
whenShown(schedule)
setTimeout(schedule, 8000)
