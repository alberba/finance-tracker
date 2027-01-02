import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, relative, resolve } from 'node:path'
import { parseArgs, parseEnv } from 'node:util'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { runningServer } from './dev-status.mjs'
import { e2eBuild } from './lib/e2e-build.mjs'
import { availablePort, preferredPort, primaryCheckout } from './local-compose.mjs'

// `bun run shot <ruta…>`: capturas de la app de este worktree para revisar un cambio visual.
// Los agentes escribían en cada sesión su propio script de Playwright en el scratchpad (más de
// 120 en las transcripciones): importaban @playwright/test por ruta absoluta de otro checkout,
// adivinaban el puerto, el login y la espera de carga, y las animaciones de entrada salían a medias.

const USAGE = `Uso: bun run shot <ruta…> [opciones]

  bun run shot /movimientos                    escritorio 1512 y móvil 390, datos de la demo
  bun run shot / /inversion --width 1512       solo escritorio
  bun run shot /patrimonio --account yo@x.es   con la cuenta de bun run dev:account
  bun run shot /presupuesto --theme claro-hueso --full
  bun run shot /inversion --empty --click "Nueva operación|Apuntar"
  bun run shot .scratch/propuesta.html         un prototipo: un fichero .html en vez de una ruta

  --click <nombre>   pulsa un botón, enlace o pestaña antes de capturar; se repite para
                     encadenar pasos. «a|b»: el que esté a la vista (el nombre cambia en móvil);
                     admite el contador del nombre accesible («Conexiones 2»)
  --step <acción>    repetible y en orden: click:<nombre>, drag:x1,y1>x2,y2 o wait:<ms>
  --sheet            además, una hoja (hoja.png) con todas las capturas juntas y su nombre. Con
                     ficheros .png en vez de rutas, junta los que ya hay
  --video <archivo>  graba un .webm de la interacción (exige una ruta y un --width)
  --empty            usuario nuevo sin cuentas ni movimientos, sin puesta en marcha ni visita

  --width <n,n>      anchos (por defecto 1512,390; < 600 se trata como móvil)
  --height <n>       alto de la ventana (por defecto 945 escritorio, 1080 desde 1920, 844 móvil)
  --theme <nombre>   oscuro-suave | oscuro-fuerte | claro-hueso | claro-melocoton
  --account <correo> entra con la contraseña de .data/dev-account-password (dev:account)
  --full             página completa en vez de la ventana
  --out <dir>        carpeta de salida (por defecto .scratch/shots)
  --base <url>       servidor a usar (por defecto el de este worktree; si no hay, sirve la
                     compilación del código actual y la para al acabar)`

const SERVER_LOG = '.scratch/shot-server.log'
const THEMES = ['oscuro-suave', 'oscuro-fuerte', 'claro-hueso', 'claro-melocoton']

/** A prototype in a file of its own, not a page of the app. */
export const isPrototype = (route) => route.endsWith('.html')

/** A capture already taken, to put on the sheet. */
const isCapture = (route) => route.endsWith('.png')

/** The page that puts captures side by side, each under its name and all of one height. */
export function sheetHtml(captures) {
  const escape = (text) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`)
  const figures = captures.map(
    ({ name, png }) =>
      `<figure><figcaption>${escape(name)}</figcaption><img src="data:image/png;base64,${png.toString('base64')}"></figure>`,
  )
  return `<!doctype html><style>
    body { margin: 0; padding: 16px; display: flex; flex-wrap: wrap; gap: 16px; background: #888; font: 16px sans-serif }
    figure { margin: 0 } figcaption { padding-bottom: 4px } img { display: block; height: 560px }
  </style>${figures.join('')}`
}

/** The window height that goes with a width when none is given. */
export function defaultHeight(width) {
  if (width < 600) return 844
  return width < 1920 ? 945 : 1080
}

/** The page to open: demo data unless an account signs in or the user is an empty one. */
export function shotUrl(base, route, { account, empty } = {}) {
  if (isPrototype(route)) return pathToFileURL(resolve(route)).href
  const url = new URL(route.startsWith('/') ? route : `/${route}`, base)
  if (!account && !empty) url.searchParams.set('demo', '1')
  return url.href
}

/**
 * File name for a route at a width: `/movimientos` at 390 → `movimientos-390.png`. What was clicked
 * is part of it, so the states of one route do not overwrite each other.
 * @param {string} route
 * @param {number} width
 * @param {{ theme?: string, click?: string[], empty?: boolean }} [options]
 */
export function shotName(route, width, { theme, click = [], empty } = {}) {
  const slug = (text) =>
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^\w-]+/g, '_')
      .replace(/^_+|_+$/g, '')
  const name = isPrototype(route) ? basename(route, '.html') : route
  const parts = [slug(name) || 'inicio', ...click.map((name) => slug(name.split('|')[0]))]
  return `${[...parts, ...(empty ? ['vacio'] : []), width, ...(theme ? [theme] : [])].join('-')}.png`
}

/** Accessible name pattern: exact or with the count/badge a control adds («Conexiones 2»). */
export function clickNamePattern(name) {
  const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped}(?:\\s+\\d+)?$`)
}

