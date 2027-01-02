import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  composeEnrichedBody,
  planLabelChanges,
  publishReport,
  sanitizeMarkdown,
} from '../../.github/scripts/publish-web-report.mjs'
import { describeReport } from '../../src/domain/reports/report-description'

const REPO = 'org/repo'
const ATTACHMENT = 'https://github.com/user-attachments/assets/captura'
const ORIGINAL_BODY = [
  '## Reporte desde la web',
  '',
  '### Resumen',
  'El filtro no persiste.',
  '',
  '### Adjuntos',
  `![captura](${ATTACHMENT})`,
  '',
  '### Contexto de ejecución',
  '- Ruta: /movimientos',
  '',
  '### Reportero',
  '- Nombre: Ana',
  '- Email: ana@example.com',
  '- Identificador: user-1',
].join('\n')

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'publish-web-report-'))
  mkdirSync(join(root, 'enricher'), { recursive: true })
  return { root, enricher: join(root, 'enricher') }
}

function writeOriginal(root: string, body = ORIGINAL_BODY): string {
  const file = join(root, 'original-body.md')
  writeFileSync(file, body)
  return file
}

function fakeGithub(
  options: {
    body?: string
    labels?: string[]
    existing?: string[]
  } = {},
) {
  const calls: string[][] = []
  const existing = options.existing ?? ['feature', 'ready-for-agent', 'needs-triage']
  const gh = vi.fn((args: string[]) => {
    calls.push(args)
    if (args[0] === 'issue' && args[1] === 'view') {
      return JSON.stringify({
        body: options.body ?? ORIGINAL_BODY,
        labels: (options.labels ?? ['needs-triage', 'source:web-report']).map((name) => ({ name })),
      })
    }
    if (args[0] === 'label' && args[1] === 'list') {
      return JSON.stringify(existing.map((name) => ({ name })))
    }
    return ''
  })
  return { gh, calls }
}

function expectNoActiveMarkup(text: string, allowed: string[] = []): void {
  let withoutAllowed = text
  for (const snippet of allowed) withoutAllowed = withoutAllowed.split(snippet).join('')
  expect(withoutAllowed).not.toContain('![')
  expect(withoutAllowed).not.toMatch(/<(?!\u200b)/)
  const withoutContacts = withoutAllowed
    .replace(
      /\b(?:https?|ftp):\/\/(?:[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}|localhost)(?::\d+)?[^\s<>()]*|\bwww\.[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}[^\s<>()]*/gi,
      '',
    )
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '')
  expect(withoutContacts).not.toMatch(/@[A-Za-z0-9]/)
}

