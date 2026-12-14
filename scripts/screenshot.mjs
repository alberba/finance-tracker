import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { runningServer } from './dev-status.mjs'

// `bun run shot <ruta…>`: capturas de la app de este worktree para revisar un cambio visual.
// Los agentes escribían en cada sesión su propio script de Playwright en el scratchpad (más de
// 120 en las transcripciones): importaban @playwright/test por ruta absoluta de otro checkout,
// adivinaban el puerto, el login y la espera de carga, y las animaciones de entrada salían a medias.

const USAGE = `Uso: bun run shot <ruta…> [opciones]

  bun run shot /movimientos                    escritorio 1512 y móvil 390, datos de la demo
  bun run shot / /inversion --width 1512       solo escritorio
  bun run shot /patrimonio --account yo@x.es   con la cuenta de bun run dev:account
  bun run shot /presupuesto --theme claro-hueso --full

  --width <n,n>      anchos (por defecto 1512,390; < 600 se trata como móvil)
  --theme <nombre>   oscuro-suave | oscuro-fuerte | claro-hueso | claro-melocoton
  --account <correo> entra con la contraseña de .data/dev-account-password (dev:account)
  --full             página completa en vez de la ventana
  --out <dir>        carpeta de salida (por defecto .scratch/shots)
  --base <url>       servidor a usar (por defecto el de este worktree; lo arranca si no hay)`

const THEMES = ['oscuro-suave', 'oscuro-fuerte', 'claro-hueso', 'claro-melocoton']

/** The page to open: demo data unless an account signs in. */
export function shotUrl(base, route, { account } = {}) {
  const url = new URL(route.startsWith('/') ? route : `/${route}`, base)
  if (!account) url.searchParams.set('demo', '1')
  return url.href
}

/** File name for a route at a width: `/movimientos` at 390 → `movimientos-390.png`. */
export function shotName(route, width, theme) {
  const slug = route.replace(/^\/+|\/+$/g, '').replace(/[^\w-]+/g, '_') || 'inicio'
  return `${slug}-${width}${theme ? `-${theme}` : ''}.png`
}

async function ensureServer() {
  const running = runningServer()
  if (running) return running.url
  console.log('No hay servidor en este worktree: arrancando bun run dev:worktree…')
  // Astro deja el servidor en segundo plano cuando lo lanza un agente; aun así, en T3 muere al
  // acabar el turno. Para el usuario, que lo arranque él.
  spawn('bun', ['run', 'dev:worktree'], { stdio: 'ignore', detached: true }).unref()
  for (let i = 0; i < 120; i++) {
    await new Promise((done) => setTimeout(done, 500))
    const server = runningServer()
    if (server) return server.url
  }
  throw new Error('El servidor no arrancó en 60 s: mira .astro/dev.log.')
}

async function signIn(context, base, email) {
  const file = '.data/dev-account-password'
  if (!existsSync(file)) throw new Error(`Falta ${file}: ejecuta bun run dev:account ${email}.`)
  const response = await context.request.post(new URL('/api/auth/sign-in/email', base).href, {
    headers: { Origin: new URL(base).origin },
    data: { email, password: readFileSync(file, 'utf8').trim() },
  })
  if (!response.ok())
    throw new Error(
      `El login de ${email} falló (${response.status()}); bun run dev:status dice por qué.`,
    )
}

async function run(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      width: { type: 'string', default: '1512,390' },
      theme: { type: 'string' },
      account: { type: 'string' },
      full: { type: 'boolean', default: false },
      out: { type: 'string', default: '.scratch/shots' },
      base: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || positionals.length === 0) return console.log(USAGE)
  if (values.theme && !THEMES.includes(values.theme))
    throw new Error(`Tema desconocido: ${values.theme}. Son: ${THEMES.join(', ')}.`)
  const widths = values.width.split(',').map(Number)
  if (widths.some((width) => !Number.isInteger(width) || width < 200))
    throw new Error(`Anchos no válidos: ${values.width}.`)

  const base = values.base ?? (await ensureServer())
  const out = resolve(values.out)
  mkdirSync(out, { recursive: true })
  const browser = await chromium.launch()
  try {
    for (const width of widths) {
      const mobile = width < 600
      const context = await browser.newContext({
        viewport: { width, height: mobile ? 844 : 945 },
        deviceScaleFactor: mobile ? 2 : 1,
        isMobile: mobile,
        hasTouch: mobile,
        // Sin la entrada escalonada: la captura sale con los bloques ya en su sitio.
        reducedMotion: 'reduce',
        // Oscuro suave es el tema por defecto (DESIGN.md); --theme elige otro.
        colorScheme: 'dark',
      })
      await context.addInitScript((theme) => {
        localStorage.setItem('finance-tour-desktop-seen', '1')
        localStorage.setItem('finance-tour-mobile-seen', '1')
        if (theme) localStorage.setItem('neon-theme', theme)
      }, values.theme ?? null)
      if (values.account) await signIn(context, base, values.account)
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text())
      })
      for (const route of positionals) {
        await page.goto(shotUrl(base, route, values))
        await page.locator('html[data-finance-ready="true"]').waitFor({ timeout: 30_000 })
        await page.waitForLoadState('networkidle').catch(() => {})
        await page.evaluate(() => document.fonts.ready)
        const path = resolve(out, shotName(route, width, values.theme))
        await page.screenshot({ path, fullPage: values.full })
        console.log(path)
      }
      if (errors.length) console.log(`Errores de consola a ${width}px:\n  ${errors.join('\n  ')}`)
      await context.close()
    }
  } finally {
    await browser.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