/** The names `--click` accepts on a page, from its ARIA snapshot. */
export function controlNames(snapshot) {
  const names = [
    ...snapshot.matchAll(/^\s*- '?(?:button|link|tab|radio|menuitemradio) "((?:[^"\\]|\\.)*)"/gm),
  ].map((match) => match[1].replaceAll('\\"', '"'))
  return [...new Set(names)]
}

/** Parses `x1,y1>x2,y2` into two viewport points. */
export function parseDrag(value) {
  const match = /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)>(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(
    value.trim(),
  )
  if (!match) throw new Error(`--step drag inválido: "${value}". Usa drag:x1,y1>x2,y2.`)
  const [x1, y1, x2, y2] = match.slice(1).map(Number)
  return { from: { x: x1, y: y1 }, to: { x: x2, y: y2 } }
}

/** Parses one `--step`: click:<name>, drag:x1,y1>x2,y2 or wait:<ms>. */
export function parseStep(value) {
  const colon = value.indexOf(':')
  if (colon < 0) {
    throw new Error(
      `--step desconocido: "${value}". Usa click:<nombre>, drag:x1,y1>x2,y2 o wait:<ms>.`,
    )
  }
  const kind = value.slice(0, colon).trim()
  const body = value.slice(colon + 1)
  if (kind === 'click') {
    if (!body.trim()) throw new Error('--step click necesita un nombre: click:<nombre>.')
    return { kind: 'click', name: body }
  }
  if (kind === 'drag') return { kind: 'drag', ...parseDrag(body) }
  if (kind === 'wait') {
    const ms = Number(body)
    if (!Number.isFinite(ms) || ms < 0) throw new Error(`--step wait inválido: "${value}".`)
    return { kind: 'wait', ms }
  }
  throw new Error(
    `--step desconocido: "${value}". Usa click:<nombre>, drag:x1,y1>x2,y2 o wait:<ms>.`,
  )
}

/**
 * This worktree's dev server if it is up. If not, the production build of the current sources, the one
 * the E2E suites share, over the local database: a cold dev server compiled every module on request.
 */
async function ensureServer() {
  const running = runningServer()
  if (running) return { url: running.url, stop: () => {} }
  if (!existsSync('.dev.vars')) throw new Error('Falta .dev.vars: ejecuta bun run setup:worktree.')
  const output = e2eBuild(process.env, { quiet: true })
  const checkout = realpathSync(process.cwd())
  const port = await availablePort(preferredPort(checkout, primaryCheckout(checkout)))
  const url = `http://localhost:${port}`
  const server = spawn(process.execPath, [resolve('server/node.mjs'), output], {
    stdio: ['ignore', 'ignore', openSync(SERVER_LOG, 'w')],
    env: {
      ...parseEnv(readFileSync('.dev.vars', 'utf8')),
      ...process.env,
      SQLITE_PATH: resolve(process.env.SQLITE_PATH ?? '.data/finance.sqlite'),
      BETTER_AUTH_URL: url,
      HOST: 'localhost',
      PORT: String(port),
    },
  })
  const stop = () => void server.kill('SIGTERM')
  process.once('exit', stop)
  for (let i = 0; i < 300 && server.exitCode === null; i++) {
    const response = await fetch(new URL('/login', url)).catch(() => null)
    if (response?.ok) return { url, stop }
    await new Promise((done) => setTimeout(done, 100))
  }
  stop()
  throw new Error(`El servidor de la compilación no arrancó: mira ${SERVER_LOG}.`)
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

/**
 * A new user with no accounts or movements, through the same local test identity as the E2E suite
 * (TEST_AUTH_ENABLED, which setup:worktree sets), with the setup wizard and
 * the tour done: the tour would leave the requested route for the dashboard.
 */
async function enterEmpty(context, base) {
  const email = `shot-${randomUUID()}@shot.test`
  const identity = { 'X-Test-User-Email': email }
  await context.setExtraHTTPHeaders(identity)
  const call = async (method, path, options = {}) => {
    const response = await context.request[method](new URL(path, base).href, {
      ...options,
      headers: { ...identity, ...options.headers },
    })
    if (!response.ok())
      throw new Error(`--empty: ${path} respondió ${response.status()}: ${await response.text()}`)
    return response.json()
  }
  await call('post', '/api/state/initialize', { data: {} })
  const { user } = await call('get', '/api/session')
  await call('post', '/api/sync', {
    headers: { 'X-Finance-User-Id': user.id },
    data: {
      commands: [
        {
          commandId: randomUUID(),
          action: 'settingsUpdate',
          patch: {
            onboardingPresented: true,
            onboardingCompleted: true,
            tourDesktopSeen: true,
            tourMobileSeen: true,
          },
        },
      ],
    },
  })
}

/** Waits for the network and finite animations to settle. */
async function settle(page) {
  await page.waitForLoadState('networkidle').catch(() => {})
  // Finite animations only: an endless one never finishes.
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
        .map((animation) => animation.finished),
    ),
  )
}

