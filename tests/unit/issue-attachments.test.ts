import { describe, expect, it } from 'vitest'
import { parseIssueReportPayload } from '../../src/lib/server/issue-report-schema'
import { encodeAttachmentFile } from '../../src/neon/sections/reports/attachment-files'

const HEADERS: Record<string, number[]> = {
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff, 0xe0],
  'image/gif': [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
  'image/webp': [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50],
}

/** Bytes con la cabecera real del tipo y relleno hasta `size`. */
function imageBytes(type: keyof typeof HEADERS, size = 64): Uint8Array {
  const bytes = new Uint8Array(size)
  bytes.set(HEADERS[type])
  return bytes
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function attachment(type: keyof typeof HEADERS, overrides: Record<string, unknown> = {}) {
  return {
    name: `captura.${type.split('/')[1]}`,
    contentType: type,
    data: toBase64(imageBytes(type)),
    ...overrides,
  }
}

function reportWith(attachments: unknown) {
  return {
    type: 'bug',
    summary: 'Captura adjunta al reporte',
    section: 'reports',
    context: {},
    attachments,
  }
}

describe('issue attachments: schema', () => {
  it('rechaza contenido que no coincide con el tipo declarado', () => {
    expect(() =>
      parseIssueReportPayload(reportWith([attachment('image/png', { contentType: 'image/jpeg' })])),
    ).toThrow()
  })

  it.each([
    ['con la extensión cambiada', 'captura.png', 'captura.png'],
    ['con un nombre larguísimo', `${'a'.repeat(125)}.jpg`, `${'a'.repeat(116)}.jpg`],
  ])('acepta una imagen %s', async (_case, chosen, sent) => {
    const jpeg = new Uint8Array(imageBytes('image/jpeg'))
    const file = new File([jpeg], chosen, { type: 'image/png' })
    const { attachments } = parseIssueReportPayload(reportWith([await encodeAttachmentFile(file)]))
    expect(attachments).toEqual([{ name: sent, contentType: 'image/jpeg', bytes: jpeg }])
  })
})
