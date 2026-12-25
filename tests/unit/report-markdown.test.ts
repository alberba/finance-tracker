import { describe, expect, it } from 'vitest'

import {
  parseReportMarkdown,
  type BlockNode,
  type InlineNode,
} from '../../src/domain/reports/report-markdown'

function inlines(blocks: BlockNode[]): InlineNode[] {
  const first = blocks[0]
  if (!first || first.type !== 'paragraph') throw new Error('Se esperaba un párrafo')
  return first.children
}

function textOf(nodes: InlineNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text') return node.value
      if (node.type === 'code') return node.value
      if (node.type === 'image') return node.alt
      return textOf(node.children)
    })
    .join('')
}

describe('parseReportMarkdown', () => {
  it('trata el HTML crudo como texto literal', () => {
    const nodes = inlines(parseReportMarkdown('<script>alert(1)</script>'))
    expect(nodes).toEqual([{ type: 'text', value: '<script>alert(1)</script>' }])
  })

  it('acepta enlaces http y https', () => {
    const [link] = inlines(parseReportMarkdown('[ejemplo](https://example.com/a)'))
    expect(link).toMatchObject({ type: 'link', href: 'https://example.com/a' })
  })

  it('deja como texto un enlace javascript:', () => {
    const nodes = inlines(parseReportMarkdown('[malo](javascript:alert(1))'))
    expect(textOf(nodes)).toContain('javascript')
    expect(nodes.some((node) => node.type === 'link')).toBe(false)
  })

  it('incrusta imágenes solo de hosts de GitHub', () => {
    const allowed = inlines(
      parseReportMarkdown('![captura](https://github.com/user-attachments/assets/1)'),
    )
    expect(allowed[0]).toMatchObject({ type: 'image', alt: 'captura' })

    const degraded = inlines(parseReportMarkdown('![x](https://example.com/x.png)'))
    expect(degraded[0]).toMatchObject({ type: 'link', href: 'https://example.com/x.png' })

    const unsafe = inlines(parseReportMarkdown('![x](data:image/png;base64,AAAA)'))
    expect(unsafe.some((node) => node.type === 'image')).toBe(false)
  })
})