/** Clicks the visible control of that name (`a|b`: either), and lets what it opens settle. */
async function clickByName(page, names) {
  // An open dialog covers the page: only what is inside can be pressed.
  const dialog = page.locator('dialog[open]').last()
  const root = (await dialog.count()) ? dialog : page
  const controls = names
    .split('|')
    .flatMap((name) =>
      ['button', 'link', 'tab', 'radio', 'menuitemradio'].map((role) =>
        root.getByRole(role, { name: clickNamePattern(name) }),
      ),
    )
    .reduce((all, one) => all.or(one))
  await controls
    .filter({ visible: true })
    .first()
    .click({ timeout: 10_000 })
    .catch(async (error) => {
      const visible = await controls.filter({ visible: true }).count()
      if (visible) throw new Error(`--click "${names}": no se pudo pulsar.\n${error.message}`)
      const available = controlNames(
        await ((await dialog.count()) ? dialog : page.locator('body')).ariaSnapshot(),
      )
      throw new Error(
        `--click "${names}": no hay ningún control con ese nombre. Los de la página son:\n  ${available.join('\n  ')}`,
      )
    })
  await settle(page)
}

async function dragBy(page, { from, to }) {
  await page.mouse.move(from.x, from.y, { steps: 8 })
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 18 })
  await page.mouse.up()
  await settle(page)
}

async function runStep(page, step) {
  if (step.kind === 'click') await clickByName(page, step.name)
  else if (step.kind === 'drag') await dragBy(page, step)
  else await page.waitForTimeout(step.ms)
}