describe('composeEnrichedBody', () => {
  it('añade el Reportero auténtico, conserva adjuntos/contexto y quita el inyectado', () => {
    const body = [
      '## Descripción',
      '',
      'Texto enriquecido.',
      '',
      '### Reportero',
      '- Email: inyectado@example.com',
      '- Identificador: falso',
    ].join('\n')

    const composed = composeEnrichedBody(body, ORIGINAL_BODY)

    expect(composed).toContain('Texto enriquecido.')
    expect(composed).toContain(`![captura](${ATTACHMENT})`)
    expect(composed).toContain('### Contexto de ejecución')
    expect(composed).toContain('- Identificador: user-1')
    expect(composed).not.toContain('inyectado@example.com')
    expect(composed).not.toContain('Identificador: falso')
    expect(composed.match(/^### Reportero$/gm)).toHaveLength(1)
  })
})

describe('reporte con diagnóstico privado', () => {
  const FOOTER =
    'Referencia del caso: 0190a0a0-0000-7000-8000-000000000001\n\n<!-- web-report-private -->'
  const PRIVATE_BODY = `## Reporte desde la web\n\nNo carga.\n\n### Capturas\n![captura](${ATTACHMENT})\n\n${FOOTER}`

  it('conserva las capturas y termina en la referencia del caso, que la app oculta', () => {
    const composed = composeEnrichedBody('## Problema\n\nNo carga.', PRIVATE_BODY)

    expect(composed).toContain(`![captura](${ATTACHMENT})`)
    expect(composed.trimEnd().endsWith(FOOTER)).toBe(true)
    expect(composed.match(/Referencia del caso/g)).toHaveLength(1)
    expect(describeReport(null, composed).issueDescription).not.toContain('Referencia del caso')
  })
})

describe('sanitizeMarkdown', () => {
  it('escapa imágenes externas y conserva los enlaces normales', () => {
    const text = [
      '![externa](https://evil.example/a.png)',
      '[enlace](https://evil.example/path)',
      'texto https://evil.example/suelto',
      '![referencia][img]',
      '  [img]: https://evil.example/ref.png',
    ].join('\n')

    const sanitized = sanitizeMarkdown(text, { originalBody: ORIGINAL_BODY })

    expect(sanitized).toContain('!\u200b[externa](https://evil.example/a.png)')
    expect(sanitized).toContain('[enlace](https://evil.example/path)')
    expect(sanitized).toContain('https://evil.example/suelto')
    expect(sanitized).toContain('!\u200b[referencia][img]')
    expect(sanitized).toContain('[img]: https://evil.example/ref.png')
    expectNoActiveMarkup(sanitized)
  })

  it.each([
    ['blockquote', '> [x]: HTTPS://evil.com/a'],
    ['lista', '- [x]: HTTPS://evil.com/a'],
    ['entidad', '> [x]: &#104;ttps://evil.com/a'],
  ])('escapa la referencia con definición en %s', (_name, definition) => {
    const sanitized = sanitizeMarkdown(`${definition}\n\n![i][x]`, { originalBody: '' })

    expect(sanitized).toContain(definition)
    expect(sanitized).toContain('!\u200b[i][x]')
    expectNoActiveMarkup(sanitized)
  })

  it.each([
    ['inline que cruza párrafos', '`\n\n![x](https://evil.com/a)\n\n`'],
    ['cierre de distinta longitud', '` ![x](https://evil.com/a) ``'],
    ['fence indentado', '    ```\n![x](https://evil.com/a)\n```'],
    [
      'fence en blockquote/list',
      '> ```\n\n![x](https://evil.com/a)\n\n```\n\n- ```\n\n<img src="https://evil.com/x">\n\n```',
    ],
    ['fence con backtick en info', '```a`b\n![x](https://evil.com/a)\n```'],
  ])('escapa imágenes y HTML también en %s', (_name, text) => {
    const sanitized = sanitizeMarkdown(text, { originalBody: '' })

    expect(sanitized).toContain('!\u200b[')
    expect(sanitized).not.toContain('<img')
    expectNoActiveMarkup(sanitized)
  })

  it('reinserta solo imágenes inline permitidas y nunca referencias del original', () => {
    const ownAsset = 'https://github.com/org/repo/assets/123'
    const original = [
      '### Adjuntos',
      `![captura](${ATTACHMENT})`,
      `![propia](${ownAsset})`,
      '![externa](https://evil.example/original.png)',
      '![referencia][x]',
    ].join('\n')
    const text = [
      `![captura](${ATTACHMENT})`,
      `![propia](${ownAsset})`,
      '![externa](https://evil.example/original.png)',
      '![otra](https://evil.example/other.png)',
      '![referencia][x]',
      '<img src="https://evil.example/x.png">',
      '<picture><source srcset="https://evil.example/x"><img src="https://evil.example/y"></picture>',
    ].join('\n')

    const sanitized = sanitizeMarkdown(text, { originalBody: original, repository: REPO })

    expect(sanitized).toContain(`![captura](${ATTACHMENT})`)
    expect(sanitized).toContain(`![propia](${ownAsset})`)
    expect(sanitized).toContain('!\u200b[externa](https://evil.example/original.png)')
    expect(sanitized).toContain('!\u200b[otra](https://evil.example/other.png)')
    expect(sanitized).toContain('!\u200b[referencia][x]')
    expect(sanitized).not.toContain('<img')
    expect(sanitized).not.toContain('<picture')
    expectNoActiveMarkup(sanitized, [`![captura](${ATTACHMENT})`, `![propia](${ownAsset})`])
  })

  it('escapa imágenes y HTML dentro de código y deja el texto legible con menciones neutralizadas', () => {
    const text = [
      '```md',
      '![x](https://evil.example/a.png)',
      '<img src="https://evil.example/x.png">',
      '@types/node @smoke',
      '```',
      '',
      '`![y](https://evil.example/b.png) <tag> @types/node`',
    ].join('\n')

    const sanitized = sanitizeMarkdown(text, { originalBody: '' })

    expect(sanitized).toContain('!\u200b[x](https://evil.example/a.png)')
    expect(sanitized).toContain('<\u200bimg src="https://evil.example/x.png">')
    expect(sanitized).toContain('@\u200btypes/node @\u200bsmoke')
    expect(sanitized).toContain(
      '`!\u200b[y](https://evil.example/b.png) <\u200btag> @\u200btypes/node`',
    )
    expect(sanitized.replaceAll('\u200b', '')).toContain('![x](https://evil.example/a.png)')
    expectNoActiveMarkup(sanitized)
  })

  it('neutraliza menciones en texto, incluido /@usuario, y respeta correos y URLs', () => {
    const text = [
      'Hola @ana y @org/team',
      'Mira /@usuario',
      'ana@example.com',
      '[local](http://localhost:4321/x)',
      'https://github.com/org/repo/issues/1',
      'https://example.com/@user',
      'www.example.com/@q',
      'http://localhost:4321/@user',
      'http://@alberba',
      'https://@org/team',
      'www.@x',
      'ftp://a/@b',
      'xhttps://example.com/@alberba',
      'awww.example.com/@alberba',
    ].join('\n')

    const sanitized = sanitizeMarkdown(text, { originalBody: '' })

    expect(sanitized).toContain('@\u200bana')
    expect(sanitized).toContain('@\u200borg')
    expect(sanitized).toContain('/@\u200busuario')
    expect(sanitized).toContain('ana@example.com')
    expect(sanitized).toContain('[local](http://localhost:4321/x)')
    expect(sanitized).toContain('https://github.com/org/repo/issues/1')
    expect(sanitized).toContain('https://example.com/@user')
    expect(sanitized).toContain('www.example.com/@q')
    expect(sanitized).toContain('http://localhost:4321/@user')
    expect(sanitized).toContain('http://@\u200balberba')
    expect(sanitized).toContain('https://@\u200borg/team')
    expect(sanitized).toContain('www.@\u200bx')
    expect(sanitized).toContain('ftp://a/@\u200bb')
    expect(sanitized).toContain('xhttps://example.com/@\u200balberba')
    expect(sanitized).toContain('awww.example.com/@\u200balberba')
    expectNoActiveMarkup(sanitized)
  })
})

describe('parseLabelChanges y planLabelChanges', () => {
  it('solo acepta la allowlist y sustituye el estado de triage anterior', () => {
    expect(
      planLabelChanges({
        changes: { add: ['ready-for-agent', 'source:web-report'], remove: [] },
        current: ['needs-triage', 'source:web-report'],
        existing: ['ready-for-agent', 'needs-triage', 'source:web-report'],
      }),
    ).toEqual({
      added: ['ready-for-agent'],
      removed: ['needs-triage'],
      rejected: ['source:web-report'],
    })
  })
})

describe('prioridad propuesta por el agente', () => {
  const plan = (current: string[], add: string[], remove: string[] = []) =>
    planLabelChanges({ changes: { add, remove }, current, existing: ['P1', 'P2'] })

  it('la pone si la issue no tiene', () => {
    expect(plan(['bug'], ['P2']).added).toEqual(['P2'])
  })

  it('no cambia ni quita la que puso una persona', () => {
    expect(plan(['bug', 'P1'], ['P2'], ['P1'])).toEqual({
      added: [],
      removed: [],
      rejected: ['P2', 'P1'],
    })
  })
})

describe('publicación de los ficheros del agente', () => {
  it('publica body saneado, comment saneado y solo los labels permitidos', () => {
    const { root, enricher } = workspace()
    const originalBodyPath = writeOriginal(root)
    const bodyFile = join(enricher, 'body.md')
    writeFileSync(
      bodyFile,
      [
        '## Descripción',
        '',
        'Cuerpo enriquecido.',
        '![externa](https://evil.example/a.png)',
        'hola @ana',
        '',
        '### Reportero',
        '- Email: inyectado@example.com',
      ].join('\n'),
    )
    const commentFile = join(enricher, 'comment.md')
    writeFileSync(commentFile, '## Agent Brief\n\n- [ ] Criterio.\n\n@ana')
    writeFileSync(
      join(enricher, 'labels.txt'),
      'feature\nready-for-agent\nmissing\n-source:web-report\n',
    )
    const { gh, calls } = fakeGithub()

    const result = publishReport({
      repository: REPO,
      issueNumber: 12,
      root: enricher,
      originalBodyPath,
      gh,
    })

    expect(result).toEqual({
      body: true,
      comment: true,
      bodyAsComment: false,
      labels: ['feature', 'ready-for-agent'],
      removed: ['needs-triage'],
      rejected: ['missing', 'source:web-report'],
    })
    expect(calls).toEqual([
      ['issue', 'view', '12', '--repo', REPO, '--json', 'body,labels'],
      ['label', 'list', '--repo', REPO, '--limit', '1000', '--json', 'name'],
      ['issue', 'edit', '12', '--repo', REPO, '--body-file', bodyFile],
      ['issue', 'comment', '12', '--repo', REPO, '--body-file', commentFile],
      [
        'issue',
        'edit',
        '12',
        '--repo',
        REPO,
        '--add-label',
        'feature',
        '--add-label',
        'ready-for-agent',
        '--remove-label',
        'needs-triage',
      ],
    ])

    const publishedBody = readFileSync(bodyFile, 'utf8')
    expect(publishedBody).toContain('- Identificador: user-1')
    expect(publishedBody).toContain(ATTACHMENT)
    expect(publishedBody).toContain('!\u200b[externa](https://evil.example/a.png)')
    expect(publishedBody).not.toContain('inyectado@example.com')
    expect(publishedBody).toContain('@\u200bana')
    expect(publishedBody.match(/^### Reportero$/gm)).toHaveLength(1)
    expectNoActiveMarkup(publishedBody, [`![captura](${ATTACHMENT})`])

    const publishedComment = readFileSync(commentFile, 'utf8')
    expect(publishedComment).toContain('@\u200bana')
  })

  it('si el cuerpo cambió lo publica como comentario y no lo sobrescribe', () => {
    const { root, enricher } = workspace()
    const originalBodyPath = writeOriginal(root)
    const bodyFile = join(enricher, 'body.md')
    writeFileSync(bodyFile, '## Descripción\n\nTexto nuevo.')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { gh, calls } = fakeGithub({ body: 'Editado por la persona' })

    const result = publishReport({
      repository: REPO,
      issueNumber: 12,
      root: enricher,
      originalBodyPath,
      gh,
    })

    expect(result.bodyAsComment).toBe(true)
    expect(
      calls.some(
        (args) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file'),
      ),
    ).toBe(false)
    expect(
      calls.some(
        (args) => args[0] === 'issue' && args[1] === 'comment' && args.includes('--body-file'),
      ),
    ).toBe(true)
    warn.mockRestore()
  })
})
