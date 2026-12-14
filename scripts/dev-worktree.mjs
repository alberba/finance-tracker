import { spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { availablePort, preferredPort, primaryCheckout } from './local-compose.mjs'

export function upsertEnvVar(content, key, value) {
  const line = `${key}=${value}`
  const pattern = new RegExp(`^${key}=.*$`, 'm')
  if (pattern.test(content)) return content.replace(pattern, line)
  return `${content}${content === '' || content.endsWith('\n') ? '' : '\n'}${line}\n`
}

/** The port a launcher asked for through `PORT`, or null when it is unset or not a valid port. */
export function requestedPort(value) {
  const port = Number(value)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

/**
 * The address a phone on the same Wi-Fi reaches this machine at: the first private IPv4 of a
 * physical interface (en*, eth*, wl*), not the bridges of Docker/OrbStack or a VPN tunnel.
 */
export function lanAddress(interfaces = networkInterfaces()) {
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!/^(en|eth|wl)/.test(name)) continue
    const ipv4 = addresses?.find(
      (address) =>
        address.family === 'IPv4' &&
        !address.internal &&
        /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address.address),
    )
    if (ipv4) return ipv4.address
  }
  return null
}

/** Better Auth valida origen, cookies y passkeys contra esta URL: debe coincidir con el puerto. */
function writeAuthUrl(port, host = 'localhost') {
  const devVars = resolve('.dev.vars')
  if (!existsSync(devVars)) throw new Error('Falta .dev.vars: ejecuta bun run setup:worktree.')
  const current = readFileSync(devVars, 'utf8')
  const next = upsertEnvVar(current, 'BETTER_AUTH_URL', `http://${host}:${port}`)
  if (next !== current) writeFileSync(devVars, next)
}

async function run(extraArgs) {
  const checkout = realpathSync(process.cwd())
  const own = preferredPort(checkout, primaryCheckout(checkout))
  // `--sync-url` (bun run setup:worktree) solo fija la URL con el puerto propio del worktree: no
  // arranca nada, ignora `PORT` y no la cambia por un puerto ocupado de un servidor en marcha.
  if (extraArgs[0] === '--sync-url') return writeAuthUrl(own)
  // `PORT` lo fija quien lanza el servidor (la vista previa de `.claude/launch.json` con autoPort).
  const port = await availablePort(requestedPort(process.env.PORT) ?? own)
  // `--lan`: para probar en un móvil de la misma red. El login exige que el origen sea el de
  // BETTER_AUTH_URL, así que la URL pasa a la IP de la red local (también en el ordenador).
  const lan = extraArgs.includes('--lan')
  const args = extraArgs.filter((arg) => arg !== '--lan')
  const host = lan ? lanAddress() : 'localhost'
  if (!host) throw new Error('--lan: no hay una IPv4 privada en en*/eth*/wl*. ¿Wi-Fi conectado?')
  writeAuthUrl(port, host)
  // Solo en la interfaz de la Wi-Fi: enlazar en 0.0.0.0 también expondría el servidor en
  // túneles VPN y cualquier otra red del equipo.
  if (lan) args.push('--host', host)
  console.log(`Servidor de desarrollo en http://${host}:${port}`)
  if (lan)
    console.log(
      'Ábrelo con esa URL también en el ordenador: localhost dará «invalid origin» al entrar. ' +
        'Sin --lan, bun run dev:worktree devuelve la URL a localhost.',
    )
  const child = spawn('bun', ['run', 'dev', '--port', String(port), '--strictPort', ...args], {
    stdio: 'inherit',
  })
  child.on('exit', (code, signal) => {
    process.exitCode = signal ? 1 : (code ?? 0)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