async function run(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      width: { type: 'string', default: '1512,390' },
      theme: { type: 'string' },
      account: { type: 'string' },
      click: { type: 'string', multiple: true, default: [] },
      step: { type: 'string', multiple: true, default: [] },
      video: { type: 'string' },
      sheet: { type: 'boolean', default: false },
      empty: { type: 'boolean', default: false },
      full: { type: 'boolean', default: false },
      out: { type: 'string', default: '.scratch/shots' },
      base: { type: 'string' },
      height: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || positionals.length === 0) return console.log(USAGE)
  if (values.theme && !THEMES.includes(values.theme))
    throw new Error(`Tema desconocido: ${values.theme}. Son: ${THEMES.join(', ')}.`)
  if (values.account && values.empty) throw new Error('--account y --empty se excluyen.')
  const widths = values.width.split(',').map(Number)
  if (widths.some((width) => !Number.isInteger(width) || width < 200))
    throw new Error(`Anchos no válidos: ${values.width}.`)
  const taken = positionals.filter(isCapture)
  const routes = positionals.filter((route) => !isCapture(route))
  if (taken.length && !values.sheet) throw new Error('Un .png solo se usa con --sheet.')
  if (values.sheet && values.video) throw new Error('--sheet y --video se excluyen.')
  const missing = positionals.find(
    (route) => (isPrototype(route) || isCapture(route)) && !existsSync(route),
  )
  if (missing) throw new Error(`No existe ${missing}.`)
  const height = values.height === undefined ? null : Number(values.height)
  if (height !== null && (!Number.isInteger(height) || height < 200))
    throw new Error(`Alto no válido: ${values.height}.`)
  const steps = [
    ...values.click.map((name) => ({ kind: 'click', name })),
    ...values.step.map(parseStep),
  ]
  const targetVideo = values.video ? resolve(values.video) : null
  if (targetVideo && (positionals.length !== 1 || widths.length !== 1)) {
    throw new Error('--video graba una ruta y un ancho: pasa una sola ruta y --width <n>.')
  }

  const out = resolve(values.out)
  if (!targetVideo) mkdirSync(out, { recursive: true })
  const videoDir = targetVideo ? mkdtempSync(resolve(tmpdir(), 'finance-shot-')) : null
  const server =
    values.base || routes.every(isPrototype)
      ? { url: values.base ?? '', stop: () => {} }
      : await ensureServer()
  const base = server.url
  const browser = await chromium.launch().catch((error) => {
    if (videoDir) rmSync(videoDir, { recursive: true, force: true })
    server.stop()
    throw error
  })
  try {
    const shots = []
    // Each width has its own context: they are taken at once.
    const capture = async (width) => {
      const mobile = width < 600
      const viewportHeight = height ?? defaultHeight(width)
      const context = await browser.newContext({
        viewport: { width, height: viewportHeight },
        deviceScaleFactor: mobile ? 2 : 1,
        isMobile: mobile,
        hasTouch: mobile,
        // Sin la entrada escalonada: la captura sale con los bloques ya en su sitio.
        reducedMotion: targetVideo ? 'no-preference' : 'reduce',
        // Oscuro suave es el tema por defecto (DESIGN.md); --theme elige otro.
        colorScheme: 'dark',
        ...(videoDir
          ? { recordVideo: { dir: videoDir, size: { width, height: viewportHeight } } }
          : {}),
      })
      await context.addInitScript((theme) => {
        localStorage.setItem('finance-tour-desktop-seen', '1')
        localStorage.setItem('finance-tour-mobile-seen', '1')
        if (theme) localStorage.setItem('neon-theme', theme)
      }, values.theme ?? null)
      if (targetVideo) {
        // The pointer, visible in evidence videos.
        await context.addInitScript(() => {
          const mount = () => {
            const dot = document.createElement('div')
            dot.style.cssText =
              'position:fixed;left:0;top:0;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:9999px;border:2px solid white;background:oklch(0.65 0.2 250 / .9);box-shadow:0 2px 10px rgb(0 0 0 / .5);pointer-events:none;z-index:2147483647;transition:transform 80ms linear'
            document.addEventListener('mousemove', (event) => {
              dot.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`
            })
            document.body.append(dot)
          }
          if (document.body) mount()
          else document.addEventListener('DOMContentLoaded', mount)
        })
      }
      if (values.account) await signIn(context, base, values.account)
      if (values.empty) await enterEmpty(context, base)
      const page = await context.newPage()
      const video = targetVideo ? page.video() : null
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text())
      })
      for (const route of routes) {
        await page.goto(shotUrl(base, route, values))
        if (!isPrototype(route))
          await page.locator('html[data-finance-ready="true"]').waitFor({ timeout: 30_000 })
        await page.waitForLoadState('networkidle').catch(() => {})
        await page.evaluate(() => document.fonts.ready)
        const pause = (ms) => (targetVideo ? page.waitForTimeout(ms) : Promise.resolve())
        await pause(600)
        for (const step of steps) {
          await pause(250)
          await runStep(page, step)
          await pause(350)
        }
        if (targetVideo) {
          await pause(900)
          await context.close()
          if (!video) throw new Error('No se pudo grabar el vídeo.')
          const recorded = await video.path()
          mkdirSync(dirname(targetVideo), { recursive: true })
          copyFileSync(recorded, targetVideo)
          console.log(targetVideo)
        } else {
          const path = resolve(out, shotName(route, width, values))
          // The desktop zoom makes `fullPage` alone wider than the page.
          const clip = values.full
            ? await page.evaluate(() => {
                const { scrollWidth: width, scrollHeight: height } = document.documentElement
                return { x: 0, y: 0, width, height }
              })
            : undefined
          await page.screenshot({ path, fullPage: values.full, clip })
          console.log(path)
          shots.push(path)
        }
      }
      if (errors.length) console.log(`Errores de consola a ${width}px:\n  ${errors.join('\n  ')}`)
      if (!targetVideo) await context.close()
    }
    if (routes.length) await Promise.all(widths.map(capture))
    if (values.sheet) {
      const captures = [...taken, ...shots.sort()].map((path) => ({
        name: relative(process.cwd(), path).replace('.scratch/shots/', ''),
        png: readFileSync(path),
      }))
      const page = await browser.newPage({ viewport: { width: 1900, height: 600 } })
      await page.setContent(sheetHtml(captures), { waitUntil: 'load' })
      const path = resolve(out, 'hoja.png')
      await page.screenshot({ path, fullPage: true })
      console.log(path)
    }
  } finally {
    await browser.close()
    if (videoDir) rmSync(videoDir, { recursive: true, force: true })
    server.stop()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
