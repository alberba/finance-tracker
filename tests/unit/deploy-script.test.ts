import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

let folder: string | undefined
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true })
  folder = undefined
})

type Failure =
  | 'migracion'
  | 'prueba'
  | 'copia'
  | 'nueva'
  | 'anterior'
  | 'rechazo'
  | 'bloqueo'
  | 'puerto'
  | 'enferma'

/** Deploys the image «nueva» over the running «anterior»; `breaks` says what goes wrong. */
function deploy(
  breaks: Failure[],
  { serving = 'anterior', production = {} as Record<string, string> } = {},
) {
  const root = (folder = mkdtempSync(join(tmpdir(), 'deploy-')))
  mkdirSync(join(root, 'tags'))
  mkdirSync(join(root, 'bin'))
  mkdirSync(join(root, 'finance-prod'))
  for (const [name, content] of Object.entries(production))
    writeFileSync(join(root, 'finance-prod', name), content)
  writeFileSync(join(root, 'tags/anterior'), 'vieja\n')
  writeFileSync(join(root, 'tags/selfhost'), 'anterior\n')
  writeFileSync(join(root, 'created'), 'anterior\n')
  writeFileSync(join(root, 'serving'), `${serving}\n`)
  copyFileSync('tests/unit/fixtures/fake-docker.sh', join(root, 'bin/docker'))
  writeFileSync(join(root, 'bin/flock'), `#!/bin/sh\nexit ${breaks.includes('bloqueo') ? 1 : 0}\n`)
  // Free space on this machine must not decide the result.
  writeFileSync(join(root, 'bin/df'), '#!/bin/sh\necho header\necho fs 0 0 99999999\n')
  for (const name of readdirSync(join(root, 'bin'))) chmodSync(join(root, 'bin', name), 0o755)
  const result = spawnSync('bash', ['scripts/deploy.sh', 'a'.repeat(40)], {
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: root,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      FAKE: root,
      BREAKS: breaks.join(' '),
    },
  })
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    serving: readFileSync(join(root, 'serving'), 'utf8').trim(),
    backups: readdirSync(join(root, 'finance-backups')).filter((name) => name.endsWith('.gz')),
    removed: existsSync(join(root, 'removed')) ? readFileSync(join(root, 'removed'), 'utf8') : '',
    restoredData: existsSync(join(root, 'writes')),
  }
}

describe('despliegue en producción', () => {
  it('sustituye la imagen y guarda una copia previa si la nueva pasa la prueba', () => {
    const result = deploy([])

    expect(result).toMatchObject({ status: 0, serving: 'nueva' })
    expect(result.backups).toHaveLength(1)
  })

  it.each(['migracion', 'prueba'] as const)(
    'no toca lo que atiende si la prueba sobre la copia falla (%s)',
    (failure) => {
      const result = deploy([failure])

      expect(result).toMatchObject({ status: 1, serving: 'anterior', backups: [] })
      expect(result.output).toContain('Producción sigue como estaba')
    },
  )

  it('vuelve a arrancar lo que atendía si falla la copia previa', () => {
    expect(deploy(['copia'])).toMatchObject({ status: 1, serving: 'anterior', backups: [] })
  })

  it('vuelve a la imagen anterior si la nueva no queda sana, sin publicar los logs de la app', () => {
    const result = deploy(['nueva'])

    expect(result).toMatchObject({ status: 1, serving: 'anterior', restoredData: false })
    expect(result.output).toContain('Se ha vuelto a la imagen anterior')
    expect(result.output).not.toContain('CANARIO')
  })

  it('queda parada, con la ruta de la copia, si la imagen anterior rechaza la base migrada', () => {
    const result = deploy(['nueva', 'rechazo'])

    expect(result).toMatchObject({ status: 1, serving: 'parada', restoredData: false })
    expect(result.output).toContain('La migración ya se aplicó')
    expect(result.output).toContain(`~/finance-backups/${result.backups[0]}`)
  })

  it('no arranca la versión anterior si la app estaba parada a propósito', () => {
    const result = deploy(['nueva'], { serving: 'parada' })

    expect(result).toMatchObject({ status: 1, serving: 'parada' })
  })

  it('deja en marcha la imagen anterior si no queda sana pero no rechaza la base', () => {
    const result = deploy(['nueva', 'anterior'])

    expect(result).toMatchObject({ status: 1, serving: 'anterior' })
    expect(result.output).toContain(`~/finance-backups/${result.backups[0]}`)
  })

  it('dice que producción queda parada si ninguna de las dos imágenes llega a arrancar', () => {
    const result = deploy(['puerto'])

    expect(result).toMatchObject({ status: 1, serving: 'parada' })
    expect(result.output).toContain('PRODUCCIÓN QUEDA PARADA')
  })

  it.each([
    ['compose.override.yaml', 'services: {}\n'],
    ['.env', 'COMPOSE_FILE=compose.yaml:extra.yaml\n'],
  ])(
    'no despliega si producción usa ficheros de Compose que la prueba no ve (%s)',
    (name, text) => {
      const result = deploy([], { production: { [name]: text } })

      expect(result).toMatchObject({ status: 1, serving: 'anterior', backups: [] })
      expect(result.output).toContain('No se ha tocado nada')
    },
  )

  it('no borra la prueba del despliegue en curso si no consigue el bloqueo', () => {
    expect(deploy(['bloqueo'])).toMatchObject({ status: 1, removed: '' })
  })

  it('borra la imagen que pierde la etiqueta «anterior»', () => {
    expect(deploy([]).removed.split('\n')).toContain('vieja')
  })

  it('conserva la imagen a la que volver si la que atiende no está sana', () => {
    expect(deploy(['enferma']).removed.split('\n')).not.toContain('vieja')
  })
})
